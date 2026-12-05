"""Feed status records and the state shown for each data feed (#11621)."""

from datetime import date

import pytest
import requests

from backend.bots import runner
from backend.common import dividends, feed_status
from backend.common.data_feeds import FEEDS, disabled_reason, feed_state
from backend.common.feed_status import FeedRecord
from backend.config import config

FEED_BY_ID = {feed.id: feed for feed in FEEDS}
TODAY = date(2026, 3, 10)


def _http_error(status: int) -> requests.HTTPError:
    response = requests.Response()
    response.status_code = status
    return requests.HTTPError(f"HTTP {status}", response=response)


def test_record_survives_a_restart():
    feed_status.record_success("stooq")
    feed_status.reset_memory()

    assert feed_status.load_record("stooq").last_success is not None


def test_throttled_events_are_visible_and_written_on_flush():
    feed_status.record_success("stooq")
    feed_status.record_failure("stooq", "boom")
    assert feed_status.load_record("stooq").consecutive_failures == 1

    feed_status.flush()
    feed_status.reset_memory()

    record = feed_status.load_record("stooq")
    assert (record.consecutive_failures, record.last_error) == (1, "boom")
    assert record.last_success is not None


def test_failure_streak_accumulates_across_writes_and_success_ends_it():
    for _ in range(2):
        feed_status.record_failure("fx", "down")
        feed_status.flush()
        feed_status.reset_memory()
    assert feed_status.load_record("fx").consecutive_failures == 2

    feed_status.record_success("fx")
    feed_status.flush()

    assert feed_status.load_record("fx").consecutive_failures == 0


def test_repeated_writes_by_one_process_count_each_failure_once():
    for expected in range(1, 4):
        feed_status.record_failure("fx", "down")
        # Reading between writes must not feed the merged count back into memory.
        assert feed_status.load_record("fx").consecutive_failures == expected
        feed_status.flush()

    assert feed_status.load_record("fx").consecutive_failures == 3


@pytest.mark.parametrize(
    "stored", [{"last_success": "soon"}, {"last_attempt": 5}, {"consecutive_failures": "2"}, ["not", "a", "record"]]
)
def test_a_malformed_record_is_unavailable_and_the_next_event_replaces_it(stored):
    feed_status._storage("stooq").save(stored)

    with pytest.raises(feed_status.FeedStatusUnavailable):
        feed_status.load_record("stooq")

    feed_status.record_success("stooq")
    assert feed_status.load_record("stooq").last_success is not None


def test_a_bot_run_writes_the_events_it_left_in_memory(monkeypatch):
    def refresh():
        feed_status.record_success("yahoo-dividends")
        feed_status.record_failure("yahoo-dividends", "boom")  # throttled: held in memory
        raise RuntimeError("run failed")

    monkeypatch.setattr(dividends, "refresh_dividends", refresh)

    runner.execute("dividend-refresh", "manual")
    feed_status.reset_memory()

    assert feed_status.load_record("yahoo-dividends").last_error == "boom"


def test_a_failed_write_does_not_reach_the_fetch(monkeypatch, caplog):
    def broken(_feed_id):
        raise OSError("disk full")

    monkeypatch.setattr(feed_status, "_storage", broken)

    feed_status.record_success("boe")

    assert "Failed to save feed status boe" in caplog.text


@pytest.mark.parametrize(
    "error",
    [
        "GET https://www.alphavantage.co/query?function=X&apikey=SECRET123 failed",
        "Max retries exceeded with url: /query?symbol=A&apikey=SECRET123 (Caused by timeout)",
        "https://api.telegram.org/botSECRET123/sendMessage",
        "token=SECRET123 rejected",
        "refused value SECRET123",
    ],
)
def test_errors_never_keep_secrets(monkeypatch, error):
    monkeypatch.setenv("ALPHA_VANTAGE_KEY", "SECRET123")

    assert "SECRET123" not in feed_status.redact_error(RuntimeError(error))


@pytest.mark.parametrize(
    ("exc", "fault"),
    [
        (requests.ConnectionError("no route"), True),
        (requests.Timeout("slow"), True),
        (_http_error(503), True),
        (_http_error(429), True),
        (_http_error(404), False),
        (ValueError("No data returned for XYZ"), False),
    ],
)
def test_only_provider_faults_count(exc, fault):
    assert feed_status.is_provider_fault(exc) is fault


def test_state_is_failing_only_after_the_threshold(monkeypatch):
    monkeypatch.setattr(config, "offline_mode", False)
    feed = FEED_BY_ID["stooq"]
    healthy = FeedRecord(last_attempt="2026-03-10", last_success="2026-03-10", consecutive_failures=2)
    broken = FeedRecord(last_attempt="2026-03-10", last_success="2026-03-09", consecutive_failures=3)

    assert feed_state(feed, config, healthy, today=TODAY) == "ok"
    assert feed_state(feed, config, broken, today=TODAY) == "failing"


def test_stored_data_age_and_cooldown(monkeypatch):
    monkeypatch.setattr(config, "offline_mode", False)
    boe = FEED_BY_ID["boe"]

    assert feed_state(boe, config, FeedRecord(), today=TODAY) == "never_run"
    assert feed_state(boe, config, FeedRecord(), newest_data="2026-02-01", today=TODAY) == "stale"
    assert feed_state(boe, config, FeedRecord(), cooldown_seconds=5, today=TODAY) == "cooling_down"


def test_offline_disabled_and_unconfigured_are_not_failures(monkeypatch):
    broken = FeedRecord(last_attempt="2026-03-10", consecutive_failures=9)
    alpha = FEED_BY_ID["alphavantage-prices"]
    monkeypatch.setattr(config, "offline_mode", False)
    monkeypatch.setattr(config, "alpha_vantage_enabled", False)
    assert feed_state(alpha, config, broken) == "disabled"

    monkeypatch.setattr(config, "alpha_vantage_enabled", True)
    monkeypatch.setattr(config, "alpha_vantage_key", None)
    assert feed_state(alpha, config, broken) == "not_configured"

    monkeypatch.setattr(config, "offline_mode", True)
    assert disabled_reason(FEED_BY_ID["boe"], config) == "offline"


def test_a_feed_whose_last_success_is_old_is_stale(monkeypatch):
    monkeypatch.setattr(config, "offline_mode", False)
    record = FeedRecord(last_attempt="2026-03-01T00:00:00+00:00", last_success="2026-03-01T00:00:00+00:00")

    assert feed_state(FEED_BY_ID["yahoo-prices"], config, record, today=TODAY) == "stale"
