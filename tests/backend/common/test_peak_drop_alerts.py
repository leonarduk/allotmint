"""Tests for fall-from-peak alerts (#11471)."""

from __future__ import annotations

import json
from datetime import date

import pandas as pd
import pytest

from backend.common import peak_drop_alerts as pda
from backend.common.user_config import InvalidUserConfigError, load_user_config, save_user_config

TODAY = date(2026, 11, 30)


def _frame(*rows):
    return pd.DataFrame([{"Date": pd.Timestamp(d), "Close": c} for d, c in rows])


def _portfolio(owner="alex", holdings=None):
    return {"owner": owner, "accounts": [{"account_type": "SIPP", "holdings": holdings or []}]}


def _holding(ticker, acquired, units=10):
    return {"ticker": ticker, "units": units, "acquired_date": acquired}


def test_peak_drop_measures_latest_close_against_the_highest():
    found = pda.peak_drop(_frame(("2026-10-01", 100), ("2026-10-12", 125), ("2026-11-27", 100)))
    assert found.peak == 125 and found.peak_date == date(2026, 10, 12)
    assert found.latest == 100
    assert found.drop_pct == pytest.approx(20.0)


def test_peak_drop_ignores_bad_closes_and_empty_frames():
    assert pda.peak_drop(pd.DataFrame()) is None
    assert pda.peak_drop(_frame(("2026-10-01", None), ("2026-10-02", 0))) is None
    found = pda.peak_drop(_frame(("2026-10-01", "bad"), ("2026-10-02", 50)))
    assert found.drop_pct == 0.0


def test_window_starts_at_the_first_purchase_but_no_more_than_three_years_back():
    seen = {}

    def load(symbol, exchange, start, end):
        seen[f"{symbol}.{exchange}"] = start
        return _frame(("2026-11-27", 10))

    holdings = [
        _holding("SGLN.L", "2026-10-12"),
        _holding("SGLN.L", "2026-08-01"),  # an earlier lot in another account starts the window
        _holding("OLD.L", "2001-01-01"),
        _holding("NODATE.L", None),
        _holding("CASH.GBP", "2026-01-01"),
    ]
    pda.owner_peak_drop_alerts(_portfolio(holdings=holdings), 10.0, TODAY, load)
    assert seen["SGLN.L"] == date(2026, 8, 1)
    assert seen["OLD.L"] == date(2023, 12, 1)
    assert seen["NODATE.L"] == date(2023, 12, 1)
    assert "CASH.GBP" not in seen


def test_alerts_only_at_or_beyond_the_threshold_with_a_stable_message():
    frames = {
        "DOWN.L": _frame(("2026-10-12", 100), ("2026-11-27", 85)),  # 15% off its peak
        "FLAT.L": _frame(("2026-10-12", 100), ("2026-11-27", 95)),  # 5%
    }

    def load(symbol, exchange, start, end):
        return frames[f"{symbol}.{exchange}"]

    holdings = [_holding("DOWN.L", "2026-09-01"), _holding("FLAT.L", "2026-09-01")]
    alerts = pda.owner_peak_drop_alerts(_portfolio(holdings=holdings), 10.0, TODAY, load, lambda t: "GBP")
    assert [a["ticker"] for a in alerts] == ["DOWN.L"]
    alert = alerts[0]
    assert alert["owner"] == "alex" and alert["kind"] == "peak_drop"
    assert alert["peak_date"] == "2026-10-12"
    assert alert["peak_price"] == 100 and alert["currency"] == "GBP"
    assert alert["change_pct"] == pytest.approx(-0.15)
    # The peak's price and date, but no current drop, so later refreshes of the same peak de-duplicate.
    assert alert["message"] == (
        "DOWN.L has fallen 10% or more from its peak of £100.00 on 2026-10-12 "
        "(its highest close since you bought it)"
    )


@pytest.mark.parametrize(
    "price, currency, shown",
    [
        (5368.0, "GBX", "5,368p"),
        (85.5, "GBX", "85.50p"),
        (126.08, "GBP", "£126.08"),
        (234.79, "USD", "$234.79"),
        (61.2, "EUR", "€61.20"),
        (7.05, "CAD", "7.05 CAD"),
        (12.0, None, "12.00"),
    ],
)
def test_peak_price_is_shown_in_the_instruments_quote_currency(price, currency, shown):
    assert pda.format_price(price, currency) == shown


