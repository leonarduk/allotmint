"""Interest foregone over time and held cash funds, on a fictional owner (#11677)."""

from datetime import date, timedelta
from typing import Any, Optional

import pytest

from backend.cash_drag import report as report_module
from backend.cash_drag.rates import RateDataError, load_rate_list
from backend.cash_drag.report import build_report

from .conftest import OWNER, SOURCE, TODAY, Household, rate, write_json


def days_ago(n: int) -> date:
    return TODAY - timedelta(days=n)


def deposit(day: date, pounds: float) -> dict[str, Any]:
    return {"type": "DEPOSIT", "date": day.isoformat(), "amount_minor": round(pounds * 100)}


def ledger(household: Household, stem: str, rows: list[dict[str, Any]], trade_cash: Optional[bool] = None) -> None:
    document: dict[str, Any] = {"owner": OWNER, "account_type": stem.upper(), "transactions": rows}
    if trade_cash is not None:
        document["trade_cash_effects"] = trade_cash
    write_json(household.owner_dir / f"{stem}_transactions.json", document)


def period(start: date, end: date, pct: float) -> dict[str, Any]:
    return {
        "from_date": start.isoformat(),
        "to_date": end.isoformat(),
        "rate_pct": pct,
        "source_url": SOURCE + "history",
        "as_of": "2026-11-20",
    }


def with_history(household: Household, *periods: dict[str, Any], **extra: Any) -> None:
    household.rates([rate("saver", 4.0, ["unwrapped"], as_of=TODAY.isoformat(), history=list(periods), **extra)])


def history_of(household: Household, days: int = 10) -> dict[str, Any]:
    return build_report(OWNER, household.accounts_root, as_of=TODAY, window_days=days)["history"]


def savings(household: Household, cash: float, **metadata: Any) -> None:
    """A savings account whose ledger opened with ``cash`` a month ago."""
    household.account("savings", cash, **metadata)
    ledger(household, "savings", [deposit(days_ago(30), cash)])


def test_foregone_uses_each_days_balance_and_dated_rate(household):
    household.account("savings", 36500.0, interest_rate=1.0)
    ledger(household, "savings", [deposit(days_ago(30), 18250), deposit(days_ago(5), 18250)])
    with_history(household, period(days_ago(40), days_ago(6), 3.0), period(days_ago(5), days_ago(1), 5.0))

    history = history_of(household)

    row = history["accounts"][0]
    # 5 days of 18,250 at 2 points (1.00 a day) and 5 days of 36,500 at 4 points (4.00 a day).
    assert row["foregone_gbp"] == 25.0
    assert (row["status"], row["days_compared"], row["days_balance_unknown"]) == ("worked", 10, 0)
    assert [(run["rate_pct"], run["days"]) for run in row["compared_with"]] == [(3.0, 5), (5.0, 5)]
    assert history["totals"]["foregone_gbp"] == 25.0
    assert (history["from"], history["to"]) == (days_ago(10).isoformat(), days_ago(1).isoformat())


def test_days_without_a_balance_or_dated_rate_are_unknown(household):
    household.account("savings", 36500.0, interest_rate=1.0)
    ledger(household, "savings", [deposit(days_ago(6), 36500)])
    with_history(household, period(days_ago(3), days_ago(1), 2.0))

    row = history_of(household)["accounts"][0]

    assert (row["days_balance_unknown"], row["days_compared"], row["days_without_listed_rate"]) == (4, 3, 3)
    assert row["foregone_gbp"] == 3.0


def test_current_reading_is_not_applied_to_earlier_days(household):
    savings(household, 1000.0, interest_rate=1.0)
    household.rates([rate("saver", 4.0, ["unwrapped"], as_of=days_ago(2).isoformat())])

    row = history_of(household)["accounts"][0]

    assert (row["days_compared"], row["days_without_listed_rate"]) == (2, 8)


def test_no_listed_rate_gives_no_figure_rather_than_zero(household):
    savings(household, 1000.0, interest_rate=1.0)
    household.rates([rate("saver", 4.0, ["unwrapped"], as_of=TODAY.isoformat())])  # read after the window

    history = history_of(household)

    assert history["accounts"][0]["status"] == "no_listed_rate"
    assert history["accounts"][0]["foregone_gbp"] is None
    assert history["totals"]["foregone_gbp"] is None


def test_unknown_recorded_rate_gives_no_figure(household):
    savings(household, 1000.0)

    row = history_of(household)["accounts"][0]

    assert (row["status"], row["foregone_gbp"], row["days_balance_known"]) == ("rate_unknown", None, 10)


@pytest.mark.parametrize(
    ("rows", "trade_cash", "reason"),
    [
        (None, None, "no_ledger"),
        ([deposit(days_ago(30), 900)], None, "does_not_match_balance"),
        ([deposit(days_ago(30), 1000)], False, "cash_not_tracked"),
        ([deposit(days_ago(30), 1000), {"type": "DEPOSIT", "amount_minor": 100}], True, "undated_rows"),
        ([deposit(days_ago(30), 1000), {"type": "DIVIDEND", "date": "2026-11-01"}], True, "row_without_amount"),
    ],
)
def test_an_unreliable_ledger_leaves_the_balance_unknown(household, rows, trade_cash, reason):
    household.account("savings", 1000.0, interest_rate=1.0)
    if rows is not None:
        ledger(household, "savings", rows, trade_cash)

    row = history_of(household)["accounts"][0]

    assert (row["status"], row["balance_reason"]) == ("balance_unknown", reason)
    assert row["foregone_gbp"] is None and row["average_balance_gbp"] is None


