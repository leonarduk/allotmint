"""Accounts held in GBP, USD or EUR, and keeping non-sterling amounts out of pounds (#11662)."""

import json
from datetime import date, timedelta

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common import account_currency as ac
from backend.common import group_portfolio, holding_utils, portfolio, portfolio_utils
from backend.common.accounts_store import LocalAccountsStore
from backend.common.holdings_rebuild import rebuild_holdings_document
from backend.config import config
from backend.interest.generate import SKIP_NON_STERLING, SKIPPED, generate_interest
from backend.utils import update_holdings_from_csv

OWNER = "alice"
USD_GBP = 0.8


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _account(owner_dir, name, **fields):
    _write(owner_dir / f"{name}.json", {"owner": OWNER, "account_type": name, "holdings": [], **fields})


def _ledger(owner_dir, name, *rows):
    _write(owner_dir / f"{name}_transactions.json", {"owner": OWNER, "account_type": name, "transactions": list(rows)})


def _deposit(amount_minor=10_000):
    return {"type": "DEPOSIT", "date": date.today().isoformat(), "amount_minor": amount_minor}


def _usd_account(owner_dir, balance=1000.0, name="savings"):
    holdings = [{"ticker": "CASH.USD", "units": balance}] if balance else []
    _account(owner_dir, name, currency="USD", holdings=holdings)


@pytest.fixture
def owner_dir(tmp_path):
    root = tmp_path / OWNER
    _write(root / "person.json", {"owner": OWNER, "holdings": [], "viewers": []})
    return root


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    return TestClient(create_app())


def _create(client, account_type, **body):
    return client.post("/accounts", json={"owner": OWNER, "account_type": account_type, **body})


def _patch(client, account, **body):
    return client.patch(f"/accounts/{OWNER}/{account}", json=body)


def _post_deposit(client, account, **extra):
    body = {"owner": OWNER, "account": account, "reason": "test", **_deposit(), **extra}
    return client.post("/transactions", json=body)


# ─────────────────────────── the setting ───────────────────────────


@pytest.mark.parametrize("sent, stored", [(None, "GBP"), ("", "GBP"), ("usd", "USD"), ("EUR", "EUR")])
def test_an_account_is_created_in_the_chosen_currency(client, owner_dir, sent, stored):
    resp = _create(client, "savings", **({} if sent is None else {"currency": sent}))

    assert resp.status_code == 201
    assert resp.json()["currency"] == stored
    assert _read(owner_dir / "savings.json")["currency"] == stored


@pytest.mark.parametrize("currency", ["CHF", "GBX", "pounds"])
def test_a_currency_not_offered_is_refused_on_create(client, owner_dir, currency):
    resp = _create(client, "savings", currency=currency)

    assert resp.status_code == 400
    assert not (owner_dir / "savings.json").exists()


@pytest.mark.parametrize("body", [{}, {"isa_kind": "cash"}])
def test_an_isa_must_be_sterling(client, owner_dir, body):
    resp = _create(client, "isa", currency="USD", **body)

    assert resp.status_code == 400
    assert resp.json()["detail"] == ac.ISA_STERLING_DETAIL
    assert not (owner_dir / "isa.json").exists()


def test_a_sipp_may_be_held_in_dollars(client, owner_dir):
    assert _create(client, "sipp", currency="USD").status_code == 201


def test_an_empty_account_changes_currency(client, owner_dir):
    _account(owner_dir, "savings")

    resp = _patch(client, "savings", currency="eur")

    assert resp.status_code == 200
    assert resp.json()["currency"] == "EUR"
    assert _read(owner_dir / "savings.json")["currency"] == "EUR"


def test_an_existing_isa_cannot_leave_sterling(client, owner_dir):
    _account(owner_dir, "isa")

    assert _patch(client, "isa", currency="EUR").status_code == 400
    assert "currency" not in _read(owner_dir / "isa.json")


