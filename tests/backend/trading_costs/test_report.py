from datetime import date

import pytest

from backend.trading_costs.report import build_report
from backend.trading_costs.trades import Account

from .fictional import accounts, book, entry, lookup, row, rows

TODAY = date(2025, 8, 1)


def report(ledger, tariffs=None, held=None, account_map=None):
    return build_report(ledger, account_map or accounts(), held or {}, tariffs or book(), lookup, today=TODAY)


def only_platform(result):
    assert len(result["platforms"]) == 1
    return result["platforms"][0]


def test_totals_are_fees_counted_once():
    result = report(rows(row("2025-01-02", fees=20, stamp_duty=5, fx_charge=3), row("2025-02-02", fees=7)))

    totals = result["totals"]
    assert (totals["dealing_gbp"], totals["stamp_duty_gbp"], totals["fx_charge_gbp"]) == (19, 5, 3)
    assert totals["total_gbp"] == 27
    assert totals["cost_pct"] == pytest.approx(27 / 2000 * 100)
    first = result["trades"][0]
    assert (first["dealing_gbp"], first["stamp_duty_gbp"], first["fx_charge_gbp"], first["total_gbp"]) == (12, 5, 3, 20)


def test_missing_fees_are_unknown_not_zero():
    result = report(rows(row("2025-01-02")))

    assert result["totals"]["trades_without_fees"] == 1
    assert result["totals"]["total_gbp"] is None
    assert result["trades"][0]["total_gbp"] is None
    dated = only_platform(result)["dated"]
    assert (dated["trades_priced"], dated["compared_trades"], dated["difference_gbp"]) == (1, 0, None)


def test_an_unrecorded_breakdown_is_unknown_and_stays_in_dealing():
    trade = report(rows(row("2025-01-02", fees=20)))["trades"][0]

    assert (trade["dealing_gbp"], trade["stamp_duty_gbp"], trade["fx_charge_gbp"]) == (20, None, None)


def test_a_purchase_without_stamp_duty_broken_out_is_not_compared():
    result = report(rows(row("2025-01-02", fees=20), row("2025-01-03", tx_type="SELL", fees=12)))

    dated = only_platform(result)["dated"]
    assert (dated["compared_trades"], dated["compared_recorded_gbp"], dated["difference_gbp"]) == (1, 12, -2)
    assert result["trades"][0]["own_tariff"]["reason"] == "recorded_not_comparable"


def test_stamp_duty_is_left_out_of_the_comparison():
    result = report(rows(row("2025-01-02", fees=60, stamp_duty=50)))

    assert only_platform(result)["dated"]["difference_gbp"] == 0
    assert result["trades"][0]["own_tariff"] == {
        "tariff_id": "acme-1",
        "expected_gbp": 10,
        "difference_gbp": 0,
        "reason": None,
    }


def test_each_trade_takes_the_tariff_of_its_own_date_and_a_gap_is_unknown():
    new_dealing = {"uk": [{"min_prior_month_deals": 0, "fee_gbp": 3}]}
    tariffs = book(
        entry("old", effective_from="2024-01-01", effective_to="2024-06-30"),
        entry("new", effective_from="2024-07-01", dealing=new_dealing),
    )

    result = report(rows(row("2023-05-01"), row("2024-06-30"), row("2024-07-01")), tariffs)

    expected = [t["own_tariff"]["expected_gbp"] for t in result["trades"]]
    assert expected == [None, 10, 3]
    assert result["trades"][0]["own_tariff"]["reason"] == "no_tariff_for_date"
    platform = only_platform(result)
    assert platform["dated"]["total_gbp"] == 13
    assert platform["dated"]["unpriced"] == {"no_tariff_for_date": 1}
    assert platform["current"]["total_gbp"] == 9
    assert [t["id"] for t in platform["tariffs"]] == ["old", "new"]


def test_nothing_priced_reads_unknown():
    tariffs = book(entry("later", effective_from="2025-01-01"))

    dated = only_platform(report(rows(row("2024-01-01", fees=5)), tariffs))["dated"]

    assert (dated["total_gbp"], dated["dealing_gbp"], dated["fx_gbp"]) == (None, None, None)


def test_a_value_dependent_plan_without_a_portfolio_value_says_so():
    tariffs = book(entry("small", plan="Small", portfolio_value_up_to_gbp=100))

    dated = only_platform(report(rows(row("2025-01-02")), tariffs))["dated"]

    assert dated["unpriced"] == {"plan_needs_portfolio_value": 1}


def test_overseas_trades_add_banded_fx_and_unclassified_instruments_are_not_priced():
    result = report(rows(row("2025-01-02", "YANK.N", units=30), row("2025-01-03", "MYSTERY.L")))

    dated = only_platform(result)["dated"]
    assert (dated["dealing_gbp"], dated["fx_gbp"]) == (10, 40)
    assert dated["unpriced"] == {"instrument_class_unknown": 1}


def test_free_monthly_trades_apply_once_a_month():
    dealing = {"uk": [{"min_prior_month_deals": 0, "fee_gbp": 10}], "free_trades_per_month": 1}
    ledger = rows(row("2025-01-02"), row("2025-01-09"), row("2025-02-02"))

    dated = only_platform(report(ledger, book(entry("a", dealing=dealing))))["dated"]

    assert dated["dealing_gbp"] == 10


