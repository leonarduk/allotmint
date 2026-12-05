"""Returns on cash accounts (#11663)."""

import datetime as dt
import json

import pytest

from backend.common import holding_utils, ledger_performance, portfolio_utils
from backend.common.cash_ledgers import is_cash_only_ledger, read_account_document
from backend.config import config
from backend.utils.pricing_dates import PricingDateCalculator

END = dt.date(2026, 3, 13)  # a Friday


def _row(date, tx_type, amount_minor, **extra):
    return {"date": date, "type": tx_type, "amount_minor": amount_minor, **extra}


DEPOSIT = _row("2026-01-05", "DEPOSIT", 1_000_000)
INTEREST = _row("2026-03-02", "INTEREST", 1_000)
CASH_DOC = {"account_type": "ISA-2", "currency": "GBP", "holdings": [{"ticker": "CASH.GBP", "units": 10010}]}


@pytest.mark.parametrize("ticker", ["CASH", "cash.gbp", "GBP.CASH"])
def test_every_spelling_of_sterling_cash_counts(ticker):
    assert is_cash_only_ledger([DEPOSIT], {**CASH_DOC, "holdings": [{"ticker": ticker, "units": 1}]})


def test_deposits_and_interest_in_a_cash_account_are_cash_only():
    assert is_cash_only_ledger([DEPOSIT, INTEREST, _row("2026-03-03", "WITHDRAWAL", 500)], CASH_DOC)


@pytest.mark.parametrize(
    "rows, document",
    [
        ([], CASH_DOC),
        ([DEPOSIT, INTEREST], None),
        ([DEPOSIT, INTEREST], {**CASH_DOC, "currency": "USD"}),
        ([DEPOSIT, INTEREST], {**CASH_DOC, "holdings": [{"ticker": "VOD.L", "units": 1}]}),
        ([DEPOSIT, INTEREST], {**CASH_DOC, "holdings": [{"ticker": "CASH.USD", "units": 1}]}),
        ([DEPOSIT, _row("2026-02-02", "DIVIDEND", 100)], CASH_DOC),
        ([DEPOSIT, _row("2026-02-02", "FEES", 100)], CASH_DOC),
        ([DEPOSIT, _row("2026-02-02", "INTEREST", 100, ticker="VOD.L")], CASH_DOC),
        # A row naming a security without a ticker is not a cash row either.
        ([DEPOSIT, _row("2026-02-02", "INTEREST", 100, name="Vodafone Group")], CASH_DOC),
        ([DEPOSIT, _row("2026-02-02", "WITHDRAWAL", 2_000_000)], CASH_DOC),
        ([INTEREST], CASH_DOC),  # no opening money behind the interest
        ([_row("2026-01-02", "INTEREST", 100), DEPOSIT], CASH_DOC),
        ([DEPOSIT, _row("", "INTEREST", 100)], CASH_DOC),
        ([DEPOSIT, _row("2026-02-02", "INTEREST", None)], CASH_DOC),
    ],
)
def test_anything_else_is_not_cash_only(rows, document):
    assert not is_cash_only_ledger(rows, document)


def test_account_document_is_matched_ignoring_case(tmp_path):
    (tmp_path / "isa.json").write_text(json.dumps(CASH_DOC), encoding="utf-8")

    assert read_account_document(tmp_path, "ISA") == CASH_DOC


@pytest.mark.parametrize("content", [None, "{not json", "[]"])
def test_account_document_that_cannot_be_used_is_none(tmp_path, content):
    if content is not None:
        (tmp_path / "isa.json").write_text(content, encoding="utf-8")

    assert read_account_document(tmp_path, "isa") is None


@pytest.fixture
def accounts(tmp_path, monkeypatch):
    """An owner with one app-created (unflagged) cash ISA."""
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    monkeypatch.setattr(config, "accounts_root", tmp_path)

    def write(rows, **flags):
        (owner_dir / "isa-2.json").write_text(json.dumps(CASH_DOC), encoding="utf-8")
        ledger = {"transactions": rows, **flags}
        (owner_dir / "isa-2_transactions.json").write_text(json.dumps(ledger), encoding="utf-8")

    monkeypatch.setattr(portfolio_utils, "_performance_portfolio", lambda *args, **kwargs: {"accounts": []})
    return write


def test_unflagged_cash_ledger_returns_interest_on_its_deposit(accounts):
    accounts([DEPOSIT, INTEREST])

    result = portfolio_utils.compute_account_total_returns("alice", 365, pricing_date=END)

    assert result == [{"account_type": "ISA-2", "total_return_gbp": 10.0, "total_return_pct": pytest.approx(0.001)}]


def test_explicit_false_flag_is_respected(accounts):
    accounts([DEPOSIT, INTEREST], trade_cash_effects=False)

    (ledger,) = ledger_performance.load_owner_ledgers("alice")
    result = portfolio_utils.compute_account_total_returns("alice", 365, pricing_date=END)

    assert ledger.trade_cash is False
    # Income with no capital behind it has no percentage, rather than 0%.
    assert result == [{"account_type": "ISA-2", "total_return_gbp": 10.0, "total_return_pct": None}]


def test_cash_balance_is_in_the_owner_return_denominator(accounts):
    accounts([DEPOSIT, INTEREST])
    cash = ledger_performance.load_owner_ledgers("alice")[0]
    other = ledger_performance.AccountLedger("isa", [DEPOSIT], True)

    perf = ledger_performance.build_ledger_performance([cash, other], END, splits_for=lambda *args: [])

    assert ledger_performance.chained_return(perf.returns, None, END) == pytest.approx(0.0005)


@pytest.mark.parametrize("ticker, currency", [("CASH.GBP", "GBP"), ("CASH.USD", "GBP")])
def test_cash_holdings_have_no_period_change(ticker, currency):
    out = holding_utils.enrich_holding(
        {"ticker": ticker, "units": 100, "currency": currency}, dt.date(2026, 3, 13), price_cache={}
    )

    assert {key: out[key] for key in holding_utils.PERIOD_CHANGE_WINDOWS} == dict.fromkeys(
        holding_utils.PERIOD_CHANGE_WINDOWS
    )


def test_cash_listing_has_no_period_change_even_with_a_price():
    calc = PricingDateCalculator(today=dt.date(2026, 3, 16))

    out = holding_utils._period_changes("CASH", "USD", 100, 0.75, calc.reporting_date, None, calc)

    assert out == dict.fromkeys(holding_utils.PERIOD_CHANGE_WINDOWS)
