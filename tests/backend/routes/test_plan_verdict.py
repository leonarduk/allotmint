"""GET /plan-verdict/{owner}/baseline and POST /plan-verdict/{owner} (#12079)."""

from __future__ import annotations

import datetime as dt
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.common.errors import OwnerNotFoundError, PermissionDeniedError
from backend.routes import plan_verdict as route

VERDICT = {
    "run_out_year": None,
    "end_year": 2060,
    "lowest_balance_gbp": 12_345.67,
    "lowest_year": 2055,
    "starting_savings_gbp": 10_000.0,
    "pension_pots_gbp": 20_000.0,
    "end_money_gbp": 30_000.0,
}
INPUTS = {"people": [{"owner": "alex"}, {"owner": "sam"}], "targetAnnual": 24_000}


class _Clock:
    now = dt.datetime(2026, 11, 1, 9, 0, tzinfo=dt.timezone.utc)


@pytest.fixture()
def client(monkeypatch, tmp_path):
    accounts = tmp_path / "accounts"
    for owner in ("alex", "sam"):
        (accounts / owner).mkdir(parents=True)
    (accounts / "alex" / "sipp_transactions.json").write_text(
        json.dumps(
            {
                "account_type": "sipp",
                "transactions": [{"date": "2026-11-20", "type": "DEPOSIT", "amount_minor": 100_000}],
            }
        )
    )
    (accounts / "sam" / "isa_transactions.json").write_text(
        json.dumps(
            {
                "account_type": "isa",
                "transactions": [{"date": "2026-11-21", "type": "WITHDRAWAL", "amount_minor": 30_000}],
            }
        )
    )
    monkeypatch.delenv("PLAN_VERDICTS_URI", raising=False)
    monkeypatch.setattr(route, "_now", lambda: _Clock.now)
    app = FastAPI()
    app.include_router(route.router)
    app.state.accounts_root = accounts
    _Clock.now = dt.datetime(2026, 11, 1, 9, 0, tzinfo=dt.timezone.utc)
    return TestClient(app)


def test_stores_the_plan_status_checks_with_the_snapshot(client):
    body = {"verdict": VERDICT, "inputs": INPUTS, "checks": ["readiness"]}
    assert client.post("/plan-verdict/alex", json=body).status_code == 200
    _Clock.now = dt.datetime(2026, 12, 11, 9, 0, tzinfo=dt.timezone.utc)
    assert client.get("/plan-verdict/alex/baseline").json()["baseline"]["checks"] == ["readiness"]


def test_records_then_returns_it_as_the_next_visits_baseline_with_flows(client, tmp_path):
    assert client.get("/plan-verdict/alex/baseline").json() == {"baseline": None, "flows": {}}

    resp = client.post("/plan-verdict/alex", json={"verdict": VERDICT, "inputs": INPUTS})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"stored": True, "recorded_at": "2026-11-01T09:00:00+00:00"}
    assert (tmp_path / "plan_verdicts" / "alex.json").exists()

    # Within the visit, nothing earlier to compare with.
    _Clock.now = dt.datetime(2026, 11, 1, 9, 30, tzinfo=dt.timezone.utc)
    assert client.get("/plan-verdict/alex/baseline").json()["baseline"] is None

    _Clock.now = dt.datetime(2026, 12, 11, 9, 0, tzinfo=dt.timezone.utc)
    body = client.get("/plan-verdict/alex/baseline").json()
    assert body["baseline"]["verdict"] == VERDICT
    assert body["baseline"]["inputs"] == INPUTS
    assert body["baseline"]["change"] is None
    assert body["flows"] == {
        "alex": {"pension_gbp": 1000.0, "savings_gbp": 0.0, "skipped": 0},
        "sam": {"pension_gbp": 0.0, "savings_gbp": -300.0, "skipped": 0},
    }


