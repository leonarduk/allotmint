"""price_raw_holdings values holdings exactly as build_owner_portfolio does (#11487).

Unlike the stubbed comparison in ``test_price_raw_holdings.py``, this runs the real
``enrich_holding`` on both paths, fed by the same price snapshot and the same
frozen pricing date, so a divergence in either path shows up per holding.
"""

import datetime as dt
from functools import partial

import pytest

from backend.common import holding_utils, portfolio, portfolio_utils
from backend.common.account_models import AccountRecord, OwnerSummaryRecord
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY
from backend.utils.pricing_dates import PricingDateCalculator

TODAY = dt.date(2026, 3, 4)  # a Wednesday

FILES = {
    # stored account type
    "isa": {
        "account_type": "isa-stored",
        "holdings": [{"ticker": "UKEQ.L", "units": 3}, {"ticker": "WRLD.L", "units": 1}],
    },
    # no stored type -> upper-cased stem fallback; padded LSE EPIC ticker
    "sipp": {"holdings": [{"ticker": "bp.", "units": 2}, {"ticker": "GSK.L", "units": 7}]},
    # only dropped holdings -> account absent from the slim output
    "gia": {"account_type": "GIA", "holdings": [{"ticker": "WRLD.L", "units": 5}]},
}
SNAPSHOT = {
    "UKEQ.L": {"last_price": 12.5},
    "BP.L": {"last_price": 4.25},
    # Not sterling, so unusable: GSK.L is priced from the dated close lookup instead,
    # which makes its value depend on the pricing date.
    "GSK.L": {"last_price": 16.0, "price_currency": "USD"},
    "WRLD.L": {"last_price": 99.0},
}
# GBP close by date, so a pricing-date divergence between the paths changes GSK.L's value.
CLOSES = {dt.date(2026, 3, 4): 16.0, dt.date(2026, 3, 3): 15.0, dt.date(2026, 3, 2): 14.0}
KEEP = {"UKEQ.L", "BP.L", "GSK.L"}


def _dated_close(ticker, exchange, day, field="Close_gbp"):
    price = CLOSES.get(day)
    return price, ("cache" if price is not None else None), (day if price is not None else None)


@pytest.fixture
def paths(monkeypatch):
    monkeypatch.setattr(holding_utils, "_get_dated_price_for_date_scaled", _dated_close)
    monkeypatch.setattr(holding_utils, "_get_price_for_date_scaled", lambda *a, **k: _dated_close(*a, **k)[:2])
    monkeypatch.setattr(portfolio, "PricingDateCalculator", partial(PricingDateCalculator, today=TODAY))
    monkeypatch.setattr(portfolio_utils, "_PRICE_SNAPSHOT", SNAPSHOT)
    monkeypatch.setattr(
        portfolio, "_owner_plots", lambda root: [OwnerSummaryRecord(owner="alice", accounts=list(FILES))]
    )
    monkeypatch.setattr(portfolio, "load_account_record", lambda o, a, r=None: AccountRecord(**FILES[a]))
    monkeypatch.setattr(portfolio, "count_trades_in_month", lambda *a, **k: 0)
    monkeypatch.setattr(portfolio, "load_user_config", lambda *a, **k: portfolio.default_user_config())
    monkeypatch.setattr(portfolio, "load_approvals", lambda *a, **k: {})
    monkeypatch.setattr(portfolio, "fill_missing_costs", lambda *a, **k: None)
    monkeypatch.setattr(portfolio, "add_total_returns", lambda *a, **k: None)
    raw = {"owner": "alice", "accounts": [{**doc, ACCOUNT_STEM_KEY: stem} for stem, doc in FILES.items()]}
    return portfolio.build_owner_portfolio("alice"), portfolio.price_raw_holdings(raw, KEEP.__contains__)


def _values(pf, *, only=None):
    return {
        (a["account_type"], h["ticker"]): h["market_value_gbp"]
        for a in pf["accounts"]
        for h in a["holdings"]
        if only is None or h["ticker"] in only
    }


def test_market_value_matches_per_kept_holding(paths):
    full, slim = paths

    expected = _values(full, only=KEEP)
    assert expected == {
        ("isa-stored", "UKEQ.L"): 37.5,
        ("SIPP", "BP.L"): 8.5,
        ("SIPP", "GSK.L"): 105.0,
    }  # real pricing ran: guards against comparing two sets of Nones
    assert _values(slim) == expected


def test_dropped_holdings_absent_from_slim_output(paths):
    full, slim = paths

    assert ("isa-stored", "WRLD.L") in _values(full)
    assert all(t != "WRLD.L" for _, t in _values(slim))
    assert {a["account_type"] for a in slim["accounts"]} == {"isa-stored", "SIPP"}