@pytest.mark.parametrize("with_ledger", [True, False])
def test_a_currency_change_is_refused_once_there_is_history(client, owner_dir, with_ledger):
    _account(owner_dir, "savings", holdings=[] if with_ledger else [{"ticker": "CASH.GBP", "units": 5}])
    if with_ledger:
        _ledger(owner_dir, "savings", _deposit())
    before = (owner_dir / "savings.json").read_bytes()

    resp = _patch(client, "savings", currency="USD", display_name="Dollars")

    assert resp.status_code == 409
    assert (owner_dir / "savings.json").read_bytes() == before


def test_an_account_with_no_currency_is_sterling_and_is_left_as_it_is(client, owner_dir):
    _account(owner_dir, "savings", holdings=[{"ticker": "CASH.GBP", "units": 5}])
    _ledger(owner_dir, "savings", _deposit(500))
    before = _read(owner_dir / "savings.json")

    assert _patch(client, "savings", currency="GBP").status_code == 200
    assert _read(owner_dir / "savings.json") == before
    assert _post_deposit(client, "savings").status_code == 201
    rebuilt = _read(owner_dir / "savings.json")
    assert rebuilt["currency"] == "GBP"
    assert [(h["ticker"], h["units"]) for h in rebuilt["holdings"]] == [("CASH.GBP", 105.0)]


# ─────────────────────────── cash balance ───────────────────────────


def test_a_dollar_balance_is_set_and_cleared_on_the_account(client, owner_dir):
    _usd_account(owner_dir, balance=0)

    assert _patch(client, "savings", cash_balance=1234.567).status_code == 200
    assert _read(owner_dir / "savings.json")["holdings"] == [{"ticker": "CASH.USD", "units": 1234.57}]

    assert _patch(client, "savings", cash_balance=0).status_code == 200
    assert _read(owner_dir / "savings.json")["holdings"] == []
    assert _patch(client, "savings", currency="GBP").status_code == 200


def test_a_new_currency_and_balance_can_be_saved_together(client, owner_dir):
    _account(owner_dir, "savings")

    assert _patch(client, "savings", currency="EUR", cash_balance=50).status_code == 200
    assert _read(owner_dir / "savings.json")["holdings"] == [{"ticker": "CASH.EUR", "units": 50.0}]


def test_a_sterling_balance_cannot_be_set_directly(client, owner_dir):
    _account(owner_dir, "savings")

    assert _patch(client, "savings", cash_balance=100).status_code == 400
    assert _read(owner_dir / "savings.json")["holdings"] == []


def test_a_balance_is_not_set_over_a_ledger(client, owner_dir):
    _usd_account(owner_dir)
    _ledger(owner_dir, "savings", _deposit())

    assert _patch(client, "savings", cash_balance=100).status_code == 409


@pytest.mark.parametrize("balance", [-1, 1e13])
def test_an_impossible_balance_is_rejected(client, owner_dir, balance):
    _usd_account(owner_dir)

    assert _patch(client, "savings", cash_balance=balance).status_code == 422


# ─────────────────────────── the pounds-only fence ───────────────────────────


def _unchanged(owner_dir, before):
    assert {p.name: p.read_bytes() for p in owner_dir.glob("*.json")} == before


def _snapshot(owner_dir):
    return {p.name: p.read_bytes() for p in owner_dir.glob("*.json")}


def test_a_transaction_cannot_be_added(client, owner_dir):
    _usd_account(owner_dir)
    before = _snapshot(owner_dir)

    resp = _post_deposit(client, "savings", currency="USD")

    assert resp.status_code == 400
    assert resp.json()["detail"] == ac.NON_STERLING_LEDGER_DETAIL
    _unchanged(owner_dir, before)


def test_a_transaction_cannot_be_moved_onto_it(client, owner_dir):
    _usd_account(owner_dir)
    _account(owner_dir, "brokerage")
    _ledger(owner_dir, "brokerage", _deposit())
    before = _snapshot(owner_dir)

    body = {"owner": OWNER, "account": "savings", "reason": "move", "amount_minor": 10_000}
    resp = client.put(f"/transactions/{OWNER}:brokerage:0", json=body)

    assert resp.status_code == 400
    _unchanged(owner_dir, before)


