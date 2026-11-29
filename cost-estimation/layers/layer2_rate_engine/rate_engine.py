"""Rate Engine — applies ICTAD rates and price escalation to a BOQ to produce
a priced trade breakdown in LKR.
"""

import logging
from datetime import date
from typing import Optional, Union

from .ictad_loader import ICTADLoader
from .price_escalation import PriceEscalationModel, _parse_date
from .material_catalog import MaterialCatalog

logger = logging.getLogger(__name__)


class RateEngine:
    """Orchestrates Layer 2: price a BOQ dict and return a trade-level cost breakdown."""

    def __init__(
        self,
        ictad_loader: Optional[ICTADLoader] = None,
        escalation_model: Optional[PriceEscalationModel] = None,
        material_catalog: Optional[MaterialCatalog] = None,
    ) -> None:
        self._loader = ictad_loader or ICTADLoader()
        self._escalation = escalation_model or PriceEscalationModel()
        self._catalog = material_catalog or MaterialCatalog()

    def price_boq(
        self,
        boq: dict,
        base_date: Union[str, date] = "2024-10-01",
        target_date: Optional[Union[str, date]] = None,
        material_selections: Optional[dict[str, str]] = None,
    ) -> dict:
        """Apply unit rates to BOQ quantities and return priced line items.

        Args:
            boq: Consolidated BOQ dict from BOQEngine.run() (contains 'structural',
                 'finishing', 'services', 'summary' keys).
            base_date: Date the ICTAD rates are valid from (ISO string or date).
            target_date: Projection date for escalation; defaults to today.
            material_selections: Optional map of BOQ part key -> material variant
                 key (e.g. {'door_count': 'plywood_flush'}). Selected parts are
                 priced from the material catalog instead of the ICTAD schedule;
                 unselected parts keep the ICTAD rate unchanged.

        Returns:
            Dict with 'trade_breakdown' (per-item costs), 'escalation_factor',
            'direct_cost_lkr', raw 'rates_used', plus 'material_selections'
            applied and per-part 'material_alternatives'.
        """
        if target_date is None:
            target_date = date.today()

        rates = self._loader.load_all()
        esc_factor = self._escalation.escalation_factor(base_date, target_date)

        trade_breakdown: dict[str, dict] = {}
        direct_cost_lkr = 0.0

        # Flatten all BOQ sections into a single quantity map
        quantities: dict[str, float] = {}
        for section in ("structural", "finishing", "services"):
            section_data = boq.get(section, {})
            for key, qty in section_data.items():
                if isinstance(qty, (int, float)):
                    quantities[key] = float(qty)

        # Reinforcement is derived from the concrete volume and lives in the BOQ
        # summary rather than a section, so add it explicitly or it is never priced.
        steel_kg = boq.get("summary", {}).get("steel_kg_estimate")
        if isinstance(steel_kg, (int, float)):
            quantities["steel_kg_estimate"] = float(steel_kg)

        selections = material_selections or {}
        selections_applied: dict[str, str] = {}

        for item_key, quantity in quantities.items():
            rate_entry = rates.get(item_key)

            # Material variant override: catalog rate replaces the ICTAD rate
            material_entry = None
            selected_material = selections.get(item_key)
            if selected_material:
                material_entry = self._catalog.get(item_key, selected_material)
                if material_entry is None:
                    logger.warning(
                        "Unknown material '%s' for part '%s' — using ICTAD rate.",
                        selected_material, item_key,
                    )

            if material_entry is None and rate_entry is None:
                continue

            if material_entry is not None:
                base_rate = material_entry["rate_lkr"]
                unit = material_entry["unit"]
                description = material_entry["description"]
                selections_applied[item_key] = selected_material
                item_esc = self._material_escalation_factor(
                    base_date, target_date, material_entry, esc_factor
                )
            else:
                base_rate = float(rate_entry.get("rate_lkr", 0.0))
                unit = rate_entry.get("unit", "")
                description = rate_entry.get("description", "")
                item_esc = esc_factor

            adjusted_rate = base_rate * item_esc
            line_cost = adjusted_rate * quantity

            trade_breakdown[item_key] = {
                "quantity": quantity,
                "unit": unit,
                "base_rate_lkr": round(base_rate, 2),
                "adjusted_rate_lkr": round(adjusted_rate, 2),
                "line_cost_lkr": round(line_cost, 2),
                "description": description,
            }
            if material_entry is not None:
                trade_breakdown[item_key]["material"] = selected_material
                trade_breakdown[item_key]["rate_source"] = material_entry["rate_source"]
            direct_cost_lkr += line_cost

        material_alternatives = self._build_alternatives(
            quantities, selections_applied, base_date, target_date, esc_factor
        )

        logger.info(
            "RateEngine: esc=%.4f direct_cost=%.0f LKR",
            esc_factor, direct_cost_lkr,
        )

        return {
            "trade_breakdown": trade_breakdown,
            "escalation_factor": round(esc_factor, 4),
            "base_date": str(base_date),
            "target_date": str(target_date),
            "direct_cost_lkr": round(direct_cost_lkr, 2),
            "rates_used": {k: v.get("rate_lkr", 0.0) for k, v in rates.items()},
            "material_selections": selections_applied,
            "material_alternatives": material_alternatives,
        }

    def _material_escalation_factor(
        self,
        base_date: Union[str, date],
        target_date: Union[str, date],
        material_entry: dict,
        default_esc: float,
    ) -> float:
        """Escalate a material variant from its own rate date when newer than base_date.

        Prevents double-inflating live scraped prices or 2026-reviewed catalog entries
        as if they were 2024-Q4 ICTAD rates.
        """
        updated_raw = material_entry.get("last_updated")
        if not updated_raw:
            return default_esc
        try:
            rate_date = _parse_date(updated_raw)
            bd = _parse_date(base_date)
        except ValueError:
            return default_esc
        if rate_date <= bd:
            return default_esc
        return self._escalation.escalation_factor(rate_date, target_date)

    def _build_alternatives(
        self,
        quantities: dict[str, float],
        selections_applied: dict[str, str],
        base_date: Union[str, date],
        target_date: Union[str, date],
        esc_factor: float,
    ) -> dict[str, list[dict]]:
        """Per-part cost comparison across all material variants present in the BOQ."""
        alternatives: dict[str, list[dict]] = {}
        for part_key in self._catalog.parts():
            quantity = quantities.get(part_key, 0.0)
            if quantity <= 0:
                continue
            rows = []
            for variant in self._catalog.variants(part_key):
                item_esc = self._material_escalation_factor(
                    base_date, target_date, variant, esc_factor
                )
                adjusted_rate = variant["rate_lkr"] * item_esc
                rows.append({
                    "material": variant["material_key"],
                    "description": variant["description"],
                    "unit": variant["unit"],
                    "unit_rate_lkr": round(adjusted_rate, 2),
                    "line_cost_lkr": round(adjusted_rate * quantity, 2),
                    "rate_source": variant["rate_source"],
                    "is_selected": variant["material_key"] == selections_applied.get(part_key),
                })
            if rows:
                alternatives[part_key] = rows
        return alternatives

    def get_material_catalog_view(self) -> dict:
        """Catalog listing for the GET /materials endpoint."""
        return {
            part_key: [
                {
                    "material": v["material_key"],
                    "description": v["description"],
                    "unit": v["unit"],
                    "rate_lkr": v["rate_lkr"],
                    "rate_source": v["rate_source"],
                    "last_updated": v["last_updated"],
                }
                for v in self._catalog.variants(part_key)
            ]
            for part_key in self._catalog.parts()
        }

    def get_rates(self) -> dict:
        """Return the ICTAD unit rate schedule — for the API endpoint."""
        return {
            "rates": self._loader.get_rates_view(),
        }