def test_stores_the_change_and_its_parts(client):
    change = {
        "previous_recorded_at": "2026-10-01T09:00:00+00:00",
        "change_gbp": 100.0,
        "parts_gbp": {"time": 0, "ledger": 30, "markets": 70, "spending": 0, "assumptions": 0},
    }
    client.post("/plan-verdict/alex", json={"verdict": VERDICT, "inputs": INPUTS, "change": change})
    _Clock.now = dt.datetime(2026, 12, 11, 9, 0, tzinfo=dt.timezone.utc)
    assert client.get("/plan-verdict/alex/baseline").json()["baseline"]["change"] == change


@pytest.mark.parametrize(
    "body",
    [
        {"verdict": {**VERDICT, "lowest_balance_gbp": "nan"}, "inputs": INPUTS},
        {"verdict": {**VERDICT, "end_year": 1}, "inputs": INPUTS},
        {"verdict": VERDICT, "inputs": {"blob": "x" * (route.MAX_INPUTS_BYTES + 1)}},
        {
            "verdict": VERDICT,
            "inputs": INPUTS,
            "change": {"previous_recorded_at": "x", "change_gbp": 1, "parts_gbp": {"luck": 1}},
        },
        # Some causes only: the stored parts would not add up.
        {
            "verdict": VERDICT,
            "inputs": INPUTS,
            "change": {"previous_recorded_at": "x", "change_gbp": 1, "parts_gbp": {"markets": 1}},
        },
    ],
)
def test_rejects_bad_snapshots(client, body):
    assert client.post("/plan-verdict/alex", json=body).status_code == 422


def test_an_unreadable_store_refuses_the_write(client, tmp_path):
    stored = tmp_path / "plan_verdicts" / "alex.json"
    stored.parent.mkdir()
    stored.write_text("{not json", encoding="utf-8")

    resp = client.post("/plan-verdict/alex", json={"verdict": VERDICT, "inputs": INPUTS})
    assert resp.status_code == 503
    assert stored.read_text(encoding="utf-8") == "{not json"
    # Reading still answers, with nothing to compare against.
    assert client.get("/plan-verdict/alex/baseline").json()["baseline"] is None


def test_demo_session_never_writes(client, monkeypatch, tmp_path):
    monkeypatch.setattr(route, "is_demo_request", lambda: True)
    resp = client.post("/plan-verdict/alex", json={"verdict": VERDICT, "inputs": INPUTS})
    assert resp.json() == {"stored": False, "recorded_at": None}
    assert not (tmp_path / "plan_verdicts").exists()


def test_unknown_owner_is_rejected(client):
    with pytest.raises(OwnerNotFoundError):
        client.get("/plan-verdict/nobody/baseline")


def test_flows_leave_out_people_gone_or_not_the_callers_to_read(client, monkeypatch):
    inputs = {"people": [{"owner": "alex"}, {"owner": "sam"}, {"owner": "gone"}]}
    client.post("/plan-verdict/alex", json={"verdict": VERDICT, "inputs": inputs})
    real_check = route.ensure_owner_access

    def sam_is_private(identity, owner, accounts_root):
        if owner == "sam":
            raise PermissionDeniedError("not yours")
        return real_check(identity, owner, accounts_root)

    monkeypatch.setattr(route, "ensure_owner_access", sam_is_private)
    _Clock.now = dt.datetime(2026, 12, 11, 9, 0, tzinfo=dt.timezone.utc)
    flows = client.get("/plan-verdict/alex/baseline").json()["flows"]
    assert flows == {
        "alex": {"pension_gbp": 1000.0, "savings_gbp": 0.0, "skipped": 0},
        "sam": None,
        "gone": None,
    }


def test_snapshots_are_stamped_with_the_time_in_utc():
    now = route._now()
    assert now.utcoffset() == dt.timedelta(0)


def test_only_the_owner_reads_or_writes(client, monkeypatch):
    from backend.auth import get_current_user
    from backend.common import authz

    monkeypatch.setattr(authz.config, "disable_auth", False, raising=False)
    client.app.dependency_overrides[get_current_user] = lambda: "bob"
    with pytest.raises(PermissionDeniedError):
        client.get("/plan-verdict/alex/baseline")
    with pytest.raises(PermissionDeniedError):
        client.post("/plan-verdict/alex", json={"verdict": VERDICT, "inputs": INPUTS})