def test_a_cost_estimate_cannot_be_recorded(client, owner_dir):
    _usd_account(owner_dir)
    before = _snapshot(owner_dir)

    body = {"owner": OWNER, "account": "savings", "ticker": "AAA.L"}
    resp = client.post("/holdings/cost-basis/estimate", json=body)

    assert resp.status_code == 400
    assert resp.json()["detail"] == ac.NON_STERLING_LEDGER_DETAIL
    _unchanged(owner_dir, before)


def test_an_older_ledger_row_can_still_be_corrected_and_stays_pounds(client, owner_dir):
    _account(owner_dir, "savings", currency="USD")
    _ledger(owner_dir, "savings", _deposit())

    body = {"owner": OWNER, "account": "savings", "reason": "fix", "amount_minor": 20_000}
    resp = client.put(f"/transactions/{OWNER}:savings:0", json=body)

    assert resp.status_code == 200, resp.text
    rebuilt = _read(owner_dir / "savings.json")
    assert rebuilt["currency"] == "USD"
    assert [(h["ticker"], h["units"]) for h in rebuilt["holdings"]] == [("CASH.GBP", 200.0)]


def test_a_ledger_csv_cannot_be_imported(client, owner_dir):
    _usd_account(owner_dir)
    before = _snapshot(owner_dir)
    data = f"date,type,amount_minor\n{date.today().isoformat()},DEPOSIT,100\n"

    resp = client.post(
        f"/accounts/{OWNER}/savings/transactions/import-csv",
        files={"file": ("t.csv", data, "text/csv")},
        data={"dry_run": "false"},
    )

    assert resp.status_code == 400
    _unchanged(owner_dir, before)


def test_a_manual_holding_cannot_be_added(client, owner_dir):
    _usd_account(owner_dir)
    before = _snapshot(owner_dir)

    body = {"owner": OWNER, "account": "savings", "ticker": "CASH.GBP", "value_gbp": 10}
    resp = client.post("/holdings/manual", json=body)

    assert resp.status_code == 400
    _unchanged(owner_dir, before)


def test_a_manual_holding_cannot_re_denominate_an_account(client, owner_dir):
    _account(owner_dir, "savings")
    before = _snapshot(owner_dir)

    body = {"owner": OWNER, "account": "savings", "ticker": "CASH.GBP", "value_gbp": 10, "currency": "USD"}
    resp = client.post("/holdings/manual", json=body)

    assert resp.status_code == 400
    _unchanged(owner_dir, before)


@pytest.mark.parametrize("currency,status", [("GBP", 200), ("USD", 400)])
def test_a_manual_holding_creating_an_account_must_be_sterling(client, owner_dir, currency, status):
    body = {
        "owner": OWNER,
        "account": "savings",
        "ticker": "CASH.GBP",
        "units": 10,
        "price_gbp": 1,
        "currency": currency,
    }

    resp = client.post("/holdings/manual", json=body)

    assert resp.status_code == status, resp.text
    assert (owner_dir / "savings.json").exists() is (status == 200)


def test_a_broker_holdings_export_is_refused(owner_dir, tmp_path, monkeypatch):
    _usd_account(owner_dir)
    before = _snapshot(owner_dir)
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(update_holdings_from_csv.importers, "parse", lambda provider, data: [])

    with pytest.raises(ValueError, match="not held in GBP"):
        update_holdings_from_csv.update_from_csv(OWNER, "savings", "hargreaves", b"")

    _unchanged(owner_dir, before)


def test_imported_rows_for_it_are_skipped(owner_dir, tmp_path):
    from backend.routes import transactions

    _usd_account(owner_dir)
    skipped = []
    store = LocalAccountsStore(root=tmp_path)

    kept = transactions._skip_refused_rows(store, [(OWNER, "savings", _deposit())], skipped)

    assert kept == []
    assert skipped[0]["skip_reason"] == ac.NON_STERLING_LEDGER_DETAIL


def test_interest_is_skipped_rather_than_booked_in_pounds(owner_dir, tmp_path):
    _usd_account(owner_dir)

    result = generate_interest(LocalAccountsStore(root=tmp_path), OWNER, "savings", rate_pct=4.0)

    assert (result.status, result.skip_reason) == (SKIPPED, SKIP_NON_STERLING)
    assert not (owner_dir / "savings_transactions.json").exists()


