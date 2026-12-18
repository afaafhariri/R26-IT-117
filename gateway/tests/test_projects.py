"""Multi-project CRUD, summary metadata, and account isolation tests."""

import uuid

from tests.test_auth import PASSWORD, login, signup, verify


def register_and_sign_in(h, email: str, password: str = PASSWORD):
    assert signup(h, email=email, password=password).status_code == 202
    token = h.email.link_token()
    assert verify(h, token, password=password).status_code == 200


def test_projects_require_authentication(harness):
    assert harness.client.get("/api/projects").status_code == 401
    assert harness.client.post("/api/projects", json={"name": "Villa"}).status_code == 401
    assert harness.client.get(f"/api/projects/{uuid.uuid4()}").status_code == 401
    assert (
        harness.client.patch(f"/api/projects/{uuid.uuid4()}", json={"name": "X"}).status_code
        == 401
    )
    assert harness.client.delete(f"/api/projects/{uuid.uuid4()}").status_code == 401


def test_create_list_get_rename_update_and_delete_projects(harness):
    register_and_sign_in(harness, "alice@example.com")

    # Starts empty.
    assert harness.client.get("/api/projects").json() == []

    # Create first project with default name.
    r1 = harness.client.post("/api/projects", json={})
    assert r1.status_code == 201
    p1 = r1.json()
    assert p1["name"] == "Untitled Project"
    assert p1["furthest_step"] == 1
    assert p1["state"] == {}

    # Create second project with explicit name and initial step1 state.
    r2 = harness.client.post(
        "/api/projects",
        json={
            "name": "Galle Coastal Residence",
            "state": {
                "step1": {
                    "source": "stub",
                    "buildingSchema": {
                        "district": "Galle",
                        "province": "Southern Province",
                        "finish_grade": "mid",
                        "floors": 2,
                        "footprint_sqm": 120,
                    },
                },
                "ignored_key": {"should": "not persist"},
            },
        },
    )
    assert r2.status_code == 201
    p2 = r2.json()
    assert p2["name"] == "Galle Coastal Residence"
    assert p2["furthest_step"] == 2
    assert p2["district"] == "Galle"
    assert p2["floor_area_sqm"] == 240.0
    assert "ignored_key" not in p2["state"]

    # List returns summaries ordered by updated_at DESC without the heavy `state` payload.
    listed = harness.client.get("/api/projects")
    assert listed.status_code == 200
    items = listed.json()
    assert [i["id"] for i in items] == [p2["id"], p1["id"]]
    assert "state" not in items[0]
    assert items[0]["district"] == "Galle"
    assert items[0]["floor_area_sqm"] == 240.0

    # Rename p1 — bumps it to the top and preserves state.
    renamed = harness.client.patch(f"/api/projects/{p1['id']}", json={"name": "  Kandy Hillside  "})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Kandy Hillside"

    # Update p2 state through step 2, 3, and 4.
    updated = harness.client.patch(
        f"/api/projects/{p2['id']}",
        json={
            "state": {
                "step1": p2["state"]["step1"],
                "step2": {
                    "materials": {},
                    "estimate": {
                        "summary": {"total_lkr": 21500000.0},
                        "feeds_downstream": {"floor_area_sqm": 240.0},
                    },
                },
                "step3": {
                    "timeline": {"total_project_duration_weeks": 36.5},
                    "schedulePayload": {"project": {"name": "Galle Coastal Residence"}, "phases": []},
                },
                "step4": {"c04ProjectId": 42, "entries": []},
            }
        },
    )
    assert updated.status_code == 200
    summary = updated.json()
    assert summary["name"] == "Galle Coastal Residence"
    assert summary["furthest_step"] == 5
    assert summary["total_lkr"] == 21500000.0
    assert summary["duration_weeks"] == 36.5

    # Full GET returns the persisted state.
    fetched = harness.client.get(f"/api/projects/{p2['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["state"]["step4"]["c04ProjectId"] == 42

    # Clearing downstream steps replaces state cleanly.
    cleared = harness.client.patch(f"/api/projects/{p2['id']}", json={"state": {}})
    assert cleared.status_code == 200
    assert cleared.json()["furthest_step"] == 1
    assert harness.client.get(f"/api/projects/{p2['id']}").json()["state"] == {}

    # Delete p1.
    deleted = harness.client.delete(f"/api/projects/{p1['id']}")
    assert deleted.status_code == 204
    assert harness.client.get(f"/api/projects/{p1['id']}").status_code == 404
    assert [i["id"] for i in harness.client.get("/api/projects").json()] == [p2["id"]]


def test_blank_or_overlong_project_names_are_rejected(harness):
    register_and_sign_in(harness, "bob@example.com")

    assert harness.client.post("/api/projects", json={"name": "   "}).status_code == 422
    assert harness.client.post("/api/projects", json={"name": "a" * 121}).status_code == 422

    pid = harness.client.post("/api/projects", json={"name": "Valid"}).json()["id"]
    assert harness.client.patch(f"/api/projects/{pid}", json={"name": ""}).status_code == 422
    assert harness.client.patch(f"/api/projects/{pid}", json={"name": None}).status_code == 422
    assert harness.client.patch(f"/api/projects/{pid}", json={"name": "x" * 121}).status_code == 422


def test_projects_are_isolated_between_accounts(harness):
    register_and_sign_in(harness, "owner@example.com")
    pid = harness.client.post("/api/projects", json={"name": "Private Villa"}).json()["id"]

    # Sign out and sign in as a different account.
    assert harness.client.post("/api/auth/logout").status_code == 204
    register_and_sign_in(harness, "other@example.com")

    assert harness.client.get("/api/projects").json() == []
    assert harness.client.get(f"/api/projects/{pid}").status_code == 404
    assert harness.client.patch(f"/api/projects/{pid}", json={"name": "Stolen"}).status_code == 404
    assert harness.client.delete(f"/api/projects/{pid}").status_code == 404

    # Original owner still sees their untouched project.
    assert harness.client.post("/api/auth/logout").status_code == 204
    assert login(harness, email="owner@example.com").status_code == 200
    fetched = harness.client.get(f"/api/projects/{pid}")
    assert fetched.status_code == 200
    assert fetched.json()["name"] == "Private Villa"


def test_projects_block_cross_site_writes(harness):
    register_and_sign_in(harness, "csrf@example.com")
    r = harness.client.post(
        "/api/projects",
        json={"name": "Blocked"},
        headers={"Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example"},
    )
    assert r.status_code == 403