def test_a_failing_series_does_not_stop_the_others():
    def load(symbol, exchange, start, end):
        if symbol == "BAD":
            raise RuntimeError("no data")
        return _frame(("2026-10-12", 100), ("2026-11-27", 50))

    holdings = [_holding("BAD.L", "2026-09-01"), _holding("OK.L", "2026-09-01")]
    alerts = pda.owner_peak_drop_alerts(_portfolio(holdings=holdings), 10.0, TODAY, load)
    assert [a["ticker"] for a in alerts] == ["OK.L"]


def test_check_publishes_only_for_owners_who_set_a_threshold(monkeypatch):
    thresholds = {"alex": 10.0, "joe": None}
    monkeypatch.setattr(pda, "_threshold", lambda owner: thresholds.get(owner))
    published = []
    monkeypatch.setattr("backend.common.alerts.publish_alert", published.append)

    def load(symbol, exchange, start, end):
        return _frame(("2026-10-12", 100), ("2026-11-27", 80))

    portfolios = [
        _portfolio("alex", [_holding("X.L", "2026-09-01")]),
        _portfolio("joe", [_holding("X.L", "2026-09-01")]),
    ]
    result = pda.check_peak_drop_alerts(portfolios, TODAY, load)
    assert [(a["owner"], a["ticker"]) for a in result] == [("alex", "X.L")]
    assert published == result


def test_same_peak_alerts_once_and_a_new_peak_alerts_again(monkeypatch):
    from backend.common import alerts as alert_store

    alert_store.clear_state()
    monkeypatch.setattr(alert_store, "_save_history", lambda: None)
    monkeypatch.setattr(alert_store, "_load_history", lambda: None)
    monkeypatch.setattr(pda, "_threshold", lambda owner: 10.0)
    frames = [_frame(("2026-10-12", 100), ("2026-11-27", 85)), _frame(("2026-10-12", 100), ("2026-11-28", 80))]
    portfolios = [_portfolio("alex", [_holding("X.L", "2026-09-01")])]
    for frame in frames:  # deeper fall from the same peak: one alert, not two
        pda.check_peak_drop_alerts(portfolios, TODAY, lambda *a, f=frame: f)
    assert len([a for a in alert_store.get_recent_alerts() if a.get("kind") == "peak_drop"]) == 1

    new_peak = _frame(("2026-11-20", 130), ("2026-11-29", 110))
    pda.check_peak_drop_alerts(portfolios, TODAY, lambda *a: new_peak)
    assert len([a for a in alert_store.get_recent_alerts() if a.get("kind") == "peak_drop"]) == 2
    alert_store.clear_state()


def test_threshold_reads_the_owner_setting_and_treats_zero_as_off(monkeypatch, tmp_path):
    from backend.common import user_config

    owner_dir = tmp_path / "alex"
    owner_dir.mkdir()
    monkeypatch.setattr(user_config, "load_user_config", lambda owner, root=None: load_user_config(owner, tmp_path))
    assert pda._threshold("alex") is None
    save_user_config("alex", {"peak_drop_alert_pct": 12.5}, tmp_path)
    assert pda._threshold("alex") == 12.5
    save_user_config("alex", {"peak_drop_alert_pct": 0}, tmp_path)
    assert pda._threshold("alex") is None
    assert json.loads((owner_dir / "settings.json").read_text())["peak_drop_alert_pct"] == 0


@pytest.mark.parametrize("value", [-1, 91, "10", True])
def test_save_rejects_an_invalid_peak_drop_setting(tmp_path, value):
    (tmp_path / "alex").mkdir()
    with pytest.raises(InvalidUserConfigError, match="peak_drop_alert_pct"):
        save_user_config("alex", {"peak_drop_alert_pct": value}, tmp_path)


def test_threshold_ignores_a_hand_edited_value_above_the_allowed_range(monkeypatch, tmp_path):
    from backend.common import user_config

    owner_dir = tmp_path / "alex"
    owner_dir.mkdir()
    (owner_dir / "settings.json").write_text(json.dumps({"peak_drop_alert_pct": 95}))
    monkeypatch.setattr(user_config, "load_user_config", lambda owner, root=None: load_user_config(owner, tmp_path))
    assert pda._threshold("alex") is None


