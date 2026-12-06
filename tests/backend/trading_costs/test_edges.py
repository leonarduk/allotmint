"""Edge cases: every way a figure can be unknown, and malformed input."""

import math
from datetime import date

import pytest

from backend.routes import trading_costs as route
from backend.trading_costs import tariffs as tariff_module
from backend.trading_costs.report import build_report
from backend.trading_costs.tariffs import TariffError, dealing_fee, fx_fee, parse_book
from backend.trading_costs.trades import Account, describe_instrument, number

from .fictional import accounts, book, entry, lookup, row, rows

TODAY = date(2025, 8, 1)
HELD = {"isa": [{"ticker": "SHARE.L", "units": 1, "market_value_gbp": 5000}]}


def report(ledger, tariffs=None, held=None, account_map=None, find=lookup):
    return build_report(ledger, account_map or accounts(), held or {}, tariffs or book(), find, today=TODAY)


def platform(result):
    return result["platforms"][0]


def own_reason(result, index=0):
    return result["trades"][index]["own_tariff"]["reason"]


@pytest.mark.parametrize(
    "value, expected",
    [(None, None), (True, None), ("x", None), ("7.5", 7.5), (math.nan, None), (math.inf, None)],
)
def test_number_reads_only_finite_numbers(value, expected):
    assert number(value) == expected


def test_an_instrument_without_a_ticker_or_on_an_unlisted_exchange_has_no_market():
    unlisted = lambda ticker: (ticker, {"instrumentType": "Equity"})  # noqa: E731

    assert describe_instrument(None, lookup).instrument_class is None
    assert describe_instrument("ODD.ZZ", unlisted).market is None
    assert describe_instrument("ODD.ZZ", unlisted).fx_applies is None
    assert describe_instrument("SAP.DE", unlisted).market == "other"


def test_a_trade_with_no_price_is_valued_from_the_settled_amount():
    sale = row("2025-01-02", tx_type="SELL", fees=10, price_gbp=None, amount_minor=99000)
    purchase = row("2025-01-03", fees=10, price_gbp=None, amount_minor=-101000)
    nothing = row("2025-01-04", fees=10, price_gbp=None)

    trades = report(rows(sale, purchase, nothing))["trades"]

    assert [t["consideration_gbp"] for t in trades] == [1000, 1000, None]


def test_an_unreadable_date_is_a_trade_without_a_day():
    result = report(rows(row("not-a-date", fees=10)))

    assert result["trades"][0]["date"] is None
    assert own_reason(result) == "no_date"


def test_an_account_type_no_tariff_covers_is_not_priced():
    unsupported = {"isa": Account("isa", None, "GBP", "Lifetime ISA", "Fictional Acme")}

    assert own_reason(report(rows(row("2025-01-02")), account_map=unsupported)) == "account_type_unsupported"


def test_a_platform_that_does_not_offer_the_account_type_says_so():
    only_sipp = book(entry("sipp-only", account_types=["SIPP"]))

    assert own_reason(report(rows(row("2025-01-02", fees=10)), only_sipp)) == "account_type_not_offered"


def test_an_instrument_with_no_known_exchange_is_not_priced():
    odd = lambda ticker: (ticker, {"instrumentType": "Equity"})  # noqa: E731

    result = report(rows(row("2025-01-02", ticker="ODD.ZZ", fees=10)), find=odd)

    assert own_reason(result) == "market_unknown"


def test_an_overseas_trade_with_no_fx_table_or_no_value_is_unknown():
    no_fx = book(entry("a", fx=None))
    unvalued = row("2025-01-02", ticker="YANK.N", fees=10, price_gbp=None)

    assert own_reason(report(rows(row("2025-01-02", ticker="YANK.N", fees=10)), no_fx)) == "fx_not_sourced"
    assert own_reason(report(rows(unvalued))) == "no_consideration_for_fx"


def test_a_fund_trade_does_not_count_towards_the_share_deal_tier():
    ledger = rows(row("2025-01-02", ticker="FUND.L"), row("2025-01-03"), row("2025-01-04", fees=10))
    ledger[1]["date"] = None

    assert len(report(ledger)["trades"]) == 3


