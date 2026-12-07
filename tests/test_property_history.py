"""Manual valuation and mortgage-balance history (#11812). Made-up numbers only."""

import json

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common.property import PROPERTY_FILE, Property, property_history, read_properties
from backend.config import config

MORTGAGE = {
    "lender": "Example Bank",
    "balance_gbp": 150000,
    "balance_date": "2026-06-01",
    "interest_rate_pct": 4.5,
    "rate_type": "variable",
    "remaining_months": 240,
    "repayment_type": "repayment",
    "monthly_payment_gbp": 900,
    "liable": [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}],
}
HOUSE = {
    "name": "Example House",
    "value_gbp": 400000,
    "value_date": "2026-06-01",
    "purchase_price_gbp": 300000,
    "purchase_date": "2020-01-15",
    "owners": [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}],
    "mortgages": [MORTGAGE],
}


@pytest.fixture
def accounts_root(tmp_path):
    root = tmp_path / "accounts"
    for owner in ("alice", "bob"):
        (root / owner).mkdir(parents=True)
        (root / owner / "person.json").write_text(json.dumps({"owner": owner, "holdings": [], "viewers": []}))
    return root


@pytest.fixture
def client(accounts_root, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", accounts_root)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    return TestClient(create_app())


def _dates(points):
    return [(p["date"], p.get("value_gbp", p.get("balance_gbp"))) for p in points]


def test_purchase_and_current_value_seed_the_history():
    prop = Property.model_validate(HOUSE)
    assert _dates(prop.model_dump(mode="json")["valuations"]) == [
        ("2020-01-15", 300000),
        ("2026-06-01", 400000),
    ]
    assert prop.mortgages[0].balances[0].balance_gbp == 150000


def test_latest_entry_is_the_current_value_even_if_given_out_of_order():
    house = {**HOUSE, "valuations": [{"date": "2027-01-01", "value_gbp": 420000}]}
    prop = Property.model_validate(house)
    assert (prop.value_gbp, prop.value_date.isoformat()) == (420000, "2027-01-01")


def test_old_file_without_history_reads_with_history(accounts_root, client):
    stored = {"properties": [{**HOUSE, "id": "abc"}]}
    (accounts_root / PROPERTY_FILE).write_text(json.dumps(stored))
    listed = client.get("/property").json()["properties"][0]
    assert len(listed["valuations"]) == 2
    assert listed["mortgages"][0]["balances"][0]["date"] == "2026-06-01"


def test_recording_a_value_appends_and_same_date_replaces(client, accounts_root):
    pid = client.post("/property", json=HOUSE).json()["id"]
    r = client.post(f"/property/{pid}/valuations", json={"date": "2026-12-01", "value_gbp": 410000})
    assert r.status_code == 200
    body = r.json()
    assert (body["value_gbp"], body["value_date"]) == (410000, "2026-12-01")
    assert len(body["valuations"]) == 3
    r = client.post(f"/property/{pid}/valuations", json={"date": "2026-12-01", "value_gbp": 415000})
    assert len(r.json()["valuations"]) == 3 and r.json()["value_gbp"] == 415000
    stored = json.loads((accounts_root / PROPERTY_FILE).read_text())
    assert len(stored["properties"][0]["valuations"]) == 3


def test_backdated_value_does_not_change_the_current_one(client):
    pid = client.post("/property", json=HOUSE).json()["id"]
    body = client.post(f"/property/{pid}/valuations", json={"date": "2024-01-01", "value_gbp": 350000}).json()
    assert body["value_gbp"] == 400000
    assert [v["date"] for v in body["valuations"]] == ["2020-01-15", "2024-01-01", "2026-06-01"]


def test_recording_a_balance_appends(client):
    created = client.post("/property", json=HOUSE).json()
    pid, mid = created["id"], created["mortgages"][0]["id"]
    body = client.post(
        f"/property/{pid}/mortgages/{mid}/balances",
        json={"date": "2026-12-01", "balance_gbp": 148000},
    ).json()
    mortgage = body["mortgages"][0]
    assert (mortgage["balance_gbp"], mortgage["balance_date"]) == (148000, "2026-12-01")
    assert len(mortgage["balances"]) == 2


def test_bad_inputs_and_unknown_ids(client):
    pid = client.post("/property", json=HOUSE).json()["id"]
    assert client.post(f"/property/{pid}/valuations", json={"date": "2026-12-01", "value_gbp": -1}).status_code == 422
    assert client.post("/property/nope/valuations", json={"date": "2026-12-01", "value_gbp": 1}).status_code == 404
    r = client.post(f"/property/{pid}/mortgages/nope/balances", json={"date": "2026-12-01", "balance_gbp": 1})
    assert r.status_code == 404


def test_editing_a_property_keeps_earlier_history(client):
    created = client.post("/property", json=HOUSE).json()
    pid = created["id"]
    client.post(f"/property/{pid}/valuations", json={"date": "2026-12-01", "value_gbp": 410000})
    # An edit that knows nothing of the history (e.g. an older client) must not drop it.
    edited = {**HOUSE, "name": "Renamed", "value_gbp": 405000, "value_date": "2026-06-01"}
    edited["mortgages"] = [{**MORTGAGE, "id": created["mortgages"][0]["id"]}]
    body = client.put(f"/property/{pid}", json=edited).json()
    dates = {v["date"]: v["value_gbp"] for v in body["valuations"]}
    assert dates == {"2020-01-15": 300000, "2026-06-01": 405000, "2026-12-01": 410000}
    assert body["value_gbp"] == 410000


def test_read_properties_normalises(accounts_root, client):
    (accounts_root / PROPERTY_FILE).write_text(json.dumps({"properties": [{**HOUSE, "id": "abc"}]}))
    from backend.common.accounts_store import LocalAccountsStore

    entries = read_properties(LocalAccountsStore(accounts_root))
    assert "valuations" in entries[0]


def test_history_is_a_step_series_net_of_mortgage():
    house = {
        **HOUSE,
        "valuations": [{"date": "2024-01-01", "value_gbp": 350000}],
        "mortgages": [
            {
                **MORTGAGE,
                "balance_date": "2023-01-01",
                "balance_gbp": 200000,
                "balances": [
                    {"date": "2025-01-01", "balance_gbp": 180000},
                    {"date": "2026-06-01", "balance_gbp": 150000},
                ],
            }
        ],
    }
    series = property_history([Property.model_validate(house)], ["alice", "bob"])
    by_date = {p["date"]: p for p in series}
    assert list(by_date) == ["2020-01-15", "2023-01-01", "2024-01-01", "2025-01-01", "2026-06-01"]
    # Before any mortgage balance is recorded it counts as nothing; then steps, never interpolated.
    assert by_date["2020-01-15"]["net_gbp"] == 300000
    assert by_date["2023-01-01"]["net_gbp"] == 300000 - 200000
    assert by_date["2024-01-01"]["net_gbp"] == 350000 - 200000
    assert by_date["2025-01-01"]["net_gbp"] == 350000 - 180000
    assert by_date["2026-06-01"] == {
        "date": "2026-06-01",
        "value_gbp": 400000,
        "mortgage_gbp": 150000,
        "net_gbp": 250000,
    }


def test_history_weights_by_owner_share_and_skips_unrelated():
    series = property_history([Property.model_validate(HOUSE)], ["alice"])
    assert series[-1]["value_gbp"] == 200000 and series[-1]["mortgage_gbp"] == 75000
    assert property_history([Property.model_validate(HOUSE)], ["carol"]) == []


def test_history_route(client):
    client.post("/property", json=HOUSE)
    series = client.get("/property/history", params={"owner": ["alice", "bob"]}).json()["series"]
    assert series[-1]["net_gbp"] == 250000
    assert client.get("/property/history", params={"owner": "nobody"}).status_code == 404


def test_edit_without_mortgage_id_keeps_balance_history(client):
    created = client.post("/property", json=HOUSE).json()
    pid, mid = created["id"], created["mortgages"][0]["id"]
    client.post(f"/property/{pid}/mortgages/{mid}/balances", json={"date": "2026-12-01", "balance_gbp": 148000})
    body = client.put(f"/property/{pid}", json=HOUSE).json()  # mortgage carries no id
    mortgage = body["mortgages"][0]
    assert mortgage["id"] == mid
    assert {b["date"] for b in mortgage["balances"]} == {"2026-06-01", "2026-12-01"}


def test_backdated_balance_does_not_change_the_current_one(client):
    created = client.post("/property", json=HOUSE).json()
    pid, mid = created["id"], created["mortgages"][0]["id"]
    body = client.post(
        f"/property/{pid}/mortgages/{mid}/balances", json={"date": "2025-01-01", "balance_gbp": 170000}
    ).json()
    mortgage = body["mortgages"][0]
    assert (mortgage["balance_gbp"], mortgage["balance_date"]) == (150000, "2026-06-01")


def test_history_over_the_cap_is_refused_on_write_and_stays_readable(client):
    from datetime import date, timedelta

    start = date(2000, 1, 1)
    # 498 + purchase + current = 500: at the cap.
    points = [{"date": (start + timedelta(days=i)).isoformat(), "value_gbp": 1} for i in range(498)]
    pid = client.post("/property", json={**HOUSE, "valuations": points}).json()["id"]
    r = client.post(f"/property/{pid}/valuations", json={"date": "2030-01-01", "value_gbp": 5})
    assert r.status_code == 422 and "at most 500" in r.json()["detail"]
    listed = client.get("/property").json()["properties"]
    assert len(listed) == 1 and len(listed[0]["valuations"]) == 500


def test_balance_history_over_the_cap_is_refused(client):
    from datetime import date, timedelta

    start = date(2000, 1, 1)
    points = [{"date": (start + timedelta(days=i)).isoformat(), "balance_gbp": 1} for i in range(499)]
    house = {**HOUSE, "mortgages": [{**MORTGAGE, "balances": points}]}
    created = client.post("/property", json=house).json()
    pid, mid = created["id"], created["mortgages"][0]["id"]
    r = client.post(f"/property/{pid}/mortgages/{mid}/balances", json={"date": "2030-01-01", "balance_gbp": 5})
    assert r.status_code == 422 and "at most 500" in r.json()["detail"]
    assert (
        client.post("/property", json={**HOUSE, "valuations": [{"date": "2001-01-01", "value_gbp": 1}] * 1}).status_code
        == 201
    )


def test_value_cap_is_refused_when_merge_exceeds_it():
    from datetime import date, timedelta

    from backend.common.property import add_valuation

    start = date(2000, 1, 1)
    points = [{"date": (start + timedelta(days=i)).isoformat(), "value_gbp": 1} for i in range(498)]
    entry = Property.model_validate({**HOUSE, "valuations": points}).to_stored()
    with pytest.raises(ValueError, match="at most 500"):
        add_valuation(entry, date(2031, 1, 1), 5)


def test_history_skips_a_property_before_its_first_valuation():
    later = {
        **HOUSE,
        "name": "Later House",
        "purchase_date": "2024-01-01",
        "purchase_price_gbp": 100000,
        "value_date": "2024-06-01",
        "value_gbp": 110000,
        "mortgages": [],
    }
    series = property_history([Property.model_validate(HOUSE), Property.model_validate(later)], ["alice", "bob"])
    by_date = {p["date"]: p for p in series}
    assert by_date["2020-01-15"]["value_gbp"] == 300000  # the later house is not counted yet
    assert by_date["2024-01-01"]["value_gbp"] == 300000 + 100000


def test_keep_history_ignores_an_unreadable_stored_entry():
    from backend.common.property import with_ids

    prop = Property.model_validate(HOUSE)
    entry = with_ids(prop, {"id": "abc", "name": "broken"})
    assert entry["id"] == "abc" and len(entry["valuations"]) == 2


def test_history_and_record_routes_enforce_access_demo_and_store_errors(client, monkeypatch):
    from backend.common.conditional_store import StoreUnavailable
    from backend.common.errors import PermissionDeniedError
    from backend.routes import property as routes

    pid = client.post("/property", json=HOUSE).json()["id"]
    params = {"owner": ["alice", "bob"]}

    monkeypatch.setattr(routes, "is_demo_request", lambda: True)
    assert client.get("/property/history", params=params).json() == {"series": []}
    monkeypatch.undo()
    monkeypatch.setattr(config, "disable_auth", True)

    def read_down(store):
        raise StoreUnavailable("down")

    monkeypatch.setattr(routes, "read_properties", read_down)
    assert client.get("/property/history", params=params).status_code == 503
    monkeypatch.undo()
    monkeypatch.setattr(config, "disable_auth", True)

    def deny(identity, owner, root=None):
        raise PermissionDeniedError("Forbidden", safe_detail="Forbidden")

    monkeypatch.setattr(routes, "ensure_owner_access", deny)
    assert client.get("/property/history", params=params).status_code == 403
    r = client.post(f"/property/{pid}/valuations", json={"date": "2026-12-01", "value_gbp": 1})
    assert r.status_code == 403


def test_current_figure_that_pushes_history_past_the_cap_is_rejected():
    from datetime import date, timedelta

    start = date(2000, 1, 1)
    values = [{"date": (start + timedelta(days=i)).isoformat(), "value_gbp": 1} for i in range(500)]
    with pytest.raises(ValueError, match="at most 500 recorded values"):
        Property.model_validate({**HOUSE, "purchase_price_gbp": None, "purchase_date": None, "valuations": values})
    balances = [{"date": (start + timedelta(days=i)).isoformat(), "balance_gbp": 1} for i in range(500)]
    with pytest.raises(ValueError, match="at most 500 recorded balances"):
        Property.model_validate({**HOUSE, "mortgages": [{**MORTGAGE, "balances": balances}]})


def test_id_less_edit_with_two_mortgages_from_one_lender_matches_in_stored_order(client):
    second = {**MORTGAGE, "balance_gbp": 50000}
    created = client.post("/property", json={**HOUSE, "mortgages": [MORTGAGE, second]}).json()
    pid = created["id"]
    first_id, second_id = (m["id"] for m in created["mortgages"])
    client.post(f"/property/{pid}/mortgages/{first_id}/balances", json={"date": "2025-01-01", "balance_gbp": 170000})
    client.post(f"/property/{pid}/mortgages/{second_id}/balances", json={"date": "2025-01-01", "balance_gbp": 60000})
    body = client.put(f"/property/{pid}", json={**HOUSE, "mortgages": [MORTGAGE, second]}).json()
    by_id = {m["id"]: m for m in body["mortgages"]}
    assert set(by_id) == {first_id, second_id}
    assert [b["balance_gbp"] for b in by_id[first_id]["balances"]] == [170000, 150000]
    assert [b["balance_gbp"] for b in by_id[second_id]["balances"]] == [60000, 50000]
