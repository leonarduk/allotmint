"""Portfolio fall-from-high alerts, once per high (#12080)."""

from __future__ import annotations

import pytest

from backend.common import alert_trigger_store as store
from backend.common import alerts as common_alerts
from backend.common import portfolio_drawdown_alerts as pdd


@pytest.fixture
def published(monkeypatch):
    sent: list[dict] = []
    monkeypatch.setattr(common_alerts, "publish_alert", sent.append)
    return sent


def _history(*values: float, start_day: int = 1) -> list[dict]:
    return [{"date": f"2026-11-{start_day + i:02d}", "value": v} for i, v in enumerate(values)]


def _performance(histories: dict[str, list[dict]]):
    calls: list[tuple[str, int]] = []

    def performance(owner, days):
        calls.append((owner, days))
        return {"history": histories[owner]}

    performance.calls = calls  # type: ignore[attr-defined]
    return performance


def _owner(owner: str, email: str | None = None) -> dict:
    return {"owner": owner, "person": {"email": email} if email else {}}


def test_fall_from_high_measures_the_latest_value_against_the_highest():
    fall = pdd.fall_from_high(_history(100, 125, 110, 100))
    assert (fall.peak_date, fall.peak_value, fall.latest_value) == ("2026-11-02", 125, 100)
    assert fall.drop == pytest.approx(0.2)


def test_fall_from_high_skips_unusable_points():
    assert pdd.fall_from_high([]) is None
    assert pdd.fall_from_high([{"date": "2026-11-01", "value": None}, {"value": 5}]) is None
    fall = pdd.fall_from_high([{"date": "2026-11-01", "value": float("nan")}, {"date": "2026-11-02", "value": 50}])
    assert fall.drop == 0.0


def test_nobody_with_it_on_skips_loading_portfolios(published):
    class Untouchable:
        def __iter__(self):
            raise AssertionError("portfolios loaded with the alert off for everyone")

    assert pdd.check_portfolio_drawdown_alerts(Untouchable(), _performance({})) == []


def test_unreadable_settings_change_nothing_so_a_later_run_does_not_repeat_the_alert(tmp_path, published):
    """A settings read that fails reads as "nobody has it on": no check runs and the last high is kept."""
    remembered = {"alice": {"peak_date": "2026-11-02", "threshold": 0.1}}
    store.save_state(pdd.SECTION, remembered)
    settings_file = tmp_path / "alerts" / "alert_triggers.json"
    settings_file.parent.mkdir(parents=True, exist_ok=True)
    settings_file.write_text("{not json")

    performance = _performance({})
    assert pdd.check_portfolio_drawdown_alerts([_owner("alice")], performance) == []
    assert performance.calls == []
    assert published == []
    assert store.load_state(pdd.SECTION) == remembered


def test_a_settings_store_that_raises_fails_the_check_and_keeps_the_last_high(monkeypatch, published):
    """The error reaches the price refresh, which logs it (prices._run_alert_checks); nothing is rewritten."""
    remembered = {"alice": {"peak_date": "2026-11-02", "threshold": 0.1}}
    store.save_state(pdd.SECTION, remembered)

    def unavailable():
        raise RuntimeError("settings store unavailable")

    monkeypatch.setattr(store, "load_settings", unavailable)
    with pytest.raises(RuntimeError):
        pdd.check_portfolio_drawdown_alerts([_owner("alice")], _performance({}))
    assert published == []
    assert store.load_state(pdd.SECTION) == remembered