def test_dealing_and_fx_tables_that_are_missing_or_start_late_are_unknown():
    late = book(entry("a", dealing={"uk": [{"min_prior_month_deals": 5, "fee_gbp": 4}]})).tariffs[0]
    none = book(entry("b", dealing={"uk": []}, fx=None)).tariffs[0]

    assert dealing_fee(late, "exchange_traded", "uk", (0, 0)) == (None, "dealing_not_sourced")
    assert dealing_fee(none, "exchange_traded", "uk", (0, 0)) == (None, "dealing_not_sourced")
    assert fx_fee(none, 100) == (None, "fx_not_sourced")
    assert fx_fee(book().tariffs[0], None) == (None, "no_consideration_for_fx")


@pytest.mark.parametrize(
    "payload, message",
    [
        ([], "'tariffs' list"),
        ({"tariffs": [entry("a", account_types=["LISA"])]}, "account_types"),
        ({"tariffs": [entry("a", account_types=[])]}, "account_types"),
        ({"tariffs": [entry("a", effective_from="2025-01-01", effective_to="2024-01-01")]}, "before"),
        ({"tariffs": [entry("a", effective_from="soon")]}, "YYYY-MM-DD"),
    ],
)
def test_malformed_tariff_files_are_refused(payload, message):
    with pytest.raises(TariffError, match=message):
        parse_book(payload, "test")


def test_a_value_dependent_plan_needs_a_portfolio_value():
    plan = book(entry("a", portfolio_value_up_to_gbp=100)).tariffs[0]

    assert not plan.fits_value(None)
    assert plan.fits_value(50)
    assert not plan.fits_value(150)


def test_a_provider_is_matched_by_name_and_an_unnamed_one_matches_nothing():
    one = book()

    assert one.platform_for_provider("  fictional ACME ") == "acme"
    assert one.platform_for_provider("Someone Else") is None
    assert one.platform_for_provider(None) is None


def test_an_empty_holding_is_ignored_and_a_missing_platform_fee_table_is_unknown():
    held = {"isa": [*HELD["isa"], {"ticker": "SHARE.L", "units": 0, "market_value_gbp": 0}]}
    unsourced = book(entry("a", platform_fee=None))

    assert platform(report([], held=held))["platform_fee"]["annual_gbp"] == 25
    assert platform(report([], unsourced, held))["platform_fee"]["reason"] == "platform_fee_not_sourced"


def test_a_platform_fee_with_no_tariff_today_or_an_unknown_basis_is_unknown():
    later = book(entry("a", effective_from="2026-01-01"))
    odd = book(entry("a", platform_fee={"basis": "mystery"}))

    assert platform(report([], later, HELD))["platform_fee"]["reason"] == "no_tariff_for_date"
    assert platform(report([], odd, HELD))["platform_fee"]["reason"] == "platform_fee_not_sourced"


def test_a_small_whole_value_fee_is_flat_and_nothing_held_that_bears_a_fee_is_unclear():
    rules = {
        "basis": "owner_total_value",
        "flat_below_gbp": 10000,
        "flat_annual_gbp": 9,
        "bands": [{"up_to_gbp": None, "rate_pct": 1.0}],
        "charged_value_cap_gbp": 1000000,
        "exchange_traded_annual_cap_gbp": 20,
        "exchange_traded_free_account_types": ["ISA"],
    }
    flat = book(entry("a", platform_fee=rules))
    above = {"isa": [{"ticker": "FUND.L", "units": 1, "market_value_gbp": 20000}]}
    small = {"isa": [{"ticker": "FUND.L", "units": 1, "market_value_gbp": 5000}]}
    free_shares_only = {"isa": [{"ticker": "SHARE.L", "units": 1, "market_value_gbp": 5000}]}

    assert platform(report([], flat, small))["platform_fee"]["annual_gbp"] == 9
    assert platform(report([], flat, free_shares_only))["platform_fee"]["reason"] == "fee_basis_unclear"
    assert platform(report([], flat, above))["platform_fee"]["annual_gbp"] == 200


def test_an_instrument_record_that_cannot_be_read_is_an_unclassified_instrument(monkeypatch):
    def refuse(ticker):
        raise ValueError("no such instrument")

    monkeypatch.setattr(route, "get_instrument_meta", refuse)

    assert route._instrument_record("ODD.L") == ("ODD.L", {})


def test_the_bundled_path_constant_points_at_a_file():
    assert tariff_module.BUNDLED_TARIFF_PATH.is_file()
