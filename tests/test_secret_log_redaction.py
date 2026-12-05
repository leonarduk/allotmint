"""Provider credentials carried in request URLs or echoed by providers never reach the logs."""

import logging
import traceback
from datetime import date

import pytest
import requests

import backend.routes.news as news
import backend.tasks.quotes as quotes
import backend.timeseries.fetch_alphavantage_timeseries as av
import backend.utils.telegram_utils as telegram_utils

FAKE_KEY = "FAKEKEY1234567890"
FAKE_TOKEN = "123456:FAKE-bot-token"


def _http_response(url, params=None, status=500, body=b"{}"):
    """A real ``requests.Response`` whose error message carries the full URL."""
    response = requests.Response()
    response.status_code = status
    response.reason = "Server Error"
    response.url = requests.Request("GET", url, params=params).prepare().url
    response._content = body
    return response


def _failing_get(kind):
    def fake_get(url, params=None, **_kwargs):
        if kind == "http":
            return _http_response(url, params)
        full_url = requests.Request("GET", url, params=params).prepare().url
        raise requests.ConnectionError(f"Max retries exceeded with url: {full_url}")

    return fake_get


def _formatted(excinfo):
    """What an unhandled exception looks like in a log, chained causes included."""
    return "".join(traceback.format_exception(excinfo.type, excinfo.value, excinfo.tb))


@pytest.fixture
def alpha_key(monkeypatch):
    monkeypatch.setattr(news.cfg, "alpha_vantage_key", FAKE_KEY)
    monkeypatch.setattr(news.cfg, "alpha_vantage_enabled", True)


@pytest.mark.parametrize("kind", ["http", "connection"])
def test_news_failure_log_omits_key(monkeypatch, caplog, alpha_key, kind):
    monkeypatch.setattr(news._ALPHA_QUOTA, "try_consume", lambda: True)
    monkeypatch.setattr(news.requests, "get", _failing_get(kind))
    monkeypatch.setattr(news, "fetch_news_yahoo", lambda _ticker: [])
    monkeypatch.setattr(news, "fetch_news_google", lambda _ticker: [])

    with caplog.at_level(logging.DEBUG):
        assert news._fetch_from_providers("IBM") == []

    assert "Failed to fetch news for IBM" in caplog.text
    assert FAKE_KEY not in caplog.text


def test_news_notice_log_omits_echoed_key(caplog, alpha_key):
    with caplog.at_level(logging.DEBUG):
        news._log_alpha_notice("IBM", {"Information": f"We have detected your API key as {FAKE_KEY}."})

    assert "AlphaVantage returned no news feed" in caplog.text
    assert FAKE_KEY not in caplog.text


@pytest.mark.parametrize("kind", ["http", "connection"])
def test_timeseries_failure_omits_key(monkeypatch, caplog, alpha_key, kind):
    monkeypatch.setattr(av.requests, "get", _failing_get(kind))
    monkeypatch.setattr(av, "is_valid_ticker", lambda *_: True)

    expected = requests.HTTPError if kind == "http" else requests.ConnectionError
    with caplog.at_level(logging.DEBUG), pytest.raises(expected) as excinfo:
        av.fetch_alphavantage_timeseries_range("IBM", "US", date(2024, 1, 1), date(2024, 1, 2), api_key=FAKE_KEY)

    assert "Failed to fetch Alpha Vantage data for IBM" in caplog.text
    assert FAKE_KEY not in caplog.text
    assert FAKE_KEY not in _formatted(excinfo)


def test_timeseries_echoed_key_omitted(monkeypatch, caplog, alpha_key):
    body = f'{{"Information": "We have detected your API key as {FAKE_KEY}. Daily rate limit reached."}}'
    monkeypatch.setattr(av.requests, "get", lambda url, **_: _http_response(url, status=200, body=body.encode()))
    monkeypatch.setattr(av, "is_valid_ticker", lambda *_: True)

    with caplog.at_level(logging.DEBUG), pytest.raises(av.AlphaVantageRateLimitError) as excinfo:
        av.fetch_alphavantage_timeseries_range("IBM", "US", date(2024, 1, 1), date(2024, 1, 2), api_key=FAKE_KEY)

    assert "Alpha Vantage raw response for IBM" in caplog.text
    assert FAKE_KEY not in caplog.text
    assert FAKE_KEY not in _formatted(excinfo)


@pytest.mark.parametrize("kind", ["http", "connection"])
def test_quote_exception_omits_key(monkeypatch, alpha_key, kind):
    """``lambda_handler`` lets this propagate, so the runtime logs the traceback."""
    monkeypatch.setattr(quotes.requests, "get", _failing_get(kind))

    expected = requests.HTTPError if kind == "http" else requests.ConnectionError
    with pytest.raises(expected) as excinfo:
        quotes.fetch_quote("IBM", api_key=FAKE_KEY)

    assert FAKE_KEY not in _formatted(excinfo)


@pytest.mark.parametrize("error_type", [requests.Timeout, requests.ConnectTimeout, requests.ReadTimeout])
def test_timeout_keeps_its_type(monkeypatch, alpha_key, error_type):
    def fake_get(url, params=None, **_kwargs):
        raise error_type(f"timed out: {requests.Request('GET', url, params=params).prepare().url}")

    monkeypatch.setattr(quotes.requests, "get", fake_get)

    with pytest.raises(error_type) as excinfo:
        quotes.fetch_quote("IBM", api_key=FAKE_KEY)

    assert type(excinfo.value) is error_type
    assert FAKE_KEY not in _formatted(excinfo)


def test_http_error_keeps_its_response(monkeypatch, alpha_key):
    monkeypatch.setattr(quotes.requests, "get", _failing_get("http"))

    with pytest.raises(requests.HTTPError) as excinfo:
        quotes.fetch_quote("IBM", api_key=FAKE_KEY)

    assert excinfo.value.response.status_code == 500


def test_timeseries_refusal_omits_explicit_key(monkeypatch, caplog):
    """A non-rate-limit notice echoing a key that is only passed as an argument."""
    monkeypatch.setattr(av.cfg, "alpha_vantage_key", None)
    body = f'{{"Error Message": "The key {FAKE_KEY} is not valid."}}'
    monkeypatch.setattr(av.requests, "get", lambda url, **_: _http_response(url, status=200, body=body.encode()))
    monkeypatch.setattr(av, "is_valid_ticker", lambda *_: True)

    with caplog.at_level(logging.DEBUG), pytest.raises(ValueError) as excinfo:
        av.fetch_alphavantage_timeseries_range("IBM", "US", date(2024, 1, 1), date(2024, 1, 2), api_key=FAKE_KEY)

    assert FAKE_KEY not in caplog.text
    assert FAKE_KEY not in _formatted(excinfo)


@pytest.mark.parametrize("kind", ["http", "connection"])
def test_telegram_failure_log_omits_token(monkeypatch, caplog, kind):
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils, "_NEXT_ALLOWED_TIME", 0)
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", FAKE_TOKEN, raising=False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C", raising=False)
    fail = _failing_get(kind)
    monkeypatch.setattr(telegram_utils.requests, "post", lambda url, **_: fail(url))

    with caplog.at_level(logging.DEBUG):
        telegram_utils.send_message("hi")

    assert "Error sending Telegram message" in caplog.text
    assert FAKE_TOKEN not in caplog.text
