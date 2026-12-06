import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend.common import accounts_store
from backend.routes import transactions


def _client(monkeypatch, tmp_path):
    app = FastAPI()
    app.include_router(transactions.router)
    # Pin the writable accounts root to the temp dir so writes never fall through
    # to the real repo data directory via resolve_accounts_root().
    app.state.accounts_root = tmp_path
    app.state.accounts_root_is_global = False
    monkeypatch.setattr(
        transactions,
        "config",
        SimpleNamespace(accounts_root=tmp_path, repo_root=None, offline_mode=False, app_env="local"),
    )
    monkeypatch.setattr(
        accounts_store,
        "portfolio_loader",
        SimpleNamespace(rebuild_account_holdings=lambda *a, **k: None),
    )
    monkeypatch.setattr(
        accounts_store,
        "portfolio_mod",
        SimpleNamespace(build_owner_portfolio=lambda *a, **k: None),
    )
    # File locking now lives in the accounts_store module.
    monkeypatch.setattr(accounts_store, "_lock_file", lambda f: None)
    monkeypatch.setattr(accounts_store, "_unlock_file", lambda f: None)
    return TestClient(app)


def test_validate_component():
    with pytest.raises(HTTPException):
        transactions._validate_component("bad name!", "owner")
    assert transactions._validate_component("good_name-1", "owner") == "good_name-1"


