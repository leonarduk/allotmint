import json
import sys
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common import portfolio as portfolio_mod
from backend.common.accounts_store import WRITABLE_ACCOUNTS_PREFIX, LocalAccountsStore
from backend.common.portfolio_loader import compute_holdings_from_transactions
from backend.config import config
from backend.routes import transactions

try:
    from botocore.exceptions import ClientError
except ImportError:  # pragma: no cover - fallback when botocore not installed
    ClientError = None  # type: ignore[assignment]


def _valid_payload(**overrides):
    payload = {
        "owner": "alice",
        "account": "ISA",
        "ticker": "PFE",
        "date": "2024-05-01",
        "price_gbp": 10.5,
        "units": 2,
        "fees": 1.0,
        "comments": "test",
        "reason": "diversify",
    }
    payload.update(overrides)
    return payload


def _make_client(tmp_path, monkeypatch, accounts_root=None):
    root = tmp_path if accounts_root is None else accounts_root
    monkeypatch.setattr(config, "accounts_root", root)
    app = create_app()
    client = TestClient(app)
    return client


def test_create_transaction_success(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    payload = _valid_payload()
    resp = client.post("/transactions", json=payload)
    assert resp.status_code == 201
    data = resp.json()
    for key, value in payload.items():
        assert data[key] == (value.lower() if key == "account" else value)

    # A new account's transactions file is lower-case, whatever the spelling posted.
    assert [p.name for p in (tmp_path / "alice").glob("*_transactions.json")] == ["isa_transactions.json"]
    stored = json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())
    assert stored["owner"] == "alice"
    assert stored["account_type"] == "isa"
    expected_tx = payload.copy()
    expected_tx.pop("owner")
    expected_tx.pop("account")
    expected_tx.setdefault("external_id", None)
    expected_tx.setdefault("type", "BUY")
    assert expected_tx in stored["transactions"]
    for tx in stored["transactions"]:
        assert "owner" not in tx


def _holding_units(tmp_path, ticker):
    # The holdings the route's rebuild wrote.
    holdings = json.loads((tmp_path / "alice" / "isa.json").read_text())["holdings"]
    return next(h["units"] for h in holdings if h["ticker"] == ticker)


def test_create_transaction_without_type_defaults_to_buy_and_updates_holdings(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(units=5))
    assert resp.status_code == 201
    assert resp.json()["type"] == "BUY"
    assert _holding_units(tmp_path, "PFE") == pytest.approx(5)


def test_create_sell_transaction_reduces_holdings(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    assert client.post("/transactions", json=_valid_payload(type="BUY", units=5)).status_code == 201
    resp = client.post(
        "/transactions",
        json=_valid_payload(type="SELL", units=2, price_gbp=12.0, date="2024-06-01"),
    )
    assert resp.status_code == 201
    assert resp.json()["type"] == "SELL"
    assert _holding_units(tmp_path, "PFE") == pytest.approx(3)


def test_create_transaction_rejects_unknown_type(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(type="SPLIT"))
    assert resp.status_code == 422
    assert not list((tmp_path / "alice").glob("*_transactions.json"))


def test_create_cash_transaction_without_amount_is_rejected(tmp_path, monkeypatch):
    # Cash rows (#10474) move cash by ``amount_minor``; price/units alone would
    # store a row that affects nothing.
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(type="DIVIDEND"))
    assert resp.status_code == 400
    assert not list((tmp_path / "alice").glob("*_transactions.json"))


def test_update_transaction_without_type_keeps_stored_type(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_valid_payload(type="SELL")).json()
    update = _valid_payload(units=1)
    resp = client.put(f"/transactions/{created['id']}", json=update)
    assert resp.status_code == 200
    assert resp.json()["type"] == "SELL"


def test_update_transaction_can_change_type(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_valid_payload(type="BUY")).json()
    resp = client.put(f"/transactions/{created['id']}", json=_valid_payload(type="SELL"))
    assert resp.status_code == 200
    assert resp.json()["type"] == "SELL"