def test_a_rebuild_does_not_turn_it_back_into_sterling():
    existing = {"currency": "USD", "holdings": [{"ticker": "CASH.USD", "units": 10}]}

    doc = rebuild_holdings_document({"currency": "GBP", "transactions": []}, OWNER, "savings", existing)

    assert doc["currency"] == "USD"
    assert doc["holdings"] == existing["holdings"]


# ─────────────────────────── valuation ───────────────────────────


def _rates(monkeypatch, rate):
    """Value USD at ``rate`` pounds, or with no rate at all when ``None``."""

    def lookup(currency):
        if (currency or "").upper() == "GBP":
            return 1.0, None
        return (rate, "cache") if rate is not None else (None, "missing")

    monkeypatch.setattr(portfolio_utils, "fx_rate_to_gbp_with_source", lookup)


def _built(tmp_path, group):
    if group:
        return group_portfolio.build_group_portfolio("all")
    return portfolio.build_owner_portfolio(OWNER, accounts_root=tmp_path)


@pytest.mark.parametrize("group", [False, True])
@pytest.mark.parametrize("rate, expected", [(USD_GBP, 800.0), (None, None)])
def test_dollar_cash_is_converted_or_left_unvalued(client, owner_dir, tmp_path, monkeypatch, rate, expected, group):
    _usd_account(owner_dir)
    _account(owner_dir, "brokerage", holdings=[{"ticker": "CASH.GBP", "units": 100}])
    _rates(monkeypatch, rate)

    built = _built(tmp_path, group)

    accounts = {a["currency"]: a for a in built["accounts"]}
    cash = accounts["USD"]["holdings"][0]
    assert (cash["units"], cash["market_value_gbp"]) == (1000.0, expected)
    assert accounts["USD"]["value_estimate_gbp"] == (expected or 0.0)
    assert sum(a["value_estimate_gbp"] for a in built["accounts"]) == 100.0 + (expected or 0.0)


@pytest.mark.parametrize("rate, expected", [(USD_GBP, 800.0), (None, 0.0)])
def test_the_instrument_table_never_counts_dollars_as_pounds(monkeypatch, rate, expected):
    _rates(monkeypatch, rate)
    holding = holding_utils.enrich_holding({"ticker": "CASH.USD", "units": 1000.0}, date.today(), {})

    rows = portfolio_utils.aggregate_by_ticker({"accounts": [{"holdings": [holding]}]})

    assert [r["market_value_gbp"] for r in rows] == [expected]


@pytest.mark.parametrize("stored, expected", [(True, 800.0), (False, None)])
def test_value_history_uses_the_stored_fx_history(monkeypatch, stored, expected):
    def history(currency, start, end):
        days = pd.bdate_range(start, end) if stored else []
        return pd.DataFrame({"Date": days, "Rate": [USD_GBP] * len(days)})

    monkeypatch.setattr(portfolio_utils, "load_fx_history", history)
    monkeypatch.setattr(portfolio_utils, "_holding_closes", lambda *args: None)  # cash has no stored series
    window = (date.today() - timedelta(days=14), date.today())

    priced, unconverted, _ = portfolio_utils._price_gbp_holding_values(
        [("CASH", "USD", 1000.0)], 30, window, total_return=False
    )

    values = [v for series, _basis in priced for v in series.dropna()]
    if expected is None:
        assert values == [] and unconverted
    else:
        assert values and set(values) == {expected}


def test_a_fresh_ledger_row_never_reaches_the_rebuild_of_a_non_sterling_account(client, owner_dir):
    """#11669: the fence, not the rebuild, keeps new pounds cash off a USD account."""
    _usd_account(owner_dir)
    before = _snapshot(owner_dir)

    resp = _post_deposit(client, "savings", currency="USD")

    assert resp.status_code == 400
    _unchanged(owner_dir, before)
    assert "CASH.GBP" not in (owner_dir / "savings.json").read_text()
