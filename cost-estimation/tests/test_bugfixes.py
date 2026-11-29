"""Regression tests for Component 02 bug fixes."""

import csv
import os
from datetime import date, timedelta
from unittest.mock import MagicMock, patch

import pytest
from pydantic import ValidationError

import main
from layers.layer1_boq.boq_engine import BOQEngine
from layers.layer1_boq.services_boq import ServicesBOQ
from layers.layer2_rate_engine.ictad_loader import ICTADLoader
from layers.layer2_rate_engine.material_catalog import MaterialCatalog
from layers.layer2_rate_engine.rate_engine import RateEngine
from layers.layer3_ml_prediction.feature_engineer import FeatureEngineer
from layers.layer3_ml_prediction.shap_explainer import SHAPExplainer
from layers.layer4_risk_adjuster.report_builder import ReportBuilder


class TestInternalWallLengthDefault:
    def test_omitted_internal_wall_length_is_auto_derived(self, sample_building_schema):
        payload = dict(sample_building_schema)
        payload.pop("internal_wall_length")
        schema = main.BuildingSchema(**payload)
        assert schema.internal_wall_length is None

        boq = BOQEngine().run(schema.to_dict())
        assert boq["structural"]["internal_blockwork_m3"] > 0

    def test_explicit_zero_internal_wall_length_is_honored(self, sample_building_schema):
        payload = {**sample_building_schema, "internal_wall_length": 0.0}
        schema = main.BuildingSchema(**payload)
        assert schema.internal_wall_length == 0.0

        boq = BOQEngine().run(schema.to_dict())
        assert boq["structural"]["internal_blockwork_m3"] == 0.0


class TestRoomCountsAndServicesFallback:
    def test_room_counts_preserves_extra_c01_room_types(self):
        rc = main.RoomCounts(bedroom=2, bathroom=1, store=1, balcony=2, pantry=1)
        dumped = rc.model_dump()
        assert dumped["store"] == 1
        assert dumped["balcony"] == 2
        assert dumped["pantry"] == 1

    def test_room_counts_rejects_invalid_extra_values(self):
        with pytest.raises(ValidationError):
            main.RoomCounts(store=-1)
        with pytest.raises(ValidationError):
            main.RoomCounts(balcony=True)
        with pytest.raises(ValidationError):
            main.RoomCounts(pantry="one")

    def test_services_boq_falls_back_to_bathroom_count(self):
        # rooms dict lacks "bathroom" key — should use bathroom_count instead of 0
        res = ServicesBOQ().calculate(
            rooms={"bedroom": 3, "living_room": 1, "kitchen": 1},
            bathroom_count=3,
        )
        assert res["plumbing_fixtures"]["wc_pan"] == 3
        assert res["plumbing_fixtures"]["shower_or_bathtub"] == 3
        # 3 bathrooms × 4 fixtures + 1 kitchen × 2 + 2 outdoor hose bibs = 16
        assert res["total_plumbing_fixtures"] == 16


class TestICTADLoaderFallback:
    def test_db_failure_falls_back_to_csv_not_hardcoded(self, monkeypatch):
        monkeypatch.setenv("DATABASE_URL", "postgresql://invalid:invalid@127.0.0.1:1/none")
        loader = ICTADLoader()
        with (
            patch.object(loader, "_load_from_db", return_value={}),
            patch.object(loader, "_load_from_csv", wraps=loader._load_from_csv) as mock_csv,
        ):
            rates = loader.load_all()
        assert mock_csv.call_count == 1
        assert len(rates) > 0