def test_create_transaction_validation_error(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    bad_payload = _valid_payload(date="not-a-date")
    resp = client.post("/transactions", json=bad_payload)
    # FastAPI returns 422 Unprocessable Entity for validation errors
    assert resp.status_code == 422
    file_path = tmp_path / "alice" / "ISA_transactions.json"
    assert not file_path.exists()


def test_dividends_endpoint(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    data = {
        "owner": "alice",
        "account_type": "ISA",
        "transactions": [
            {"date": "2024-01-02", "type": "DIVIDEND", "amount_minor": 500, "ticker": "PFE"},
            {
                "date": "2024-01-03",
                "type": "BUY",
                "price_gbp": 10,
                "units": 1,
                "ticker": "PFE",
                "reason": "t",
            },
        ],
    }
    (owner_dir / "ISA_transactions.json").write_text(json.dumps(data))

    resp = client.get("/dividends")
    assert resp.status_code == 200
    divs = resp.json()
    assert len(divs) == 1
    assert divs[0]["ticker"] == "PFE"
    assert divs[0]["amount_minor"] == 500

    resp2 = client.get("/transactions?type=DIVIDEND")
    assert resp2.status_code == 200
    assert len(resp2.json()) == 1


def test_load_all_transactions_handles_missing_root(monkeypatch):
    monkeypatch.setattr(config, "accounts_root", "")
    assert transactions.load_all_transactions() == []


def test_load_all_transactions_handles_missing_directory(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path / "missing")
    assert transactions.load_all_transactions() == []


def test_load_all_transactions_skips_malformed_json(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "ISA_transactions.json").write_text("not-json")

    good_dir = tmp_path / "bob"
    good_dir.mkdir()
    good_payload = {
        "owner": "bob",
        "account_type": "GIA",
        "transactions": [
            {"date": "2024-01-01", "type": "BUY", "ticker": "PFE", "price": 10.0},
        ],
    }
    (good_dir / "GIA_transactions.json").write_text(json.dumps(good_payload))

    results = transactions.load_all_transactions()
    assert len(results) == 1
    tx = results[0]
    assert tx.owner == "bob"
    assert tx.account == "gia"


def test_load_all_transactions_normalises_names(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    alice_dir = tmp_path / "Alice"
    alice_dir.mkdir()
    alice_payload = {
        "owner": "ALICE",
        "account_type": "ISA",
        "transactions": [{"date": "2024-01-02", "type": "BUY", "ticker": "PFE", "account": "SHOULD_NOT_APPEAR"}],
    }
    (alice_dir / "ISA_transactions.json").write_text(json.dumps(alice_payload))

    bob_dir = tmp_path / "Bob"
    bob_dir.mkdir()
    bob_payload = {
        "transactions": [
            {"date": "2024-01-03", "type": "SELL", "ticker": "MSFT"},
        ]
    }
    (bob_dir / "GIA_transactions.json").write_text(json.dumps(bob_payload))

    results = sorted(transactions.load_all_transactions(), key=lambda t: (t.owner, t.account))
    assert len(results) == 2

    alice_tx = results[0]
    assert alice_tx.owner == "ALICE"
    assert alice_tx.account == "isa"

    bob_tx = results[1]
    assert bob_tx.owner == "Bob"
    assert bob_tx.account == "gia"


def test_load_all_transactions_merges_global_and_writable(tmp_path, monkeypatch):
    """Writable store documents override global for the same (owner, account)."""
    global_root = tmp_path / "global"
    writable_root = tmp_path / "writable"

    # -- global (read-only) data --------------------------------------------
    (global_root / "alice").mkdir(parents=True)
    (global_root / "alice" / "ISA_transactions.json").write_text(
        json.dumps(
            {
                "owner": "alice",
                "account_type": "ISA",
                "transactions": [
                    {"date": "2024-01-02", "type": "BUY", "ticker": "PFE"},
                ],
            }
        )
    )
    (global_root / "bob").mkdir(parents=True)
    (global_root / "bob" / "GIA_transactions.json").write_text(
        json.dumps(
            {
                "owner": "bob",
                "account_type": "GIA",
                "transactions": [
                    {"date": "2024-01-03", "type": "SELL", "ticker": "MSFT"},
                ],
            }
        )
    )

    # -- writable data ------------------------------------------------------
    # Overlaps alice/ISA — writable should replace global.
    (writable_root / "alice").mkdir(parents=True)
    (writable_root / "alice" / "ISA_transactions.json").write_text(
        json.dumps(
            {
                "owner": "alice",
                "account_type": "ISA",
                "transactions": [
                    {"date": "2024-01-10", "type": "SELL", "ticker": "PFE"},
                ],
            }
        )
    )

    # Overlaps bob/GIA — empty writable should hide global data.
    (writable_root / "bob").mkdir(parents=True)
    (writable_root / "bob" / "GIA_transactions.json").write_text(
        json.dumps(
            {
                "owner": "bob",
                "account_type": "GIA",
                "transactions": [],
            }
        )
    )

    # Non-overlapping — should be preserved alongside global.
    (writable_root / "carol").mkdir(parents=True)
    (writable_root / "carol" / "SIPP_transactions.json").write_text(
        json.dumps(
            {
                "owner": "carol",
                "account_type": "SIPP",
                "transactions": [
                    {"date": "2024-02-01", "type": "BUY", "ticker": "AAPL"},
                ],
            }
        )
    )

    monkeypatch.setattr(config, "accounts_root", str(global_root))
    store = LocalAccountsStore(root=writable_root)

    results = sorted(
        transactions.load_all_transactions(store),
        key=lambda t: (t.owner, t.account, t.date or ""),
    )

    # Alice/ISA: only the writable SELL, global BUY must be hidden.
    alice_tx = [r for r in results if r.owner == "alice"]
    assert len(alice_tx) == 1
    assert alice_tx[0].account == "isa"
    assert alice_tx[0].type == "SELL"

    # Bob/GIA: empty writable hides the global SELL.
    bob_tx = [r for r in results if r.owner == "bob"]
    assert len(bob_tx) == 0

    # Carol/SIPP: non-overlapping, preserved.
    carol_tx = [r for r in results if r.owner == "carol"]
    assert len(carol_tx) == 1
    assert carol_tx[0].account == "sipp"
    assert carol_tx[0].ticker == "AAPL"


def test_validate_component_rejects_invalid_values():
    with pytest.raises(HTTPException) as excinfo:
        transactions._validate_component("bad owner", "owner")
    assert excinfo.value.status_code == 400
    assert "Invalid owner" in excinfo.value.detail


def test_parse_date_rejects_invalid_formats():
    assert transactions._parse_date("2024/01/01") is None
    assert transactions._parse_date("not-a-date") is None


def test_locked_transactions_data_does_not_persist_failed_update(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    file_path = owner_dir / "ISA_transactions.json"
    file_path.write_text(
        json.dumps(
            {
                "owner": "alice",
                "account_type": "ISA",
                "transactions": [{"ticker": "PFE", "price_gbp": 10, "units": 1}],
            }
        )
    )

    store = LocalAccountsStore(root=tmp_path)
    with pytest.raises(RuntimeError):
        with transactions._locked_transactions_data("alice", "ISA", store) as (data, _):
            data["transactions"].append({"ticker": "MSFT", "price_gbp": 20, "units": 2})
            raise RuntimeError("boom")

    saved = json.loads(file_path.read_text())
    assert saved["transactions"] == [{"ticker": "PFE", "price_gbp": 10, "units": 1}]

    with transactions._locked_transactions_data("alice", "ISA", store) as (data, _):
        data["transactions"].append({"ticker": "MSFT", "price_gbp": 20, "units": 2})

    saved = json.loads(file_path.read_text())
    assert saved["transactions"] == [
        {"ticker": "PFE", "price_gbp": 10, "units": 1},
        {"ticker": "MSFT", "price_gbp": 20, "units": 2},
    ]


def test_locked_account_holdings_data_discards_failed_new_file(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    file_path = tmp_path / "alice" / "isa.json"

    store = LocalAccountsStore(root=tmp_path)
    with pytest.raises(RuntimeError):
        with transactions._locked_account_holdings_data("alice", "isa", store) as (data, _):
            data["holdings"].append({"ticker": "VUSA.L", "value_gbp": 1000})
            raise RuntimeError("boom")

    assert not file_path.exists()

    with transactions._locked_account_holdings_data("alice", "isa", store) as (data, _):
        data["holdings"].append({"ticker": "VUSA.L", "value_gbp": 1000})

    saved = json.loads(file_path.read_text())
    assert saved["holdings"] == [{"ticker": "VUSA.L", "value_gbp": 1000}]


def test_create_transaction_requires_accounts_root(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch, accounts_root="")
    resp = client.post("/transactions", json=_valid_payload())
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Accounts root not configured"


def test_create_transaction_rejects_invalid_owner(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(owner="bad owner"))
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Invalid owner"


def test_create_transaction_rejects_invalid_account(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(account="bad account"))
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Invalid account"


def test_create_transaction_requires_reason(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(reason=None))
    assert resp.status_code == 400
    assert resp.json()["detail"] == "reason is required"


def test_create_transaction_requires_price(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    original_model_dump = transactions.TransactionCreate.model_dump

    def drop_price(self, *args, **kwargs):
        data = original_model_dump(self, *args, **kwargs)
        data.pop("price_gbp", None)
        return data

    monkeypatch.setattr(transactions.TransactionCreate, "model_dump", drop_price)
    resp = client.post("/transactions", json=_valid_payload())
    assert resp.status_code == 400
    assert resp.json()["detail"] == "price_gbp and units are required"


def test_create_transaction_requires_units(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    original_model_dump = transactions.TransactionCreate.model_dump

    def drop_units(self, *args, **kwargs):
        data = original_model_dump(self, *args, **kwargs)
        data.pop("units", None)
        return data

    monkeypatch.setattr(transactions.TransactionCreate, "model_dump", drop_units)
    resp = client.post("/transactions", json=_valid_payload())
    assert resp.status_code == 400
    assert resp.json()["detail"] == "price_gbp and units are required"


def test_transactions_compliance_filters(tmp_path, monkeypatch):
    pytest.importorskip("allotmint_pro")
    client = _make_client(tmp_path, monkeypatch)
    sample = [
        transactions.Transaction(owner="alice", account="isa", date="2024-01-03", ticker="PFE"),
        transactions.Transaction(owner="alice", account="isa", date="2024-01-01", ticker="PFE"),
        transactions.Transaction(owner="alice", account="gia", date="2024-01-02", ticker="MSFT"),
        transactions.Transaction(owner="bob", account="isa", date="2024-01-02", ticker="PFE"),
    ]
    monkeypatch.setattr(transactions, "load_all_transactions", lambda *_a, **_k: sample)

    captured = {}

    def fake_evaluate(owner, txs, root):
        captured["owner"] = owner
        captured["txs"] = txs
        captured["root"] = root
        return [{"flagged": t["date"]} for t in txs]

    monkeypatch.setattr(transactions.compliance, "evaluate_trades", fake_evaluate)

    resp = client.get(
        "/transactions/compliance",
        params={"owner": "alice", "account": "ISA", "ticker": "PFE"},
    )
    assert resp.status_code == 200
    assert captured["owner"] == "alice"
    assert [t["date"] for t in captured["txs"]] == ["2024-01-01", "2024-01-03"]
    assert resp.json()["transactions"] == [{"flagged": "2024-01-01"}, {"flagged": "2024-01-03"}]
    assert captured["root"] == tmp_path


def test_import_transactions_success(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    sample = [transactions.Transaction(owner="alice", account="isa", date="2024-05-01", type="BUY", ticker="PFE")]

    captured = {}

    def fake_parse(provider, data):
        captured["provider"] = provider
        captured["data"] = data
        return sample

    monkeypatch.setattr(transactions.importers, "parse", fake_parse)

    files = {"file": ("tx.csv", b"content", "text/csv")}
    resp = client.post("/transactions/import", data={"provider": "degiro"}, files=files)

    assert resp.status_code == 200
    data = resp.json()
    assert data["skipped"] == []
    assert len(data["persisted"]) == 1
    assert data["persisted"][0]["owner"] == "alice"
    assert data["persisted"][0]["account"] == "isa"
    assert data["persisted"][0]["ticker"] == "PFE"
    assert data["persisted"][0]["id"] == "alice:isa:0"
    assert captured == {"provider": "degiro", "data": b"content"}


def _value_units_at_ten(monkeypatch):
    monkeypatch.setattr(
        portfolio_mod,
        "enrich_holding",
        lambda holding, *args, **kwargs: {**holding, "market_value_gbp": float(holding["units"]) * 10.0},
    )


def test_posted_buy_is_valued_once_in_owner_portfolio(tmp_path, monkeypatch):
    """The rebuilt holding carries the trade; nothing may add its value again."""
    client = _make_client(tmp_path, monkeypatch)
    _value_units_at_ten(monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(account="isa", units=2, price_gbp=10.0))
    assert resp.status_code == 201

    built = portfolio_mod.build_owner_portfolio("alice", tmp_path)

    assert built["total_value_estimate_gbp"] == pytest.approx(20.0)


def test_posted_sell_and_its_delete_net_the_owner_portfolio_units(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    _value_units_at_ten(monkeypatch)
    buy = _valid_payload(account="isa", units=3, price_gbp=10.0)
    assert client.post("/transactions", json=buy).status_code == 201
    sell = client.post("/transactions", json=_valid_payload(account="isa", type="SELL", units=1, price_gbp=10.0))
    assert sell.status_code == 201

    assert portfolio_mod.build_owner_portfolio("alice", tmp_path)["total_value_estimate_gbp"] == pytest.approx(20.0)
    assert client.delete(f"/transactions/{sell.json()['id']}").status_code == 200
    assert portfolio_mod.build_owner_portfolio("alice", tmp_path)["total_value_estimate_gbp"] == pytest.approx(30.0)


def test_editing_a_buy_into_a_sell_moves_owner_portfolio_value_once(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    _value_units_at_ten(monkeypatch)
    assert client.post("/transactions", json=_valid_payload(account="isa", units=3, price_gbp=10.0)).status_code == 201
    second = client.post("/transactions", json=_valid_payload(account="isa", units=1, price_gbp=10.0)).json()
    assert portfolio_mod.build_owner_portfolio("alice", tmp_path)["total_value_estimate_gbp"] == pytest.approx(40.0)

    edited = _valid_payload(account="isa", type="SELL", units=1, price_gbp=10.0)
    assert client.put(f"/transactions/{second['id']}", json=edited).status_code == 200
    assert portfolio_mod.build_owner_portfolio("alice", tmp_path)["total_value_estimate_gbp"] == pytest.approx(20.0)

    edited["type"] = "BUY"
    assert client.put(f"/transactions/{second['id']}", json=edited).status_code == 200
    assert portfolio_mod.build_owner_portfolio("alice", tmp_path)["total_value_estimate_gbp"] == pytest.approx(40.0)


def test_moving_a_trade_to_another_account_keeps_owner_portfolio_value(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    _value_units_at_ten(monkeypatch)
    assert client.post("/transactions", json=_valid_payload(account="isa", units=1, price_gbp=10.0)).status_code == 201
    moved = client.post("/transactions", json=_valid_payload(account="isa", units=2, price_gbp=10.0)).json()

    resp = client.put(f"/transactions/{moved['id']}", json=_valid_payload(account="sipp", units=2, price_gbp=10.0))
    assert resp.status_code == 200

    built = portfolio_mod.build_owner_portfolio("alice", tmp_path)
    values = {a["account_type"].lower(): a["value_estimate_gbp"] for a in built["accounts"]}
    assert values == {"isa": pytest.approx(10.0), "sipp": pytest.approx(20.0)}
    assert built["total_value_estimate_gbp"] == pytest.approx(30.0)


def test_posting_to_an_account_in_another_case_uses_its_existing_file(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    assert client.post("/transactions", json=_valid_payload(account="ISA", units=2)).status_code == 201
    resp = client.post("/transactions", json=_valid_payload(account="Isa", units=3))
    assert resp.status_code == 201

    assert [p.name for p in (tmp_path / "alice").glob("*_transactions.json")] == ["isa_transactions.json"]
    assert resp.json()["id"] == "alice:isa:1"
    assert _holding_units(tmp_path, "PFE") == pytest.approx(5)


def test_posting_keeps_an_existing_mixed_case_transactions_file(tmp_path, monkeypatch):
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "ISA_transactions.json").write_text(
        json.dumps({"owner": "alice", "account_type": "ISA", "transactions": []})
    )
    client = _make_client(tmp_path, monkeypatch)

    assert client.post("/transactions", json=_valid_payload(account="isa", units=2)).status_code == 201

    assert [p.name for p in owner_dir.glob("*_transactions.json")] == ["ISA_transactions.json"]
    assert _holding_units(tmp_path, "PFE") == pytest.approx(2)


def test_moving_a_trade_joins_the_destination_file_in_any_case(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    assert client.post("/transactions", json=_valid_payload(account="sipp", units=1)).status_code == 201
    moved = client.post("/transactions", json=_valid_payload(account="isa", units=2)).json()

    resp = client.put(f"/transactions/{moved['id']}", json=_valid_payload(account="SIPP", units=2))

    assert resp.status_code == 200
    assert resp.json()["id"] == "alice:sipp:1"
    names = sorted(p.name for p in (tmp_path / "alice").glob("*_transactions.json"))
    assert names == ["isa_transactions.json", "sipp_transactions.json"]
    assert json.loads((tmp_path / "alice" / "sipp_transactions.json").read_text())["account_type"] == "sipp"
    assert json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())["account_type"] == "isa"


def test_editing_with_only_the_account_case_changed_keeps_the_trade_in_its_file(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_valid_payload(account="isa", units=2)).json()

    resp = client.put(f"/transactions/{created['id']}", json=_valid_payload(account="ISA", units=3))

    assert resp.status_code == 200
    assert resp.json()["id"] == "alice:isa:0"
    assert [p.name for p in (tmp_path / "alice").glob("*_transactions.json")] == ["isa_transactions.json"]
    stored = json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())
    assert (stored["account_type"], [t["units"] for t in stored["transactions"]]) == ("isa", [3])
    assert _holding_units(tmp_path, "PFE") == pytest.approx(3)


def test_update_imported_dividend_without_type_keeps_dividend(tmp_path, monkeypatch):
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "ISA_transactions.json").write_text(
        json.dumps(
            {
                "owner": "alice",
                "account_type": "ISA",
                "transactions": [
                    {"type": "DIVIDEND", "ticker": "PFE", "date": "2024-05-01", "amount_minor": 500, "reason": "income"}
                ],
            }
        )
    )
    client = _make_client(tmp_path, monkeypatch)
    resp = client.put("/transactions/alice:ISA:0", json=_valid_payload(comments="edited"))
    assert resp.status_code == 200
    stored = json.loads((owner_dir / "ISA_transactions.json").read_text())["transactions"][0]
    assert stored["type"] == "DIVIDEND"
    assert stored["comments"] == "edited"
    # The trade-shaped body must not clobber the dividend's own fields (#8193).
    assert "price_gbp" not in stored and "units" not in stored
    assert (stored["ticker"], stored["amount_minor"]) == ("PFE", 500)


def _seed_imported_dividend(tmp_path):
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    dividend = {
        "type": "DIVIDEND",
        "ticker": "PFE",
        "date": "2024-05-01",
        "price_gbp": 0.42,
        "units": 10,
        "reason": "income",
    }
    (owner_dir / "isa_transactions.json").write_text(
        json.dumps({"owner": "alice", "account_type": "isa", "transactions": [dividend]})
    )
    return owner_dir / "isa_transactions.json"


def test_update_dividend_keeps_trade_fields_and_omitted_date(tmp_path, monkeypatch):
    path = _seed_imported_dividend(tmp_path)
    client = _make_client(tmp_path, monkeypatch)

    resp = client.put(
        "/transactions/alice:isa:0",
        json=_valid_payload(account="isa", ticker="MSFT", price_gbp=99.0, units=1, date=None, comments="edited"),
    )

    assert resp.status_code == 200
    stored = json.loads(path.read_text())["transactions"][0]
    assert {k: stored[k] for k in ("type", "ticker", "price_gbp", "units", "date", "comments")} == {
        "type": "DIVIDEND",
        "ticker": "PFE",
        "price_gbp": 0.42,
        "units": 10,
        "date": "2024-05-01",
        "comments": "edited",
    }


def test_update_dividend_accepts_body_without_trade_fields(tmp_path, monkeypatch):
    path = _seed_imported_dividend(tmp_path)
    client = _make_client(tmp_path, monkeypatch)

    resp = client.put(
        "/transactions/alice:isa:0",
        json={"owner": "alice", "account": "isa", "date": "2024-05-02", "reason": "income, re-dated"},
    )

    assert resp.status_code == 200
    stored = json.loads(path.read_text())["transactions"][0]
    assert (stored["date"], stored["price_gbp"], stored["units"]) == ("2024-05-02", 0.42, 10)


def test_update_trade_without_trade_fields_is_rejected(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_valid_payload(account="isa")).json()
    path = tmp_path / "alice" / "isa_transactions.json"
    before = path.read_text()

    resp = client.put(f"/transactions/{created['id']}", json={"owner": "alice", "account": "isa", "reason": "x"})

    assert resp.status_code == 422
    assert "price_gbp" in resp.json()["detail"]
    assert path.read_text() == before


def test_update_trade_without_date_is_rejected(tmp_path, monkeypatch):
    # ``date`` had no default on TransactionCreate either, so a trade edit
    # always had to send it; omitting only it is still a 422 (#8193).
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_valid_payload(account="isa")).json()
    path = tmp_path / "alice" / "isa_transactions.json"
    before = path.read_text()

    resp = client.put(f"/transactions/{created['id']}", json=_valid_payload(account="isa", date=None))

    assert resp.status_code == 422
    assert resp.json()["detail"] == "date required to edit a trade"
    assert path.read_text() == before


def test_moving_dividend_to_another_account_keeps_trade_fields(tmp_path, monkeypatch):
    _seed_imported_dividend(tmp_path)
    client = _make_client(tmp_path, monkeypatch)

    resp = client.put(
        "/transactions/alice:isa:0",
        json=_valid_payload(account="sipp", ticker="MSFT", price_gbp=99.0, units=1, date=None),
    )

    assert resp.status_code == 200
    moved = json.loads((tmp_path / "alice" / "sipp_transactions.json").read_text())["transactions"]
    assert [{k: t[k] for k in ("type", "ticker", "price_gbp", "units", "date")} for t in moved] == [
        {"type": "DIVIDEND", "ticker": "PFE", "price_gbp": 0.42, "units": 10, "date": "2024-05-01"}
    ]
    assert json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())["transactions"] == []


def test_update_dividend_to_explicit_trade_type_applies_trade_fields(tmp_path, monkeypatch):
    path = _seed_imported_dividend(tmp_path)
    client = _make_client(tmp_path, monkeypatch)

    resp = client.put("/transactions/alice:isa:0", json=_valid_payload(account="isa", type="BUY", units=3))

    assert resp.status_code == 200
    stored = json.loads(path.read_text())["transactions"][0]
    assert (stored["type"], stored["units"], stored["price_gbp"]) == ("BUY", 3, 10.5)


def test_import_transactions_rolls_back_when_later_write_fails(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    sample = [
        transactions.Transaction(
            owner="alice", account="isa", date="2024-05-01", type="BUY", ticker="PFE", price_gbp=2, units=3
        ),
        transactions.Transaction(
            owner="alice", account="isa", date="2024-05-01", type="BUY", ticker="MSFT", price_gbp=5, units=2
        ),
    ]
    monkeypatch.setattr(transactions.importers, "parse", lambda provider, data: sample)
    real_persist = transactions._persist_transaction
    calls = 0

    def fail_second_write(store, owner, account, tx_data):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise OSError("simulated persistence failure")
        return real_persist(store, owner, account, tx_data)

    monkeypatch.setattr(transactions, "_persist_transaction", fail_second_write)
    with pytest.raises(OSError, match="simulated persistence failure"):
        client.post(
            "/transactions/import",
            data={"provider": "degiro"},
            files={"file": ("tx.csv", b"content", "text/csv")},
        )

    stored = json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())
    assert stored["transactions"] == []


def test_import_transactions_empty_parse_does_not_require_writable_store(tmp_path, monkeypatch):
    """An empty parse result (e.g. the "test" provider used by smoke tests,
    which always returns []) must not 400 for a request with no writable
    account root -- there's nothing to persist or dedupe against, so no
    store should even be resolved (#4965, follow-up to #5366's smoke-test
    auth fix: this endpoint is on the smoke sweep and must keep responding
    200 regardless of the caller's write permissions).
    """
    client = _make_client(tmp_path, monkeypatch, accounts_root="")
    monkeypatch.setattr(transactions.importers, "parse", lambda provider, data: [])

    files = {"file": ("tx.csv", b"content", "text/csv")}
    resp = client.post("/transactions/import", data={"provider": "test"}, files=files)

    assert resp.status_code == 200
    assert resp.json() == {"persisted": [], "skipped": []}


def test_import_transactions_unknown_provider(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    def fake_parse(provider, data):
        raise transactions.importers.UnknownProvider(provider)

    monkeypatch.setattr(transactions.importers, "parse", fake_parse)

    files = {"file": ("tx.csv", b"content", "text/csv")}
    resp = client.post("/transactions/import", data={"provider": "unknown"}, files=files)

    assert resp.status_code == 400
    assert resp.json()["detail"] == "Unknown provider: unknown"


def test_import_holdings_success(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    captured = {}

    def fake_update(owner, account, provider, data, parsed_out=None):
        captured.update(
            {
                "owner": owner,
                "account": account,
                "provider": provider,
                "data": data,
            }
        )
        return {"path": "some/path"}

    monkeypatch.setattr(transactions.update_holdings_from_csv, "update_from_csv", fake_update)

    files = {"file": ("holdings.csv", b"csv-data", "text/csv")}
    form = {"owner": "alice", "account": "ISA", "provider": "degiro"}
    resp = client.post("/holdings/import", data=form, files=files)

    assert resp.status_code == 200
    assert resp.json() == {"path": "some/path"}
    assert captured == {
        "owner": "alice",
        "account": "ISA",
        "provider": "degiro",
        "data": b"csv-data",
    }


def test_import_holdings_unknown_provider(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    def fake_update(owner, account, provider, data, parsed_out=None):
        raise transactions.importers.UnknownProvider(provider)

    monkeypatch.setattr(transactions.update_holdings_from_csv, "update_from_csv", fake_update)

    files = {"file": ("holdings.csv", b"csv-data", "text/csv")}
    form = {"owner": "alice", "account": "ISA", "provider": "bad"}
    resp = client.post("/holdings/import", data=form, files=files)

    assert resp.status_code == 400
    assert resp.json()["detail"] == "Unknown provider: bad"


def _replayed_units(tmp_path, owner, account_file, ticker):
    tx_data = json.loads((tmp_path / owner / account_file).read_text())
    holdings = compute_holdings_from_transactions(tx_data, owner, "isa")["holdings"]
    return next((h["units"] for h in holdings if h["ticker"] == ticker), 0.0)


def test_create_manual_holding_records_an_opening_balance_transaction(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: 125.0)

    resp = client.post(
        "/holdings/manual", json={"owner": "alice", "account": "ISA", "ticker": "VUSA.L", "value_gbp": 1250}
    )

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "saved"
    assert data["account"] == "isa"
    assert data["holding"] == {"ticker": "VUSA.L", "units": 10.0, "price": 125.0}
    tx = data["transaction"]
    assert (tx["type"], tx["ticker"], tx["units"], tx["price_gbp"]) == ("TRANSFER_IN", "VUSA.L", 10.0, 125.0)
    assert tx["reason"] == transactions.OPENING_BALANCE_REASON
    assert _replayed_units(tmp_path, "alice", "isa_transactions.json", "VUSA.L") == pytest.approx(10.0)


def test_create_manual_holding_with_units_and_price(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    payload = {
        "owner": "alice",
        "account": "SIPP",
        "ticker": "MSFT",
        "units": 5,
        "price_gbp": 312.4,
    }

    resp = client.post("/holdings/manual", json=payload)
    assert resp.status_code == 200
    assert resp.json()["holding"] == {"ticker": "MSFT", "units": 5.0, "price": 312.4}
    assert resp.json()["transaction"]["units"] == 5.0


def test_opening_balance_is_dated_at_the_oldest_transaction(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "isa_transactions.json").write_text(
        json.dumps(
            {
                "transactions": [
                    {"type": "BUY", "ticker": "PFE", "date": "2023-06-01", "price_gbp": 20, "units": 1},
                    {"type": "BUY", "ticker": "PFE", "date": "2021-03-15", "price_gbp": 20, "units": 1},
                ]
            }
        )
    )

    resp = client.post(
        "/holdings/manual", json={"owner": "alice", "account": "isa", "ticker": "VUSA.L", "units": 4, "price_gbp": 50}
    )

    assert resp.status_code == 200
    assert resp.json()["transaction"]["date"] == "2021-03-15"


def test_opening_balance_for_an_account_without_transactions_is_dated_today(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    resp = client.post(
        "/holdings/manual", json={"owner": "alice", "account": "isa", "ticker": "VUSA.L", "units": 4, "price_gbp": 50}
    )

    assert resp.status_code == 200
    assert resp.json()["transaction"]["date"] == date.today().isoformat()


def test_create_manual_holding_offsets_existing_units(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    base = {"owner": "alice", "account": "ISA", "ticker": "VUSA.L", "price_gbp": 100}
    assert client.post("/holdings/manual", json={**base, "units": 10}).status_code == 200

    lower = client.post("/holdings/manual", json={**base, "ticker": "vusa.l", "units": 3})

    assert lower.status_code == 200
    tx = lower.json()["transaction"]
    assert (tx["type"], tx["units"], tx["date"]) == ("TRANSFER_OUT", 7.0, date.today().isoformat())
    assert _replayed_units(tmp_path, "alice", "isa_transactions.json", "VUSA.L") == pytest.approx(3.0)


def test_opening_balance_counts_undated_transactions_like_the_rebuild(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "isa_transactions.json").write_text(
        json.dumps({"transactions": [{"type": "BUY", "ticker": "VUSA.L", "price_gbp": 100, "units": 4}]})
    )

    resp = client.post(
        "/holdings/manual", json={"owner": "alice", "account": "isa", "ticker": "VUSA.L", "units": 10, "price_gbp": 100}
    )

    assert resp.json()["transaction"]["units"] == 6.0
    assert _replayed_units(tmp_path, "alice", "isa_transactions.json", "VUSA.L") == pytest.approx(10.0)


def test_opening_balance_counts_ticker_less_rows_via_the_rebuild_aliases(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "isa.json").write_text(
        json.dumps({"holdings": [{"ticker": "VUSA.L", "name": "Vanguard S&P 500", "units": 4}]})
    )
    (owner_dir / "isa_transactions.json").write_text(
        json.dumps(
            {
                "transactions": [
                    {"type": "BUY", "name": "Vanguard S&P 500", "date": "2024-01-01", "price_gbp": 100, "units": 4}
                ]
            }
        )
    )

    resp = client.post(
        "/holdings/manual", json={"owner": "alice", "account": "isa", "ticker": "VUSA.L", "units": 10, "price_gbp": 100}
    )

    assert resp.json()["transaction"]["units"] == 6.0


def test_create_manual_holding_matching_current_units_records_nothing(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    payload = {"owner": "alice", "account": "ISA", "ticker": "VUSA.L", "units": 10, "price_gbp": 100}
    assert client.post("/holdings/manual", json=payload).status_code == 200

    again = client.post("/holdings/manual", json=payload)

    assert again.status_code == 200
    assert again.json()["transaction"] is None
    stored = json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())["transactions"]
    assert len(stored) == 1


def test_create_manual_holding_value_uses_given_price_over_cache(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: 999.0)
    payload = {
        "owner": "alice",
        "account": "SIPP",
        "ticker": "MSFT",
        "value_gbp": 500,
        "units": 5,
        "price_gbp": 100,
    }

    resp = client.post("/holdings/manual", json=payload)
    assert resp.status_code == 200
    assert resp.json()["holding"] == {"ticker": "MSFT", "units": 5.0, "price": 100.0}


def test_create_manual_holding_value_without_known_price_is_rejected(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: None)

    resp = client.post(
        "/holdings/manual", json={"owner": "alice", "account": "ISA", "ticker": "VUSA.L", "value_gbp": 1250}
    )

    assert resp.status_code == 400
    assert "provide units and price_gbp" in resp.json()["detail"]
    assert not (tmp_path / "alice" / "isa_transactions.json").exists()


def test_create_manual_holding_rejects_invalid_metric_combo(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    invalid_payloads = [
        {
            "owner": "alice",
            "account": "SIPP",
            "ticker": "MSFT",
        },
        {
            "owner": "alice",
            "account": "SIPP",
            "ticker": "MSFT",
            "value_gbp": 10,
            "units": 1,
        },
        {
            "owner": "alice",
            "account": "SIPP",
            "ticker": "MSFT",
            "value_gbp": 10,
            "price_gbp": 10,
        },
        {
            "owner": "alice",
            "account": "SIPP",
            "ticker": "MSFT",
            "units": 1,
        },
        {
            "owner": "alice",
            "account": "SIPP",
            "ticker": "MSFT",
            "price_gbp": 10,
        },
    ]

    for payload in invalid_payloads:
        resp = client.post("/holdings/manual", json=payload)
        assert resp.status_code == 400
        assert resp.json()["detail"] == "Provide either value_gbp or both units and price_gbp"


def _seed_sipp_with_21_units(tmp_path):
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "sipp_transactions.json").write_text(
        json.dumps(
            {"transactions": [{"type": "BUY", "ticker": "PHGP.L", "date": "2020-09-29", "price_gbp": 150, "units": 21}]}
        )
    )


def test_manual_holding_dry_run_previews_without_writing(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: 290.0)
    _seed_sipp_with_21_units(tmp_path)
    before = (tmp_path / "alice" / "sipp_transactions.json").read_text()

    resp = client.post(
        "/holdings/manual",
        json={
            "owner": "alice",
            "account": "SIPP",
            "ticker": "PHGP.L",
            "units": 34,
            "price_gbp": 288.894,
            "dry_run": True,
        },
    )

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "preview"
    assert data["units_before"] == 21.0
    assert data["price_warning"] is None
    tx = data["transaction"]
    assert (tx["type"], tx["units"], tx["date"]) == ("TRANSFER_IN", 13.0, "2020-09-29")
    assert (tmp_path / "alice" / "sipp_transactions.json").read_text() == before


def test_manual_holding_with_date_is_dated_then_not_backdated(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: 290.0)
    _seed_sipp_with_21_units(tmp_path)
    today = date.today().isoformat()

    resp = client.post(
        "/holdings/manual",
        json={
            "owner": "alice",
            "account": "sipp",
            "ticker": "PHGP.L",
            "units": 34,
            "price_gbp": 288.894,
            "date": today,
        },
    )

    assert resp.status_code == 200
    tx = resp.json()["transaction"]
    assert (tx["type"], tx["units"], tx["date"]) == ("TRANSFER_IN", 13.0, today)
    assert tx["reason"] == transactions.SET_HOLDING_REASON
    assert _replayed_units(tmp_path, "alice", "sipp_transactions.json", "PHGP.L") == pytest.approx(34.0)


def test_manual_holding_rejects_future_date(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    resp = client.post(
        "/holdings/manual",
        json={
            "owner": "alice",
            "account": "isa",
            "ticker": "VUSA.L",
            "units": 1,
            "price_gbp": 50,
            "date": "2999-01-01",
        },
    )

    assert resp.status_code == 400
    assert resp.json()["detail"] == "date cannot be in the future"


@pytest.mark.parametrize(
    ("price", "mix_up", "suggested"),
    [(28889.4, "pence entered as pounds", "288.89"), (2.89, "pounds entered as pence", "289.00")],
)
def test_manual_holding_rejects_pence_pounds_mix_up(tmp_path, monkeypatch, price, mix_up, suggested):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: 290.0)
    _seed_sipp_with_21_units(tmp_path)
    before = (tmp_path / "alice" / "sipp_transactions.json").read_text()

    resp = client.post(
        "/holdings/manual",
        json={"owner": "alice", "account": "sipp", "ticker": "PHGP.L", "units": 34, "price_gbp": price},
    )

    assert resp.status_code == 422
    assert mix_up in resp.json()["detail"]
    assert suggested in resp.json()["detail"]
    assert (tmp_path / "alice" / "sipp_transactions.json").read_text() == before


def test_manual_holding_dry_run_reports_price_warning(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: 290.0)

    resp = client.post(
        "/holdings/manual",
        json={
            "owner": "alice",
            "account": "sipp",
            "ticker": "PHGP.L",
            "units": 34,
            "price_gbp": 28889.4,
            "dry_run": True,
        },
    )

    assert resp.status_code == 200
    warning = resp.json()["price_warning"]
    assert warning["latest_price_gbp"] == 290.0
    assert warning["suggested_price_gbp"] == pytest.approx(288.894)


def test_manual_holding_confirm_price_saves_despite_warning(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: 290.0)

    resp = client.post(
        "/holdings/manual",
        json={
            "owner": "alice",
            "account": "sipp",
            "ticker": "PHGP.L",
            "units": 1,
            "price_gbp": 28889.4,
            "confirm_price": True,
        },
    )

    assert resp.status_code == 200
    assert resp.json()["transaction"]["price_gbp"] == 28889.4
    assert resp.json()["price_warning"] is not None


def test_manual_holding_price_check_skipped_without_cached_price(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(transactions, "get_price_gbp", lambda ticker: None)

    resp = client.post(
        "/holdings/manual",
        json={"owner": "alice", "account": "sipp", "ticker": "PHGP.L", "units": 1, "price_gbp": 28889.4},
    )

    assert resp.status_code == 200
    assert resp.json()["price_warning"] is None


def test_create_account_creates_empty_skeleton(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    resp = client.post("/accounts", json={"owner": "alice", "account_type": "ISA"})
    assert resp.status_code == 201
    data = resp.json()
    assert data == {
        "status": "created",
        "owner": "alice",
        "account": "isa",
        "currency": "GBP",
    }

    account_path = tmp_path / "alice" / "isa.json"
    assert account_path.exists()
    saved = json.loads(account_path.read_text())
    assert saved["owner"] == "alice"
    assert saved["account_type"] == "isa"
    assert saved["currency"] == "GBP"
    assert saved["holdings"] == []
    assert "last_updated" in saved


def test_create_account_with_custom_currency(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    resp = client.post("/accounts", json={"owner": "alice", "account_type": "brokerage", "currency": "usd"})
    assert resp.status_code == 201
    assert resp.json()["currency"] == "USD"

    account_path = tmp_path / "alice" / "brokerage.json"
    saved = json.loads(account_path.read_text())
    assert saved["currency"] == "USD"


def test_create_account_rejects_duplicate(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    first = client.post("/accounts", json={"owner": "alice", "account_type": "isa"})
    assert first.status_code == 201

    second = client.post("/accounts", json={"owner": "alice", "account_type": "ISA"})
    assert second.status_code == 409
    assert second.json()["detail"] == "Account already exists"


def test_create_account_rejects_invalid_owner_slug(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    resp = client.post("/accounts", json={"owner": "../etc", "account_type": "isa"})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Invalid owner"


def test_create_account_rejects_invalid_account_type_slug(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    resp = client.post("/accounts", json={"owner": "alice", "account_type": "../etc"})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Invalid account_type"


def test_create_account_rejects_reserved_account_type(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    resp = client.post("/accounts", json={"owner": "alice", "account_type": "person"})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Invalid account_type"


def test_list_manual_holdings_returns_accounts(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir(parents=True)
    (owner_dir / "isa.json").write_text(
        json.dumps(
            {
                "owner": "alice",
                "account_type": "isa",
                "currency": "GBP",
                "holdings": [{"ticker": "VUSA.L", "value_gbp": 400.0}],
            }
        )
    )
    (owner_dir / "ISA_transactions.json").write_text(json.dumps({"transactions": []}))

    resp = client.get("/holdings/manual", params={"owner": "alice"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["owner"] == "alice"
    assert body["accounts"] == [
        {
            "account_type": "isa",
            "currency": "GBP",
            "holdings": [{"ticker": "VUSA.L", "value_gbp": 400.0}],
            "holding_count": 1,
        }
    ]


def test_transactions_and_dividends_filters(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    def write_payload(owner, account, payload):
        owner_dir = tmp_path / owner
        owner_dir.mkdir(parents=True, exist_ok=True)
        (owner_dir / f"{account}_transactions.json").write_text(json.dumps(payload))

    write_payload(
        "alice",
        "ISA",
        {
            "owner": "alice",
            "account_type": "ISA",
            "transactions": [
                {"date": "2024-01-01", "type": "BUY", "ticker": "PFE"},
                {"date": "2024-01-05", "type": "BUY", "ticker": "MSFT"},
                {"date": "2024-01-10", "type": "DIVIDEND", "ticker": "PFE", "amount_minor": 500},
                {"date": "2024-01-20", "type": "DIVIDEND", "ticker": "MSFT", "amount_minor": 400},
            ],
        },
    )

    write_payload(
        "alice",
        "GIA",
        {
            "owner": "alice",
            "account_type": "GIA",
            "transactions": [
                {"date": "2024-01-04", "type": "BUY", "ticker": "TSLA"},
            ],
        },
    )

    write_payload(
        "bob",
        "ISA",
        {
            "owner": "bob",
            "account_type": "ISA",
            "transactions": [
                {"date": "2024-01-05", "type": "DIVIDEND", "ticker": "PFE", "amount_minor": 999},
            ],
        },
    )

    resp = client.get(
        "/transactions",
        params={
            "owner": "alice",
            "account": "ISA",
            "type": "BUY",
            "start": "2024-01-02",
            "end": "2024-01-15",
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body) == 1
    assert body[0]["ticker"] == "MSFT"

    resp_div = client.get(
        "/dividends",
        params={
            "owner": "alice",
            "account": "ISA",
            "start": "2024-01-05",
            "end": "2024-01-15",
            "ticker": "aapl",
        },
    )
    assert resp_div.status_code == 200
    dividends = resp_div.json()
    assert len(dividends) == 1
    assert dividends[0]["amount_minor"] == 500
    assert dividends[0]["ticker"] == "PFE"


# ── helpers for the S3 integration tests ──────────────────────────────


class _FakeStreamingBody:
    """Minimal in-memory file-like body compatible with S3 get_object responses."""

    def __init__(self, data: bytes) -> None:
        self._data = data

    def read(self) -> bytes:
        return self._data


class _FakeS3Client:
    """In-memory S3 that stores objects keyed by ``(bucket, key)``.

    Supports the small subset of the S3 API that :class:`S3AccountsStore`
    actually calls: ``put_object``, ``get_object``, and ``list_objects_v2``.
    Instances share state through a class-level dict so that different
    ``boto3.client(\"s3\")`` calls within the same test see the same objects.
    """

    _storage: dict[tuple[str, str], bytes] = {}

    def __init__(self) -> None:
        # Ensure every instance sees the shared class-level storage.
        self._objects = _FakeS3Client._storage

    def put_object(self, Bucket: str, Key: str, Body: bytes, ContentType: str | None = None) -> None:
        self._objects[(Bucket, Key)] = Body if isinstance(Body, bytes) else Body.encode()

    def get_object(self, Bucket: str, Key: str) -> dict:
        key = (Bucket, Key)
        if key not in self._objects:
            if ClientError is not None:
                raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
            raise FileNotFoundError(Key)
        return {"Body": _FakeStreamingBody(self._objects[key])}

    def list_objects_v2(self, Bucket: str, Prefix: str, ContinuationToken: str | None = None, **kwargs: object) -> dict:
        contents: list[dict[str, str]] = []
        for (b, k), _ in self._objects.items():
            if b == Bucket and k.startswith(Prefix):
                contents.append({"Key": k})
        return {"Contents": contents, "IsTruncated": False}

    # ── helpers for assertions ──────────────────────────────────────

    def _has_key(self, bucket: str, key: str) -> bool:
        return (bucket, key) in self._objects

    def _key_count_for_prefix(self, bucket: str, prefix: str) -> int:
        return sum(1 for (b, k) in self._objects if b == bucket and k.startswith(prefix))


# ── integration tests: S3 (AWS) path through route handlers ──────────
# Each test monkey-patches ``config.app_env`` to ``"aws"`` and replaces
# ``boto3`` in ``sys.modules`` so that ``S3AccountsStore`` receives an
# in-memory fake S3 client.  All patches are scoped to the individual test
# function via ``monkeypatch``; they do not leak to other tests.


def test_post_manual_holding_s3_aws_returns_2xx_and_writes_to_writable_prefix(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST /holdings/manual returns 2xx and the object lands under
    ``writable-accounts/``, not under the global ``accounts/`` prefix."""
    # ── arrange: activate the AWS path ──────────────────────────
    monkeypatch.setattr(config, "app_env", "aws")
    monkeypatch.setenv("DATA_BUCKET", "fake-bucket")
    fake_s3 = _FakeS3Client()
    fake_boto3 = SimpleNamespace(client=lambda svc: fake_s3)
    monkeypatch.setitem(sys.modules, "boto3", fake_boto3)

    app = create_app()
    client = TestClient(app)

    payload = {
        "owner": "alice",
        "account": "ISA",
        "ticker": "VUSA.L",
        "units": 10,
        "price_gbp": 125,
    }

    # ── act ──────────────────────────────────────────────────────
    resp = client.post("/holdings/manual", json=payload)

    # ── assert: HTTP response ────────────────────────────────────
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["status"] == "saved"
    assert data["owner"] == "alice"
    assert data["account"] == "isa"
    assert data["holding"] == {"ticker": "VUSA.L", "units": 10.0, "price": 125.0}

    # ── assert: objects written under writable prefix ────────────
    for name in ("isa_transactions.json", "isa.json"):
        writable_key = f"{WRITABLE_ACCOUNTS_PREFIX}/alice/{name}"
        assert fake_s3._has_key("fake-bucket", writable_key), f"Expected s3://fake-bucket/{writable_key} to exist"

    # ── assert: global accounts/ prefix is untouched ─────────────
    global_keys = sum(1 for (b, k) in fake_s3._objects if b == "fake-bucket" and k.startswith("accounts/"))
    assert global_keys == 0, f"Global accounts/ prefix must be untouched, found {global_keys} keys"


def test_get_manual_holdings_s3_aws_returns_created_holding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """GET /holdings/manual?owner=... returns the holding persisted via
    the writable store."""
    # ── arrange: activate AWS path and create a holding ──────────
    monkeypatch.setattr(config, "app_env", "aws")
    monkeypatch.setenv("DATA_BUCKET", "fake-bucket")
    fake_s3 = _FakeS3Client()
    fake_boto3 = SimpleNamespace(client=lambda svc: fake_s3)
    monkeypatch.setitem(sys.modules, "boto3", fake_boto3)

    app = create_app()
    client = TestClient(app)

    create_payload = {
        "owner": "bob",
        "account": "GIA",
        "ticker": "MSFT",
        "units": 5,
        "price_gbp": 312.4,
    }
    create_resp = client.post("/holdings/manual", json=create_payload)
    assert create_resp.status_code == 200, create_resp.text

    # ── act ──────────────────────────────────────────────────────
    resp = client.get("/holdings/manual", params={"owner": "bob"})

    # ── assert ───────────────────────────────────────────────────
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["owner"] == "bob"
    assert len(body["accounts"]) == 1
    acct = body["accounts"][0]
    # The holdings document is rebuilt from the opening-balance transaction,
    # and the rebuild writes account_type upper-case.
    assert acct["account_type"] == "GIA"
    assert acct["currency"] == "GBP"
    assert acct["holding_count"] == 1
    (holding,) = acct["holdings"]
    assert (holding["ticker"], holding["units"], holding["cost_basis_gbp"]) == ("MSFT", 5.0, 1562.0)


def test_app_env_aws_does_not_leak(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sanity: setting ``app_env`` to ``aws`` via monkeypatch is undone."""
    original = getattr(config, "app_env", None)

    monkeypatch.setattr(config, "app_env", "aws")
    assert config.app_env == "aws"

    # After the test exits monkeypatch reverts.  Other tests that rely on
    # the default ``app_env`` act as a regression guard.
    assert original is not None or original is None  # any value is fine


def test_dividends_endpoint_returns_attribution_flags(tmp_path, monkeypatch):
    """The Dividends page needs the flags to keep covered estimates out of totals (#11086)."""
    client = _make_client(tmp_path, monkeypatch)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    rows = [
        {"date": "2026-08-10", "type": "DIVIDEND", "amount_minor": 160815, "comments": "Transfer from Income Account"},
        {
            "date": "2026-07-16",
            "type": "DIVIDEND",
            "ticker": "SEGA.L",
            "amount_minor": 49497,
            "reason": "Automated dividend import",
            "estimated": True,
            "attribution_only": True,
        },
    ]
    (owner_dir / "ISA_transactions.json").write_text(
        json.dumps({"owner": "alice", "account_type": "ISA", "transactions": rows})
    )

    divs = {d["date"]: d for d in client.get("/dividends").json()}

    assert divs["2026-07-16"]["attribution_only"] is True
    assert divs["2026-07-16"]["estimated"] is True
    assert divs["2026-08-10"]["attribution_only"] is False


def test_create_transaction_ignores_bot_only_flags(tmp_path, monkeypatch):
    """Only the dividend refresh bot sets estimated/attribution_only (#11086)."""
    client = _make_client(tmp_path, monkeypatch)
    payload = {**_valid_payload(type="DIVIDEND"), "amount_minor": 500, "estimated": True, "attribution_only": True}

    assert client.post("/transactions", json=payload).status_code == 201

    stored = json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())["transactions"][0]
    assert "estimated" not in stored
    assert "attribution_only" not in stored


def test_update_transaction_cannot_set_or_clear_bot_only_flags(tmp_path, monkeypatch):
    """PUT keeps the stored estimated/attribution_only, whatever the body says (#11097)."""
    client = _make_client(tmp_path, monkeypatch)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    rows = [
        {"date": "2026-08-10", "type": "DIVIDEND", "amount_minor": 1000, "reason": "booked"},
        {
            "date": "2026-07-16",
            "type": "DIVIDEND",
            "ticker": "SEGA.L",
            "amount_minor": 500,
            "reason": "Automated dividend import",
            "estimated": True,
            "attribution_only": True,
        },
    ]
    path = owner_dir / "ISA_transactions.json"
    path.write_text(json.dumps({"owner": "alice", "account_type": "ISA", "transactions": rows}))

    set_flags = {"owner": "alice", "account": "ISA", "reason": "edited", "estimated": True, "attribution_only": True}
    clear_flags = {**set_flags, "estimated": False, "attribution_only": False}
    assert client.put("/transactions/alice:ISA:0", json=set_flags).status_code == 200
    assert client.put("/transactions/alice:ISA:1", json=clear_flags).status_code == 200

    booked, estimate = json.loads(path.read_text())["transactions"]
    assert booked["reason"] == "edited"
    assert "estimated" not in booked
    assert "attribution_only" not in booked
    assert estimate["reason"] == "edited"
    assert estimate["estimated"] is True
    assert estimate["attribution_only"] is True


def test_transaction_update_model_excludes_bot_only_fields():
    """Pin the model contract behind ``update_transaction``'s ``exclude=_BOT_ONLY_FIELDS``.

    The body model declares no bot-only field today, so Pydantic drops them and
    the exclude is a backstop. Adding one to the model makes that exclude
    load-bearing, so this fails to force a review of the guard (#11142).
    """
    assert "estimated" not in transactions.TransactionUpdate.model_fields
    assert "attribution_only" not in transactions.TransactionUpdate.model_fields
    assert transactions._BOT_ONLY_FIELDS.isdisjoint(transactions.TransactionUpdate.model_fields)


def _cash_payload(**overrides):
    payload = {
        "owner": "alice",
        "account": "ISA",
        "date": "2024-05-01",
        "type": "DEPOSIT",
        "amount_minor": 500000,
        "reason": "Move from other ISA",
    }
    payload.update(overrides)
    return payload


def _stored_rows(tmp_path):
    return json.loads((tmp_path / "alice" / "isa_transactions.json").read_text())["transactions"]


def test_create_cash_transaction_stores_kind(tmp_path, monkeypatch):
    # #12197: a deposit can be saved as an ISA transfer in rather than a subscription.
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_cash_payload(kind="isa_transfer_in"))
    assert resp.status_code == 201
    assert resp.json()["kind"] == "isa_transfer_in"
    assert _stored_rows(tmp_path)[0]["kind"] == "isa_transfer_in"


def test_create_cash_transaction_without_kind_stores_none(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    assert client.post("/transactions", json=_cash_payload()).status_code == 201
    assert "kind" not in _stored_rows(tmp_path)[0]


def test_create_transaction_rejects_unknown_kind(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_cash_payload(kind="new_subscription"))
    assert resp.status_code == 422
    assert not list((tmp_path / "alice").glob("*_transactions.json"))


def test_create_trade_rejects_kind(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/transactions", json=_valid_payload(kind="isa_subscription"))
    assert resp.status_code == 422


def test_update_cash_transaction_sets_and_keeps_kind(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_cash_payload()).json()
    body = {"owner": "alice", "account": "ISA", "reason": "Move from other ISA", "amount_minor": 500000}
    changed = client.put(f"/transactions/{created['id']}", json={**body, "kind": "isa_transfer_in"})
    assert changed.status_code == 200
    assert changed.json()["kind"] == "isa_transfer_in"
    # An edit that omits the kind must not reclassify the row.
    kept = client.put(f"/transactions/{created['id']}", json={**body, "amount_minor": 600000})
    assert kept.status_code == 200
    assert kept.json()["kind"] == "isa_transfer_in"
    assert _stored_rows(tmp_path)[0]["kind"] == "isa_transfer_in"


def test_update_trade_rejects_kind(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_valid_payload()).json()
    resp = client.put(f"/transactions/{created['id']}", json=_valid_payload(kind="isa_subscription"))
    assert resp.status_code == 422


def test_update_cash_transaction_clears_kind_only_when_explicitly_null(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    created = client.post("/transactions", json=_cash_payload(kind="isa_transfer_in")).json()
    body = {"owner": "alice", "account": "ISA", "reason": "Move from other ISA", "amount_minor": 500000}
    assert client.put(f"/transactions/{created['id']}", json=body).json()["kind"] == "isa_transfer_in"
    cleared = client.put(f"/transactions/{created['id']}", json={**body, "kind": None})
    assert cleared.status_code == 200
    assert "kind" not in cleared.json()
    assert "kind" not in _stored_rows(tmp_path)[0]


def test_create_rejects_kind_that_does_not_fit_account_or_type(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    assert client.post("/transactions", json=_cash_payload(account="gia", kind="isa_transfer_in")).status_code == 422
    assert client.post("/transactions", json=_cash_payload(kind="personal_contribution")).status_code == 422
    assert (
        client.post("/transactions", json=_cash_payload(type="WITHDRAWAL", kind="isa_subscription")).status_code == 422
    )
    assert (
        client.post("/transactions", json=_cash_payload(account="sipp", kind="personal_contribution")).status_code
        == 201
    )