def test_create_transaction_success(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    data = {
        "owner": "bob",
        "account": "isa",
        "ticker": "ABC",
        "date": "2024-01-01",
        "price_gbp": 1.5,
        "units": 2,
        "fees": 0.1,
        "reason": "why",
    }
    resp = client.post("/transactions", json=data)
    assert resp.status_code == 201
    payload = resp.json()
    assert payload["ticker"] == "ABC"
    assert payload["account"] == "isa"
    assert payload["id"].startswith("bob:isa:")
    file_path = tmp_path / "bob" / "isa_transactions.json"
    assert file_path.exists()
    saved = json.loads(file_path.read_text())
    assert saved["transactions"][0]["ticker"] == "ABC"


def test_transaction_instrument_name(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    data = {
        "owner": "bob",
        "account": "isa",
        "ticker": "VWRL.L",
        "date": "2024-01-01",
        "price_gbp": 1.5,
        "units": 2,
        "reason": "why",
    }

    resp = client.post("/transactions", json=data)
    assert resp.status_code == 201
    payload = resp.json()
    assert payload["instrument_name"] == "Vanguard FTSE All-World UCITS ETF"

    list_resp = client.get("/transactions")
    assert list_resp.status_code == 200
    results = list_resp.json()
    assert results[0]["instrument_name"] == "Vanguard FTSE All-World UCITS ETF"


def test_create_transaction_missing_reason(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    data = {
        "owner": "bob",
        "account": "isa",
        "ticker": "ABC",
        "date": "2024-01-01",
        "price_gbp": 1.5,
        "units": 2,
    }
    resp = client.post("/transactions", json=data)
    assert resp.status_code == 400


def test_update_transaction_same_location(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    create_data = {
        "owner": "bob",
        "account": "isa",
        "ticker": "ABC",
        "date": "2024-01-01",
        "price_gbp": 1.5,
        "units": 2,
        "reason": "why",
    }
    create_resp = client.post("/transactions", json=create_data)
    tx_id = create_resp.json()["id"]

    update_data = {
        "owner": "bob",
        "account": "isa",
        "ticker": "ABC",
        "date": "2024-01-02",
        "price_gbp": 2.0,
        "units": 2,
        "reason": "updated",
    }
    resp = client.put(f"/transactions/{tx_id}", json=update_data)
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["id"] == tx_id
    assert payload["price_gbp"] == 2.0

    file_path = tmp_path / "bob" / "isa_transactions.json"
    saved = json.loads(file_path.read_text())
    assert saved["transactions"][0]["price_gbp"] == 2.0


def test_update_transaction_move_account(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    create_data = {
        "owner": "bob",
        "account": "isa",
        "ticker": "ABC",
        "date": "2024-01-01",
        "price_gbp": 1.5,
        "units": 2,
        "reason": "why",
    }
    create_resp = client.post("/transactions", json=create_data)
    original_id = create_resp.json()["id"]

    update_data = {
        "owner": "bob",
        "account": "sipp",
        "ticker": "ABC",
        "date": "2024-01-02",
        "price_gbp": 1.0,
        "units": 5,
        "reason": "moved",
    }
    resp = client.put(f"/transactions/{original_id}", json=update_data)
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["account"] == "sipp"
    assert payload["id"].startswith("bob:sipp:")
    assert payload["id"] != original_id

    isa_path = tmp_path / "bob" / "isa_transactions.json"
    sipp_path = tmp_path / "bob" / "sipp_transactions.json"
    isa_saved = json.loads(isa_path.read_text())
    assert isa_saved["transactions"] == []
    sipp_saved = json.loads(sipp_path.read_text())
    assert len(sipp_saved["transactions"]) == 1
    assert sipp_saved["transactions"][0]["price_gbp"] == 1.0


def test_delete_transaction(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)
    create_data = {
        "owner": "bob",
        "account": "isa",
        "ticker": "ABC",
        "date": "2024-01-01",
        "price_gbp": 1.5,
        "units": 2,
        "reason": "why",
    }
    create_resp = client.post("/transactions", json=create_data)
    tx_id = create_resp.json()["id"]

    resp = client.delete(f"/transactions/{tx_id}")
    assert resp.status_code == 200
    assert resp.json()["status"] == "deleted"

    file_path = tmp_path / "bob" / "isa_transactions.json"
    saved = json.loads(file_path.read_text())
    assert saved["transactions"] == []


def test_create_transaction_no_accounts_root(monkeypatch):
    app = FastAPI()
    app.include_router(transactions.router)
    monkeypatch.setattr(transactions, "config", SimpleNamespace(accounts_root=None))
    client = TestClient(app)
    resp = client.post(
        "/transactions",
        json={
            "owner": "a",
            "account": "b",
            "ticker": "T",
            "date": "2024-01-01",
            "price_gbp": 1,
            "units": 1,
            "reason": "r",
        },
    )
    assert resp.status_code == 400


def test_list_transactions_filter(monkeypatch):
    app = FastAPI()
    app.include_router(transactions.router)
    client = TestClient(app)
    sample = [
        transactions.Transaction(owner="a", account="isa", date="2024-01-01"),
        transactions.Transaction(owner="a", account="sipp", date="2024-02-01"),
        transactions.Transaction(owner="b", account="isa", date="2024-01-01"),
    ]
    monkeypatch.setattr(transactions, "load_all_transactions", lambda *_a, **_k: sample)
    resp = client.get(
        "/transactions",
        params={
            "owner": "a",
            "account": "ISA",
            "start": "2024-01-01",
            "end": "2024-01-31",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["account"] == "isa"


def test_transactions_with_compliance_account_case(monkeypatch, tmp_path):
    app = FastAPI()
    app.include_router(transactions.router)
    app.state.accounts_root = tmp_path
    client = TestClient(app)
    sample = [transactions.Transaction(owner="a", account="isa", date="2024-01-01")]
    monkeypatch.setattr(transactions, "load_all_transactions", lambda *_a, **_k: sample)
    monkeypatch.setattr(
        transactions,
        "compliance",
        SimpleNamespace(evaluate_trades=lambda owner, txs, root: [{**t, "warnings": []} for t in txs]),
    )
    resp = client.get(
        "/transactions/compliance",
        params={"owner": "a", "account": "ISA"},
    )
    assert resp.status_code == 200
    assert len(resp.json()["transactions"]) == 1


def _compliance_client(monkeypatch, tmp_path, sample, evaluate_trades):
    app = FastAPI()
    app.include_router(transactions.router)
    app.state.accounts_root = tmp_path
    monkeypatch.setattr(transactions, "load_all_transactions", lambda *_a, **_k: sample)
    monkeypatch.setattr(transactions, "compliance", SimpleNamespace(evaluate_trades=evaluate_trades))
    return TestClient(app)


def test_transactions_compliance_engine_reads_units_when_shares_is_empty(monkeypatch, tmp_path):
    """model_dump() rows carry ``shares: None``; the engine must see ``units`` (#11632 case 1)."""
    sample = [
        transactions.Transaction(owner="a", account="isa", date="2024-01-01", type="BUY", ticker="AAA.L", units=100),
        transactions.Transaction(owner="a", account="isa", date="2024-01-05", type="SELL", ticker="AAA.L", units=10),
        transactions.Transaction(owner="a", account="isa", date="2024-01-06", type="SELL", ticker="AAA.L", shares=5),
    ]
    seen = []

    def evaluate(owner, txs, root):
        seen.extend(txs)
        # The engine's own read: ``shares`` first, then ``units``.
        return [{**t, "warnings": [f"qty={t.get('shares', t.get('units'))}"]} for t in txs]

    resp = _compliance_client(monkeypatch, tmp_path, sample, evaluate).get(
        "/transactions/compliance", params={"owner": "a"}
    )

    assert resp.status_code == 200
    rows = resp.json()["transactions"]
    assert [r["warnings"] for r in rows] == [["qty=100.0"], ["qty=10.0"], ["qty=5.0"]]
    assert "shares" not in seen[0] and seen[2]["shares"] == 5
    # The response keeps the ledger's fields as they were.
    assert rows[0]["shares"] is None and rows[0]["units"] == 100


def test_transactions_compliance_marks_tickerless_trades_unchecked(monkeypatch, tmp_path):
    """A buy/sell with no ticker is reported as not checked (#11632 case 4)."""
    sample = [
        transactions.Transaction(owner="a", account="isa", date="2024-01-01", type="BUY", units=1),
        transactions.Transaction(owner="a", account="isa", date="2024-01-02", type="SELL", ticker="  ", units=1),
        transactions.Transaction(owner="a", account="isa", date="2024-01-03", type="DIVIDEND"),
        transactions.Transaction(owner="a", account="isa", date="2024-01-04", type="SELL", ticker="AAA.L", units=1),
    ]
    client = _compliance_client(
        monkeypatch, tmp_path, sample, lambda owner, txs, root: [{**t, "warnings": []} for t in txs]
    )

    rows = client.get("/transactions/compliance", params={"owner": "a"}).json()["transactions"]

    assert [r["compliance_checked"] for r in rows] == [False, False, True, True]
    assert all(r["warnings"] == [] for r in rows)


def test_list_dividends_account_case(monkeypatch):
    app = FastAPI()
    app.include_router(transactions.router)
    client = TestClient(app)
    sample = [
        transactions.Transaction(
            owner="a",
            account="isa",
            type="DIVIDEND",
            ticker="ABC",
            date="2024-01-01",
        )
    ]
    monkeypatch.setattr(transactions, "load_all_transactions", lambda *_a, **_k: sample)
    resp = client.get(
        "/dividends",
        params={"owner": "a", "account": "ISA"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
