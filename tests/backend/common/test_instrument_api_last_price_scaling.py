"""``last_price_gbp`` must be in pounds for pence-override tickers (#11653)."""

import datetime as dt

import pandas as pd
import pytest

from backend.common import holding_utils, portfolio_utils
from backend.common import instrument_api as ia
from backend.timeseries.cache import cache_only


@pytest.fixture
def pence_line(monkeypatch):
    """A ``GBP``-tagged LSE line whose cached closes are in pence, 0.01 override."""

    def fake_load(sym, ex, start_date, end_date):
        return pd.DataFrame({"Date": [pd.Timestamp(end_date)], "Close": [1900.0]})

    monkeypatch.setattr(ia, "load_meta_timeseries_range", fake_load)
    monkeypatch.setattr(holding_utils, "get_scaling_override", lambda *_a: 0.01)
    monkeypatch.setattr(holding_utils, "get_instrument_meta", lambda _t: {"currency": "GBP"})
    monkeypatch.setattr(ia, "_resolve_full_ticker", lambda *_a: ("GSK", "L"))
    monkeypatch.setattr(ia, "get_security_meta", lambda _t: {})
    ia._price_and_changes.cache_clear()
    yield
    ia._price_and_changes.cache_clear()


def test_top_movers_last_price_is_in_pounds(pence_line, monkeypatch):
    monkeypatch.setattr(ia, "price_change_pct", lambda *_a: 1.5)

    movers = ia.top_movers(["GSK.L"], days=7)

    assert movers["gainers"][0]["last_price_gbp"] == pytest.approx(19.0)


def test_price_and_changes_without_snapshot_is_in_pounds(pence_line, monkeypatch):
    monkeypatch.setattr(portfolio_utils, "_PRICE_SNAPSHOT", {})

    result = ia._price_and_changes("GSK.L")

    assert result["last_price_gbp"] == pytest.approx(19.0)
    # Ratios of two equally unscaled closes are unaffected.
    assert result["change_7d_pct"] == pytest.approx(0.0)


def test_price_and_changes_does_not_rescale_snapshot_price(pence_line, monkeypatch):
    monkeypatch.setattr(portfolio_utils, "_PRICE_SNAPSHOT", {"GSK.L": {"last_price": 19.0}})

    assert ia._price_and_changes("GSK.L")["last_price_gbp"] == pytest.approx(19.0)


def test_gbp_close_is_memoized_apart_from_the_stored_close(pence_line, monkeypatch):
    loads = []
    load = ia.load_meta_timeseries_range

    def counting_load(*args, **kwargs):
        loads.append(args)
        return load(*args, **kwargs)

    monkeypatch.setattr(ia, "load_meta_timeseries_range", counting_load)
    day = dt.date(2024, 3, 1)
    ia._close_on_cache_only.cache_clear()

    with cache_only():
        assert ia._close_on("GSK", "L", day) == pytest.approx(1900.0)
        assert ia._gbp_close_on("GSK", "L", day) == pytest.approx(19.0)
        assert ia._gbp_close_on("GSK", "L", day) == pytest.approx(19.0)
    ia._close_on_cache_only.cache_clear()

    assert len(loads) == 2


def test_gbp_close_without_a_cached_row_is_none(monkeypatch):
    monkeypatch.setattr(ia, "load_meta_timeseries_range", lambda *_a, **_k: pd.DataFrame())

    assert ia._gbp_close_on("GSK", "L", dt.date(2024, 3, 1)) is None
