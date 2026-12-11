"""Closing and reopening an account (#12161)."""

import json
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common.account_identity import holds_anything
from backend.config import config

OWNER = "alice"
EMPTY_ISA = {
    "owner": OWNER,
    "account_type": "isa",
    "currency": "GBP",
    "isa_kind": "cash",
    "interest_rate": "1",
    "holdings": [{"ticker": "CASH.GBP", "units": 0.0}],
}
LEDGER = {
    "owner": OWNER,
    "account_type": "isa",
    "transactions": [
        {"type": "DEPOSIT", "date": "2025-05-01", "amount_minor": 10000},
        {"type": "WITHDRAWAL", "date": "2025-06-01", "amount_minor": 10000},
    ],
}


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.fixture
def owner_dir(tmp_path):
    root = tmp_path / OWNER
    _write(root / "person.json", {"owner": OWNER, "holdings": [], "viewers": []})
    _write(root / "isa.json", EMPTY_ISA)
    _write(root / "isa_transactions.json", LEDGER)
    _write(root / "sipp.json", {"account_type": "sipp", "holdings": [{"ticker": "CASH.GBP", "units": 50}]})
    return root


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    return TestClient(create_app())


def _close(client, account="isa", **body):
    return client.post(f"/accounts/{OWNER}/{account}/close", json=body)


def _summary(client):
    return next(o for o in client.get("/owners").json() if o["owner"] == OWNER)


def test_close_records_the_date_and_keeps_history(client, owner_dir):
    ledger = (owner_dir / "isa_transactions.json").read_bytes()

    resp = _close(client, "ISA", closed_date="2025-06-02")

    assert resp.status_code == 200
    assert resp.json() == {"status": "closed", "owner": OWNER, "account": "isa", "closed_date": "2025-06-02"}
    assert _read(owner_dir / "isa.json") == {**EMPTY_ISA, "closed_date": "2025-06-02"}
    assert (owner_dir / "isa_transactions.json").read_bytes() == ledger
    summary = _summary(client)
    assert summary["closed_accounts"] == {"isa": "2025-06-02"}
    assert "isa" in summary["accounts"]
    accounts = {a["account_type"]: a for a in client.get(f"/portfolio/{OWNER}").json()["accounts"]}
    assert accounts["isa"]["closed_date"] == "2025-06-02"
    rows = client.get("/transactions", params={"owner": OWNER}).json()
    assert len(rows) == 2


def test_closed_date_defaults_to_today_and_reopen_removes_it(client, owner_dir):
    assert _close(client).json()["closed_date"] == date.today().isoformat()

    resp = client.post(f"/accounts/{OWNER}/isa/reopen")

    assert resp.json() == {"status": "reopened", "owner": OWNER, "account": "isa"}
    assert _read(owner_dir / "isa.json") == EMPTY_ISA
    assert "closed_accounts" not in _summary(client)


def test_an_account_that_still_holds_something_stays_open(client, owner_dir):
    before = (owner_dir / "sipp.json").read_bytes()

    resp = _close(client, "sipp")

    assert resp.status_code == 409
    assert (owner_dir / "sipp.json").read_bytes() == before


def test_future_date_and_unknown_account_are_refused(client, owner_dir):
    tomorrow = (date.today() + timedelta(days=2)).isoformat()
    assert _close(client, closed_date=tomorrow).status_code == 400
    assert _close(client, "gia").status_code == 404
    assert client.post(f"/accounts/{OWNER}/person/reopen").status_code == 404


def test_cannot_be_closed_before_its_last_transaction(client, owner_dir):
    resp = _close(client, closed_date="2025-05-31")

    assert resp.status_code == 400
    assert "2025-06-01" in resp.json()["detail"]
    assert "closed_date" not in _read(owner_dir / "isa.json")


def test_editing_a_closed_account_keeps_it_closed(client, owner_dir):
    _close(client, closed_date="2025-06-02")

    assert client.patch(f"/accounts/{OWNER}/isa", json={"display_name": "Old ISA"}).status_code == 200

    assert _read(owner_dir / "isa.json")["closed_date"] == "2025-06-02"


def test_no_interest_is_generated_on_a_closed_account(client, owner_dir):
    _close(client, closed_date="2025-06-02")

    resp = client.post(f"/accounts/{OWNER}/isa/interest/generate", json={"dry_run": True})

    assert resp.json()["status"] == "skipped"
    assert resp.json()["skip_reason"] == "account_closed"


@pytest.mark.parametrize(
    ("holdings", "held"),
    [
        ([], False),
        ([{"ticker": "CASH.GBP", "units": 0.001}], False),
        ([{"ticker": "CASH.GBP", "units": -12.5}], True),
        ([{"ticker": "VWRL.L", "units": "3"}], True),
        ([{"ticker": "VWRL.L"}], True),
        ([{"ticker": "VWRL.L", "units": [3]}], True),
        ([{"ticker": "VWRL.L", "units": {"n": 3}}], True),
    ],
)
def test_holds_anything(holdings, held):
    assert holds_anything({"holdings": holdings}) is held


def test_current_listings_leave_a_closed_account_out(client, owner_dir):
    _close(client, closed_date="2025-06-02")

    manual = client.get("/holdings/manual", params={"owner": OWNER}).json()
    assert [a["account_type"] for a in manual["accounts"]] == ["sipp"]
    plan = client.get(f"/rebalance/{OWNER}/plan").json()
    assert [a["id"] for a in plan["available_accounts"]] == ["sipp"]
