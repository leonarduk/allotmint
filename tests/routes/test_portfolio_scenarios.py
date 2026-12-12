"""/scenarios/{owner} saved what-if portfolios (#12206)."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.common import portfolio_scenarios, strategy_stress
from backend.common.errors import OwnerNotFoundError
from backend.routes import portfolio_scenarios as scenarios_route
from backend.routes import strategies as strategies_route

HOLDINGS = [
    {"ticker": "vwrl.l", "name": "World", "units": 10, "market_value_gbp": 1000.0},
    {"ticker": "IGLT.L", "units": 5, "market_value_gbp": 500.0},
]


@pytest.fixture()
def client(tmp_path):
    accounts = tmp_path / "accounts"
    for owner in ("alex", "bob"):
        (accounts / owner).mkdir(parents=True)
    app = FastAPI()
    app.include_router(scenarios_route.router)
    app.include_router(strategies_route.router)
    app.state.accounts_root = accounts
    client = TestClient(app)
    client.accounts = accounts
    return client


def _create(client, name="Sell X", owner="alex"):
    resp = client.post(f"/scenarios/{owner}", json={"name": name, "holdings": HOLDINGS})
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_round_trip_save_list_reload_update_delete(client):
    created = _create(client)
    assert created["holdings"][0]["ticker"] == "VWRL.L"
    listed = client.get("/scenarios/alex").json()
    assert listed["hypothetical"] is True
    assert [s["id"] for s in listed["scenarios"]] == [created["id"]]
    assert client.get(f"/scenarios/alex/{created['id']}").json()["name"] == "Sell X"

    resp = client.put(f"/scenarios/alex/{created['id']}", json={"name": "Renamed"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "Renamed"
    assert len(resp.json()["holdings"]) == 2

    deleted = client.delete(f"/scenarios/alex/{created['id']}")
    assert deleted.status_code == 200
    assert deleted.json() == {"status": "deleted", "id": created["id"]}
    assert client.get(f"/scenarios/alex/{created['id']}").status_code == 404
    assert client.delete(f"/scenarios/alex/{created['id']}").status_code == 404


def test_scenarios_are_per_owner_and_never_touch_holdings(client):
    _create(client)
    assert client.get("/scenarios/bob").json()["scenarios"] == []
    files = sorted(p.name for p in (client.accounts / "alex").iterdir())
    assert files == ["scenarios.json"]


@pytest.mark.parametrize(
    "body",
    [
        {"name": "", "holdings": []},
        {"name": "x" * 81, "holdings": []},
        {"name": "ok", "holdings": [{"ticker": "", "units": 1}]},
        {"name": "ok", "holdings": [{"ticker": "A", "units": "lots"}]},
        {"name": "ok", "holdings": [{"ticker": "A", "units": -1}]},
        {"name": "ok", "holdings": [{"ticker": "A", "units": 1, "market_value_gbp": -5}]},
        {"name": "ok", "holdings": [{"ticker": "A", "units": 0, "market_value_gbp": 500}]},
    ],
)
def test_rejects_bad_input(client, body):
    assert client.post("/scenarios/alex", json=body).status_code == 400


def test_unknown_owner_is_rejected(client):
    with pytest.raises(OwnerNotFoundError):
        client.get("/scenarios/nobody")


def test_corrupt_file_is_409_and_not_overwritten(client):
    path = client.accounts / "alex" / "scenarios.json"
    path.write_text("{not json")
    assert client.post("/scenarios/alex", json={"name": "a", "holdings": []}).status_code == 409
    assert path.read_text() == "{not json"


def test_stress_returns_scenario_columns_flagged_hypothetical(client, monkeypatch):
    created = _create(client)
    seen = {}

    def fake_stress(owner, event, horizons, accounts_root, scenarios=None):
        seen["ids"] = [s["id"] for s in scenarios]
        return {"scenarios": [{"id": s["id"], "hypothetical": True} for s in scenarios]}

    monkeypatch.setattr(strategies_route, "stress_strategies", fake_stress)
    resp = client.post("/strategies/alex/stress", json={"date": "2020-02-19", "scenario_ids": [created["id"]]})
    assert resp.status_code == 200, resp.text
    assert seen["ids"] == [created["id"]]
    assert resp.json()["scenarios"][0]["hypothetical"] is True


def test_stress_unknown_scenario_is_404(client):
    resp = client.post("/strategies/alex/stress", json={"date": "2020-02-19", "scenario_ids": ["scn-nope"]})
    assert resp.status_code == 404


def test_scenario_result_replays_saved_values(monkeypatch):
    monkeypatch.setattr(
        strategy_stress,
        "apply_historical_event_portfolio",
        lambda pf, event, horizons, holding_fallback: {
            label: {"delta_gbp": -150.0, "coverage_pct": 100.0, "return_basis": "price"} for label in horizons
        },
    )
    scenario = {"id": "scn-1", "name": "S", "holdings": [{"ticker": "A", "market_value_gbp": 1000.0}, {"ticker": "B"}]}
    row = strategy_stress.scenario_result(scenario, {"date": "2020-02-19"}, {"1m": 30})
    assert row["hypothetical"] is True
    assert row["baseline_total_value_gbp"] == 1000.0
    assert row["horizons"]["1m"]["return_pct"] == -15.0
    assert row["horizons"]["1m"]["return_basis"] == "price"


def test_structurally_wrong_file_is_409_and_not_overwritten(client):
    path = client.accounts / "alex" / "scenarios.json"
    path.write_text("[1, 2]")
    assert client.post("/scenarios/alex", json={"name": "a", "holdings": []}).status_code == 409
    assert path.read_text() == "[1, 2]"


def test_scenario_with_no_priced_holdings_has_empty_return_not_an_error():
    scenario = {"id": "scn-1", "name": "S", "holdings": [{"ticker": "A", "market_value_gbp": None}]}
    row = strategy_stress.scenario_result(scenario, {"date": "2020-02-19"}, {"1m": 30})
    assert row["baseline_total_value_gbp"] == 0.0
    assert row["horizons"]["1m"]["return_pct"] is None


def test_non_list_file_is_409(client):
    (client.accounts / "alex" / "scenarios.json").write_text('{"a": 1}')
    assert client.get("/scenarios/alex").status_code == 409
    assert client.get("/scenarios/alex/scn-x").status_code == 409
    assert client.delete("/scenarios/alex/scn-x").status_code == 409
    assert client.put("/scenarios/alex/scn-x", json={"name": "n"}).status_code == 409


def test_unreadable_file_blocks_stress_with_scenarios(client):
    (client.accounts / "alex" / "scenarios.json").write_text("{bad")
    resp = client.post("/strategies/alex/stress", json={"date": "2020-02-19", "scenario_ids": ["scn-1"]})
    assert resp.status_code == 409


def test_unknown_scenario_id_is_404_on_get_put_delete(client):
    assert client.get("/scenarios/alex/scn-nope").status_code == 404
    assert client.put("/scenarios/alex/scn-nope", json={"name": "n"}).status_code == 404
    assert client.delete("/scenarios/alex/scn-nope").status_code == 404


@pytest.mark.parametrize(
    "holdings",
    [
        "not a list",
        ["not an object"],
        [{"ticker": "A", "units": 1}] * 501,
    ],
)
def test_rejects_malformed_holdings(client, holdings):
    assert client.post("/scenarios/alex", json={"name": "ok", "holdings": holdings}).status_code in (400, 422)


def test_update_replaces_holdings_and_base_owners_and_leaves_others_alone(client):
    first = _create(client, "A")
    other = _create(client, "B")
    resp = client.put(
        f"/scenarios/alex/{first['id']}",
        json={"holdings": [{"ticker": "x", "units": 2, "market_value_gbp": 10}], "base_owners": ["alex"]},
    )
    assert resp.status_code == 200
    assert resp.json()["holdings"][0]["ticker"] == "X"
    assert resp.json()["base_owners"] == ["alex"]
    assert client.get(f"/scenarios/alex/{other['id']}").json()["name"] == "B"
    assert client.put(f"/scenarios/alex/{first['id']}", json={"holdings": [{"ticker": ""}]}).status_code == 400
    renamed = client.put(f"/scenarios/alex/{other['id']}", json={"name": "B2"})
    assert renamed.json()["name"] == "B2"
    assert client.get(f"/scenarios/alex/{first['id']}").json()["base_owners"] == ["alex"]


def test_scenario_limit(client):
    for i in range(20):
        _create(client, f"S{i}")
    resp = client.post("/scenarios/alex", json={"name": "one too many", "holdings": []})
    assert resp.status_code == 400


@pytest.mark.parametrize(
    "raw",
    ["nope", ["nope"], [{"ticker": "A", "units": float("inf")}], [{"ticker": "A", "units": float("nan")}]],
)
def test_clean_holdings_rejects_bad_shapes_and_non_finite_numbers(raw):
    with pytest.raises(ValueError):
        portfolio_scenarios.clean_holdings(raw)


def test_stress_replays_two_scenarios_in_request_order_and_dedupes(client, monkeypatch):
    first = _create(client, "Sell X")
    second = _create(client, "Buy Y")
    seen = {}

    def fake_stress(owner, event, horizons, accounts_root, scenarios=None):
        seen["names"] = [s["name"] for s in scenarios]
        return {}

    monkeypatch.setattr(strategies_route, "stress_strategies", fake_stress)
    ids = [second["id"], first["id"], second["id"]]
    resp = client.post("/strategies/alex/stress", json={"date": "2020-02-19", "scenario_ids": ids})
    assert resp.status_code == 200, resp.text
    assert seen["names"] == ["Buy Y", "Sell X"]