def test_trade_settlements_move_cash_and_an_overdrawn_day_is_unknown(household):
    household.account("savings", 400.0, interest_rate=1.0)
    buy = {"type": "BUY", "date": days_ago(8).isoformat(), "ticker": "AAA.L", "units": 1, "amount_minor": 120000}
    ledger(household, "savings", [deposit(days_ago(30), 1000), buy, deposit(days_ago(6), 600)], True)

    row = history_of(household)["accounts"][0]

    assert (row["days_balance_known"], row["days_balance_unknown"]) == (8, 2)


def test_reserve_is_taken_off_every_day(household):
    savings(household, 36500.0, interest_rate=1.0)
    write_json(household.owner_dir / "settings.json", {"cash_drag": {"reserves_gbp": {"savings": 36500}}})
    with_history(household, period(days_ago(40), days_ago(1), 3.0))

    row = history_of(household)["accounts"][0]

    assert (row["reserve_gbp"], row["foregone_gbp"]) == (36500.0, 0.0)


def test_isa_cash_is_never_compared_with_unwrapped_history(household):
    household.account("isa", 1000.0, account_type="ISA", isa_kind="cash", interest_rate=1.0)
    ledger(household, "isa", [deposit(days_ago(30), 1000)])
    with_history(household, period(days_ago(40), days_ago(1), 3.0))

    assert history_of(household)["accounts"][0]["status"] == "no_listed_rate"


def test_a_capped_product_is_shared_between_accounts_each_day(household):
    for stem, current in (("first", 3.0), ("second", 1.0)):
        household.account(stem, 36500.0, interest_rate=current)
        ledger(household, stem, [deposit(days_ago(30), 36500)])
    with_history(household, period(days_ago(40), days_ago(1), 4.0), max_balance_gbp=36500)

    rows = {row["account_id"]: row for row in history_of(household)["accounts"]}

    assert rows["second"]["foregone_gbp"] == 30.0
    assert rows["first"]["foregone_gbp"] is None


def test_overlapping_history_is_rejected(household):
    with_history(household, period(days_ago(10), days_ago(5), 3.0), period(days_ago(5), days_ago(1), 4.0))

    with pytest.raises(RateDataError, match="overlap"):
        load_rate_list(household.data_root)


def test_shipped_rate_list_loads_with_cited_history():
    rate_list, overridden = load_rate_list(None)

    assert not overridden
    assert any(entry.history for entry in rate_list.rates)
    assert not any(entry.example for entry in rate_list.rates)


@pytest.fixture
def fund_holder(household, monkeypatch):
    """A savings account holding one synthetic cash fund worth GBP 10,000."""
    write_json(
        household.owner_dir / "savings.json",
        {
            "owner": OWNER,
            "account_type": "SAVINGS",
            "currency": "GBP",
            "holdings": [{"ticker": "EXMM.L", "units": 100}],
        },
    )
    real = report_module.portfolio_mod.build_owner_portfolio

    def build(owner, accounts_root, **kwargs):
        # The synthetic fund has no stored prices, so give it its value and class here.
        portfolio = real(owner, accounts_root, **kwargs)
        for account in portfolio["accounts"]:
            for holding in account["holdings"]:
                holding.update(market_value_gbp=10000.0, asset_class="cash")
        return portfolio

    monkeypatch.setattr(report_module.portfolio_mod, "build_owner_portfolio", build)
    return household


def fund_yield(pct: float, as_of: date) -> dict[str, Any]:
    return {
        "ticker": "EXMM.L",
        "name": "Example Money Market",
        "yield_pct": pct,
        "yield_basis": "7-day, net",
        "source_url": SOURCE + "fund",
        "as_of": as_of.isoformat(),
        "example": True,
    }


def funds_of(household: Household, *yields: dict[str, Any]) -> dict[str, Any]:
    household.rates([rate("saver", 4.0, ["unwrapped"])], fund_yields=list(yields))
    return build_report(OWNER, household.accounts_root, as_of=TODAY)["funds"]


def test_a_fund_with_a_fresh_cited_yield_is_compared(fund_holder):
    funds = funds_of(fund_holder, fund_yield(3.0, days_ago(5)))

    row = funds["holdings"][0]
    assert (row["status"], row["difference_gbp"], row["best_rate_id"]) == ("compared", 100.0, "saver")
    assert (funds["totals"]["value_gbp"], funds["totals"]["difference_gbp"]) == (10000.0, 100.0)


@pytest.mark.parametrize(("age", "status"), [(None, "unknown"), (200, "stale")])
def test_a_fund_without_a_usable_yield_is_counted_but_not_compared(fund_holder, age, status):
    funds = funds_of(fund_holder, *([] if age is None else [fund_yield(3.0, days_ago(age))]))

    row = funds["holdings"][0]
    assert (row["yield_status"], row["status"], row["difference_gbp"]) == (status, "yield_unknown", None)
    assert (funds["totals"]["value_gbp"], funds["totals"]["difference_gbp"]) == (10000.0, None)
