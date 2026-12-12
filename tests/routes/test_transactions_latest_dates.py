"""``GET /transactions/latest-dates`` summarises a ledger without returning it (#12204)."""

import json
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import config

TODAY = date.today().isoformat()
FUTURE = (date.today() + timedelta(days=5)).isoformat()


def _write(root, owner, account, rows):
    folder = root / owner
    folder.mkdir(parents=True, exist_ok=True)
    doc = {"owner": owner, "account_type": account, "transactions": rows}
    (folder / f"{account}_transactions.json").write_text(json.dumps(doc))


def _row(day, **extra):
    # The loader adds owner and account from the file, so rows do not carry them.
    return {"ticker": "PFE", "date": day, "type": "BUY", "units": 1, **extra}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    _write(
        tmp_path,
        "alice",
        "ISA",
        [
            _row("2024-03-01"),
            _row("2024-05-01"),
            _row("2025-01-01", synthetic=True),
            _row("2025-02-01", estimated=True),
            _row(FUTURE),
        ],
    )
    _write(tmp_path, "alice", "SIPP", [_row("2024-02-02", generated_interest=True)])
    _write(tmp_path, "bob", "ISA", [_row("2023-01-01")])
    return TestClient(create_app())


def test_latest_recorded_date_per_account(client):
    resp = client.get("/transactions/latest-dates", params={"owner": "alice", "on_or_before": TODAY})
    assert resp.status_code == 200
    # Generated rows and future-dated rows are ignored; SIPP has no recorded row.
    assert resp.json() == {"owner": "alice", "latest": {"isa": "2024-05-01"}}


def test_only_the_requested_owner(client):
    resp = client.get("/transactions/latest-dates", params={"owner": "bob", "on_or_before": TODAY})
    assert resp.json()["latest"] == {"isa": "2023-01-01"}


def test_matches_the_full_ledger(client):
    full = client.get("/transactions", params={"owner": "alice"}).json()
    recorded = [
        r["date"]
        for r in full
        if r["account"].lower() == "isa"
        and not (r.get("synthetic") or r.get("estimated") or r.get("cost_estimate") or r.get("generated_interest"))
        and r["date"] <= TODAY
    ]
    latest = client.get("/transactions/latest-dates", params={"owner": "alice", "on_or_before": TODAY})
    assert latest.json()["latest"]["isa"] == max(recorded)


def test_owner_is_required(client):
    assert client.get("/transactions/latest-dates").status_code == 400