def test_a_fall_past_the_threshold_is_reported_once_per_high(published):
    store.set_drawdown_threshold("alice@example.com", 0.1)
    owners = [_owner("alice", "alice@example.com")]
    falling = _performance({"alice": _history(100, 120, 105)})

    [alert] = pdd.check_portfolio_drawdown_alerts(owners, falling)
    assert falling.calls == [("alice", pdd.WINDOW_DAYS)]
    assert alert["owner"] == "alice" and "alice" not in alert["message"]
    assert alert["message"] == (
        "Portfolio value is 10% or more below its 12-month high on 2026-11-02 "
        "(down 12.5%, today's holdings at each day's closing prices)"
    )
    # Still down the next day, and partly recovered then down again: same high, no new alert.
    assert pdd.check_portfolio_drawdown_alerts(owners, _performance({"alice": _history(100, 120, 105, 100)})) == []
    assert pdd.check_portfolio_drawdown_alerts(owners, _performance({"alice": _history(100, 120, 118, 104)})) == []
    # A new high followed by a new fall is a new alert.
    [again] = pdd.check_portfolio_drawdown_alerts(owners, _performance({"alice": _history(100, 120, 130, 110)}))
    assert again["peak_date"] == "2026-11-03"
    assert len(published) == 2


def test_a_fall_short_of_the_threshold_is_not_reported(published):
    store.set_drawdown_threshold("alice", 0.15)
    assert (
        pdd.check_portfolio_drawdown_alerts([_owner("alice")], _performance({"alice": _history(100, 120, 105)})) == []
    )


def test_a_new_threshold_reports_a_fall_already_under_way(published):
    store.set_drawdown_threshold("alice", 0.1)
    performance = _performance({"alice": _history(100, 120, 100)})
    pdd.check_portfolio_drawdown_alerts([_owner("alice")], performance)
    store.set_drawdown_threshold("alice", 0.15)
    pdd.check_portfolio_drawdown_alerts([_owner("alice")], performance)
    assert [a["threshold"] for a in published] == [0.1, 0.15]


def test_turning_it_off_forgets_the_last_high(published):
    store.set_drawdown_threshold("alice", 0.1)
    performance = _performance({"alice": _history(100, 120, 100)})
    pdd.check_portfolio_drawdown_alerts([_owner("alice"), _owner("bob")], performance)
    store.set_drawdown_threshold("alice", None)
    store.set_drawdown_threshold("bob", 0.5)  # someone still has it on, so the check runs
    pdd.check_portfolio_drawdown_alerts([_owner("alice"), _owner("bob")], _performance({"bob": _history(10)}))
    assert store.load_state(pdd.SECTION) == {}
    store.set_drawdown_threshold("alice", 0.1)
    pdd.check_portfolio_drawdown_alerts([_owner("alice")], performance)
    assert len(published) == 2


def test_an_entry_under_the_owners_email_wins_over_one_under_its_id(published):
    store.set_drawdown_threshold("alice", 0.1)
    store.set_drawdown_threshold("alice@example.com", None)  # turned off by the signed-in identity
    store.set_drawdown_threshold("someone-else", 0.1)
    performance = _performance({"alice": _history(100, 120, 90)})
    assert pdd.check_portfolio_drawdown_alerts([_owner("alice", "alice@example.com")], performance) == []


def test_one_owners_missing_prices_do_not_stop_the_others(published):
    store.set_drawdown_threshold("alice", 0.1)
    store.set_drawdown_threshold("bob", 0.1)

    def performance(owner, days):
        if owner == "alice":
            raise FileNotFoundError("no timeseries")
        return {"history": _history(100, 120, 100)}

    result = pdd.check_portfolio_drawdown_alerts([_owner("alice"), _owner("bob")], performance)
    assert [a["owner"] for a in result] == ["bob"]


def test_a_failed_publish_is_retried_next_refresh(monkeypatch, published):
    store.set_drawdown_threshold("alice", 0.1)
    performance = _performance({"alice": _history(100, 120, 100)})

    def fail(alert):
        raise RuntimeError("store unavailable")

    monkeypatch.setattr(common_alerts, "publish_alert", fail)
    assert pdd.check_portfolio_drawdown_alerts([_owner("alice")], performance) == []
    monkeypatch.setattr(common_alerts, "publish_alert", published.append)
    assert len(pdd.check_portfolio_drawdown_alerts([_owner("alice")], performance)) == 1


@pytest.mark.parametrize(("value", "expected"), [(0.15, 0.15), (0, None), (0.95, None), (None, None), (True, None)])
def test_clean_drawdown_threshold(value, expected):
    assert store.clean_drawdown_threshold(value) == expected