class TestMaterialCatalogAndEscalation:
    def test_catalog_auto_reloads_when_overlay_changes(self, tmp_path):
        overlay = tmp_path / "current_prices.csv"
        today_str = date.today().isoformat()
        catalog = MaterialCatalog(overlay_csv=overlay, use_overlay=True)

        initial = catalog.get("floor_tile_sqm", "ceramic_tile_300")
        assert initial is not None
        assert initial["rate_source"] != "scraped"

        # Write a fresh overlay CSV on disk without calling catalog.reload()
        with open(overlay, "w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(
                fh,
                fieldnames=[
                    "part_key",
                    "material_key",
                    "supply_rate_lkr",
                    "source",
                    "last_updated",
                ],
            )
            writer.writeheader()
            writer.writerow(
                {
                    "part_key": "floor_tile_sqm",
                    "material_key": "ceramic_tile_300",
                    "supply_rate_lkr": "4500.0",
                    "source": "scraped",
                    "last_updated": today_str,
                }
            )
        # Ensure mtime advances distinctly
        st = overlay.stat()
        os.utime(overlay, (st.st_atime + 2, st.st_mtime + 2))

        updated = catalog.get("floor_tile_sqm", "ceramic_tile_300")
        assert updated is not None
        assert updated["rate_source"] == "scraped"
        assert updated["last_updated"] == today_str

    def test_scraped_material_not_double_escalated(self, tmp_path, sample_building_schema):
        overlay = tmp_path / "current_prices.csv"
        today = date.today()
        today_str = today.isoformat()
        with open(overlay, "w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(
                fh,
                fieldnames=[
                    "part_key",
                    "material_key",
                    "supply_rate_lkr",
                    "source",
                    "last_updated",
                ],
            )
            writer.writeheader()
            writer.writerow(
                {
                    "part_key": "floor_tile_sqm",
                    "material_key": "ceramic_tile_300",
                    "supply_rate_lkr": "4000.0",
                    "source": "scraped",
                    "last_updated": today_str,
                }
            )

        catalog = MaterialCatalog(overlay_csv=overlay, use_overlay=True)
        engine = RateEngine(material_catalog=catalog)
        boq = BOQEngine().run(sample_building_schema)

        rates = engine.price_boq(
            boq,
            base_date="2024-10-01",
            target_date=today_str,
            material_selections={"floor_tile_sqm": "ceramic_tile_300"},
        )
        tile_line = rates["trade_breakdown"]["floor_tile_sqm"]
        variant = catalog.get("floor_tile_sqm", "ceramic_tile_300")
        assert variant is not None
        # Material was priced today -> targeting today should not apply 2024->today escalation
        assert tile_line["adjusted_rate_lkr"] == pytest.approx(variant["rate_lkr"], rel=1e-4)
        # Meanwhile overall ICTAD schedule escalation factor is still > 1.0
        assert rates["escalation_factor"] > 1.0

        # Targeting 30 days ahead should escalate only ~1 month from today, not from 2024-10-01
        future_str = (today + timedelta(days=30)).isoformat()
        future_rates = engine.price_boq(
            boq,
            base_date="2024-10-01",
            target_date=future_str,
            material_selections={"floor_tile_sqm": "ceramic_tile_300"},
        )
        future_tile = future_rates["trade_breakdown"]["floor_tile_sqm"]
        assert future_tile["adjusted_rate_lkr"] > tile_line["adjusted_rate_lkr"]
        assert (
            future_tile["adjusted_rate_lkr"]
            < variant["rate_lkr"] * future_rates["escalation_factor"]
        )


class TestFeatureEngineerAndReportBuilder:
    def test_road_access_unpaved_encoded_distinctly(self, sample_building_schema):
        fe = FeatureEngineer()
        boq = BOQEngine().run(sample_building_schema)
        paved_df = fe.build_features(boq, {**sample_building_schema, "road_access": "paved"}, "mid")
        gravel_df = fe.build_features(boq, {**sample_building_schema, "road_access": "gravel"}, "mid")
        unpaved_df = fe.build_features(boq, {**sample_building_schema, "road_access": "unpaved"}, "mid")

        assert paved_df["road_access_encoded"].iloc[0] == 0
        assert gravel_df["road_access_encoded"].iloc[0] == 1
        assert unpaved_df["road_access_encoded"].iloc[0] == 2

    def test_report_builder_preserves_schema_bathroom_count(self, sample_building_schema):
        schema = {**sample_building_schema, "bathroom_count": 3}
        boq = BOQEngine().run(schema)
        # Simulate a boq_summary without bathroom_count while services has many fixtures
        boq["summary"].pop("bathroom_count", None)
        boq["services"]["total_plumbing_fixtures"] = 20

        report = ReportBuilder().build(
            boq=boq,
            rates={"direct_cost_lkr": 10_000_000.0, "trade_breakdown": {}},
            prediction={"point_estimate_lkr": 12_000_000.0},
            risk={"factors_applied": []},
            contingency={"grand_total_lkr": 12_000_000.0, "breakdown": []},
            schema=schema,
        )
        assert report["feeds_downstream"]["bathroom_count"] == 3


class TestSHAPExplainerCaching:
    def test_tree_explainer_is_reused_for_same_model(self):
        import numpy as np
        import pandas as pd

        explainer_wrapper = SHAPExplainer(top_n=2)
        dummy_xgb = MagicMock()
        dummy_xgb.predict.return_value = np.array([16.5])
        dummy_model = MagicMock(_point_model=dummy_xgb)
        X = pd.DataFrame([{"concrete_m3": 40.0, "steel_kg": 3000.0}])

        fake_tree_explainer = MagicMock()
        fake_tree_explainer.shap_values.return_value = np.array([[0.2, -0.1]])

        with patch("shap.TreeExplainer", return_value=fake_tree_explainer) as mock_cls:
            res1 = explainer_wrapper.explain(dummy_model, X)
            res2 = explainer_wrapper.explain(dummy_model, X)

        assert len(res1) == 2
        assert len(res2) == 2
        assert mock_cls.call_count == 1