def test_frequent_dealer_tier_uses_the_previous_months_deals():
    tiers = [{"min_prior_month_deals": 0, "fee_gbp": 10}, {"min_prior_month_deals": 2, "fee_gbp": 4}]
    ledger = rows(row("2024-12-02"), row("2024-12-03"), row("2025-01-04"))

    result = report(ledger, book(entry("a", dealing={"uk": tiers})))

    assert [t["own_tariff"]["expected_gbp"] for t in result["trades"]] == [10, 10, 4]


def test_balancing_rows_cash_and_non_gbp_accounts_are_left_out():
    account_map = {**accounts(), "usd": Account("usd", "ISA", "USD", "Dollar ISA")}
    ledger = rows(
        row("2025-01-02", synthetic=True),
        row("2025-01-02", "CASH.GBP"),
        row("2025-01-02", account="usd", fees=3),
        row("2025-01-02", fees=3),
    )

    result = report(ledger, account_map=account_map)

    assert (result["totals"]["trades"], result["bookkeeping_rows_excluded"]) == (1, 1)
    assert result["excluded_accounts"] == [
        {"account": "usd", "account_label": "Dollar ISA", "currency": "USD", "reason": "non_gbp_account"}
    ]


def test_spread_is_not_measured_and_adds_nothing():
    assert report(rows(row("2025-01-02", fees=5)))["spread"] == {"status": "not_measured"}


def test_recorded_account_charges_are_reported_by_year():
    ledger = rows(
        {"account": "isa", "date": "2025-01-01", "type": "FEES", "amount_minor": -500},
        {"account": "isa", "date": "2025-02-01", "type": "FEES_REFUND", "amount_minor": 100},
    )

    assert report(ledger)["account_charges_by_year"] == [{"year": "2025", "account_charges_gbp": 4}]


HELD = {
    "isa": [
        {"ticker": "SHARE.L", "units": 1, "market_value_gbp": 5000},
        {"ticker": "FUND.L", "units": 1, "market_value_gbp": 3000},
        {"ticker": "CASH.GBP", "units": 100, "market_value_gbp": 100},
    ]
}


def test_platform_fee_is_a_year_on_todays_holdings():
    fee = only_platform(report([], held=HELD))["platform_fee"]

    assert fee["annual_gbp"] == 25 + 10 + 10


def test_an_unvalued_holding_makes_the_platform_fee_unknown():
    held = {"isa": [*HELD["isa"], {"ticker": "MYSTERY.L", "units": 1, "market_value_gbp": 10}]}

    fee = only_platform(report([], held=held))["platform_fee"]

    assert (fee["annual_gbp"], fee["reason"], fee["unknown_holdings"]) == (None, "holdings_unknown", ["MYSTERY.L"])


def test_holdings_in_an_unsupported_account_make_the_platform_fee_unknown():
    mixed = {**accounts(), "lisa": Account("lisa", None, "GBP", "Lifetime ISA", "Fictional Acme")}
    held = {**HELD, "lisa": HELD["isa"]}

    fee = only_platform(report([], held=held, account_map=mixed))["platform_fee"]

    assert (fee["annual_gbp"], fee["reason"]) == (None, "account_type_unsupported")


def test_a_flat_owner_fee_is_charged_once():
    flat = book(entry("a", platform_fee={"basis": "owner_flat", "annual_gbp": 12}))

    fee = only_platform(report([], flat, HELD))["platform_fee"]

    assert fee["annual_gbp"] == 12


def test_a_whole_value_rate_is_chosen_by_total_investments():
    rules = {
        "basis": "owner_total_value",
        "flat_below_gbp": 1000,
        "flat_annual_gbp": 9,
        "bands": [{"up_to_gbp": 5000, "rate_pct": 1.0}, {"up_to_gbp": None, "rate_pct": 0.5}],
        "charged_value_cap_gbp": 1000000,
        "exchange_traded_annual_cap_gbp": 20,
    }

    fee = only_platform(report([], book(entry("a", platform_fee=rules)), HELD))["platform_fee"]

    assert fee["annual_gbp"] == 15 + 20


def test_account_charges_last_12_months_are_net_and_dated():
    from backend.trading_costs.report import _account_charges_window

    rows = [
        {"type": "FEES", "amount_minor": 2500, "date": "2026-06-01", "account": "isa"},
        {"type": "FEES_REFUND", "amount_minor": 500, "date": "2026-07-01", "account": "isa"},
        {"type": "FEES", "amount_minor": 9900, "date": "2024-01-01", "account": "isa"},
    ]
    assert _account_charges_window(rows, {}, date(2026, 12, 6)) == 20.0


def test_account_charges_window_skips_unusable_rows():
    from backend.trading_costs.report import _account_charges_window
    from backend.trading_costs.trades import Account

    usd = Account(key="usd", account_type=None, currency="USD", label="USD", provider_name=None)
    rows = [
        {"type": "FEES", "amount_minor": 100, "date": "not-a-date", "account": "isa"},
        {"type": "FEES", "amount_minor": 100, "date": "2026-06-01", "account": "usd"},
        {"type": "BUY", "amount_minor": 100, "date": "2026-06-01", "account": "isa"},
        {"type": "FEES", "amount_minor": None, "date": "2026-06-01", "account": "isa"},
        {"type": "FEES_REFUND", "amount_minor": 900, "date": "2026-06-01", "account": "isa"},
    ]
    # Only the refund counts, and a net refund is floored at 0 rather than negative.
    assert _account_charges_window(rows, {"usd": usd}, date(2026, 12, 6)) == 0.0