def test_one_failing_publish_does_not_suppress_the_other_alerts(monkeypatch):
    monkeypatch.setattr(pda, "_threshold", lambda owner: 10.0)

    def publish(alert):
        if alert["ticker"] == "A.L":
            raise RuntimeError("store unavailable")

    monkeypatch.setattr("backend.common.alerts.publish_alert", publish)
    portfolios = [_portfolio("alex", [_holding("A.L", "2026-09-01"), _holding("B.L", "2026-09-01")])]
    result = pda.check_peak_drop_alerts(portfolios, TODAY, lambda *a: _frame(("2026-10-12", 100), ("2026-11-27", 50)))
    assert [a["ticker"] for a in result] == ["B.L"]


def test_an_undated_lot_keeps_the_full_window_even_beside_a_dated_one():
    seen = {}

    def load(symbol, exchange, start, end):
        seen[f"{symbol}.{exchange}"] = start
        return _frame(("2026-11-27", 10))

    for order in ([None, "2026-10-01"], ["2026-10-01", None]):  # either account order
        seen.clear()
        holdings = [_holding("X.L", order[0]), _holding("X.L", order[1])]
        pda.owner_peak_drop_alerts(_portfolio(holdings=holdings), 10.0, TODAY, load, lambda t: None)
        assert seen["X.L"] == date(2023, 12, 1)


def test_peak_drop_copes_with_duplicate_index_labels():
    frame = _frame(("2026-10-01", 100), ("2026-10-12", 125), ("2026-11-27", 100))
    frame.index = [0, 0, 0]  # e.g. concatenated series
    found = pda.peak_drop(frame)
    assert found.peak == 125 and found.peak_date == date(2026, 10, 12)
    assert found.drop_pct == pytest.approx(20.0)


def test_peak_drop_rejects_a_non_finite_close():
    assert pda.peak_drop(_frame(("2026-10-01", float("inf")), ("2026-11-27", 100))) is None


def test_zero_unit_holdings_and_malformed_dates_are_handled():
    seen = {}

    def load(symbol, exchange, start, end):
        seen[f"{symbol}.{exchange}"] = start
        return _frame(("2026-11-27", 10))

    holdings = [_holding("SOLD.L", "2026-10-01", units=0), _holding("BADDATE.L", "2026-13-01")]
    pda.owner_peak_drop_alerts(_portfolio(holdings=holdings), 10.0, TODAY, load, lambda t: None)
    assert "SOLD.L" not in seen  # no units held: not checked
    assert seen["BADDATE.L"] == date(2023, 12, 1)  # unreadable date: the full look-back


def test_check_uses_the_live_portfolios_and_price_loader_by_default(monkeypatch):
    import backend.common.portfolio_loader as loader
    import backend.timeseries.cache as cache

    monkeypatch.setattr(loader, "list_portfolios", lambda: [_portfolio("alex", [_holding("X.L", "2026-09-01")])])
    monkeypatch.setattr(cache, "load_meta_timeseries_range", lambda *a: _frame(("2026-10-12", 100), ("2026-11-27", 70)))
    monkeypatch.setattr(pda, "_threshold", lambda owner: 10.0)
    monkeypatch.setattr(pda, "_instrument_currency", lambda ticker: "GBP")
    monkeypatch.setattr("backend.common.alerts.publish_alert", lambda alert: None)
    [alert] = pda.check_peak_drop_alerts(today=TODAY)
    assert alert["ticker"] == "X.L" and alert["peak_price"] == 100


def test_currency_lookup_uses_the_full_ticker_and_reaches_the_alert_message(monkeypatch):
    import backend.common.instruments as instruments

    looked_up = []

    def fake_meta(ticker):
        looked_up.append(ticker)
        # Keyed like the real store (exchange/symbol): only the full ticker resolves.
        return {"currency": "GBX"} if ticker == "SGLN.L" else {}

    monkeypatch.setattr(instruments, "get_instrument_meta", fake_meta)
    frame = _frame(("2026-10-12", 5368), ("2026-11-27", 4000))
    holdings = [_holding("SGLN.L", "2026-09-01")]
    [alert] = pda.owner_peak_drop_alerts(_portfolio(holdings=holdings), 10.0, TODAY, lambda *a: frame)
    assert looked_up == ["SGLN.L"]
    assert alert["currency"] == "GBX"
    assert "peak of 5,368p on 2026-10-12" in alert["message"]
    # The split symbol would miss the metadata and drop the currency.
    assert pda._instrument_currency("SGLN") is None
