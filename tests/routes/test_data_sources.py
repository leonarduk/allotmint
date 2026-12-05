"""``GET /data-sources`` (#11621)."""

from datetime import date, datetime, timezone

import pandas as pd
import pytest
import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.auth import get_active_user
from backend.bots.runs import RunRecord, save_run
from backend.common import feed_status, prices
from backend.config import config
from backend.routes import data_sources
from backend.timeseries import boe_rates, fred_series
from backend.timeseries.fetch_stooq_timeseries import StooqRateLimitError, fetch_stooq_timeseries_range

SECRET = "SECRETKEY987"


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    monkeypatch.setattr(config, "offline_mode", False)
    monkeypatch.setattr(config, "timeseries_cache_base", str(tmp_path / "timeseries"))
    app = FastAPI()
    app.include_router(data_sources.router)
    app.dependency_overrides[get_active_user] = lambda: None
    return TestClient(app)


def _feeds(client):
    response = client.get("/data-sources")
    assert response.status_code == 200
    return {row["id"]: row for row in response.json()["feeds"]}


def test_lists_every_feed_without_calling_a_provider(client, monkeypatch):
    def no_network(*_args, **_kwargs):
        raise AssertionError("the page must not call a provider")

    monkeypatch.setattr(requests.Session, "request", no_network)

    feeds = _feeds(client)

    expected = {"yahoo-prices", "yahoo-quotes", "yahoo-dividends", "stooq", "alphavantage-prices", "ft", "fx"}
    expected |= {"boe", "fred", "news-alphavantage", "news-yahoo", "news-google"}
    expected |= {"morningstar", "justetf", "spdr", "trust-nav", "fundamentals", "brave-search"}
    expected |= {"moneyhub", "alpaca", "github-data-sync"}
    assert set(feeds) == expected
    assert feeds["boe"]["state"] == "never_run"
    assert feeds["moneyhub"]["last_success"] is None


def test_forced_rates_failure_shows_as_failing_while_prices_refresh(client, monkeypatch):
    def unreachable(*_args, **_kwargs):
        raise requests.ConnectionError("no route to host")

    monkeypatch.setattr(boe_rates, "fetch_boe_csv", unreachable)
    monkeypatch.setattr(fred_series, "fetch_fred_csv", unreachable)
    monkeypatch.setattr(prices, "refresh_fx_cache_for_tickers", lambda _tickers: None)

    prices._refresh_reference_data([])  # swallows both failures, as a price refresh does

    feeds = _feeds(client)
    for feed_id in ("boe", "fred"):
        assert feeds[feed_id]["state"] == "failing"
        assert feeds[feed_id]["last_failure"]
        assert "no route to host" in feeds[feed_id]["last_error"]


def test_stooq_daily_limit_shows_as_cooling_down(client, monkeypatch):
    limited = requests.Response()
    limited.status_code = 200
    limited._content = b"Exceeded the daily hits limit"
    monkeypatch.setattr("backend.timeseries.fetch_stooq_timeseries.STOOQ_DISABLED_UNTIL", date.min)
    monkeypatch.setattr("backend.timeseries.fetch_stooq_timeseries.is_valid_ticker", lambda *_args: True)
    monkeypatch.setattr(requests, "get", lambda *_args, **_kwargs: limited)

    with pytest.raises(StooqRateLimitError):
        fetch_stooq_timeseries_range("VOD", "L", date(2026, 1, 1), date(2026, 1, 2))

    row = _feeds(client)["stooq"]
    assert row["state"] == "cooling_down"
    assert row["cooldown_seconds"] > 0


def test_newest_stored_date_is_reported(client, monkeypatch):
    frame = pd.DataFrame({"Date": pd.to_datetime(["2020-01-02"])})
    monkeypatch.setattr(boe_rates, "load_boe_series", lambda _code: frame)

    row = _feeds(client)["boe"]

    assert (row["newest_data"], row["state"]) == ("2020-01-02", "stale")


def test_missing_key_and_secrets(client, monkeypatch):
    monkeypatch.setattr(config, "alpha_vantage_enabled", True)
    monkeypatch.setattr(config, "alpha_vantage_key", None)
    assert _feeds(client)["alphavantage-prices"]["state"] == "not_configured"

    monkeypatch.setattr(config, "alpha_vantage_key", SECRET)
    monkeypatch.setenv("ALLOTMINT_MCP_BRAVE_API_KEY", SECRET)
    monkeypatch.setenv("MONEYHUB_CLIENT_SECRET", SECRET)
    feed_status.record_failure("news-alphavantage", f"https://x.test/query?apikey={SECRET} refused {SECRET}")

    response = client.get("/data-sources")

    assert SECRET not in response.text
    assert "<url> refused <redacted>" in response.text


def test_unreadable_status_is_unknown_not_never_run(client, monkeypatch):
    def unreadable(_feed_id):
        raise feed_status.FeedStatusUnavailable("denied")

    monkeypatch.setattr(feed_status, "load_record", unreadable)

    assert _feeds(client)["stooq"]["state"] == "unknown"


def test_non_admin_is_refused(client, monkeypatch):
    monkeypatch.setattr(config, "app_env", "aws")
    monkeypatch.setenv("ADMIN_EMAILS", "admin@example.com")
    client.app.dependency_overrides[get_active_user] = lambda: "someone@example.com"

    assert client.get("/data-sources").status_code == 403


def test_the_last_bot_run_is_reported(client):
    started = datetime(2026, 1, 2, tzinfo=timezone.utc)
    save_run(RunRecord(id="run-1", bot_id="price-refresh", trigger="manual", status="ok", started_at=started))

    run = _feeds(client)["boe"]["last_bot_run"]

    assert (run["id"], run["status"]) == ("price-refresh", "ok")


def test_unreadable_data_and_run_history_do_not_break_the_page(client, monkeypatch):
    def unreadable(*_args, **_kwargs):
        raise OSError("denied")

    monkeypatch.setattr(boe_rates, "load_boe_series", unreadable)
    monkeypatch.setattr(data_sources, "list_runs", unreadable)

    row = _feeds(client)["boe"]

    assert (row["newest_data"], row["last_bot_run"]) == (None, None)
