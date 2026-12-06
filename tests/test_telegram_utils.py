import logging
from types import SimpleNamespace
from unittest.mock import patch

import requests

import backend.utils.telegram_utils as telegram_utils
from backend.config import reload_config


def test_send_message_requires_config(monkeypatch, caplog):
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", None, raising=False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", None, raising=False)
    # should log missing config and return
    with caplog.at_level(logging.DEBUG):
        telegram_utils.send_message("hi")
    assert "Missing Telegram configuration: token, chat_id" in caplog.text


def test_handler_avoids_lazy_config_reload(monkeypatch):
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", None, raising=False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", None, raising=False)

    monkeypatch.setattr(
        telegram_utils.config,
        "load_config",
        lambda: (_ for _ in ()).throw(AssertionError("load_config should not be called")),
    )

    handler = telegram_utils.TelegramLogHandler()
    logger = logging.getLogger("telegram-util-no-reload-test")
    logger.addHandler(handler)
    try:
        logger.error("invalid config after reload")
    finally:
        logger.removeHandler(handler)


def test_log_handler_without_config(monkeypatch):
    """Logging via ``TelegramLogHandler`` should not raise without credentials."""
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", None, raising=False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", None, raising=False)

    handler = telegram_utils.TelegramLogHandler()
    logger = logging.getLogger("telegram-util-test")
    logger.addHandler(handler)
    try:
        with patch(
            "backend.utils.telegram_utils.requests.post",
            side_effect=AssertionError("requests.post should not be called"),
        ):
            logger.error("oops")
    finally:
        logger.removeHandler(handler)


def test_send_message_success(monkeypatch):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")
    monkeypatch.setattr(telegram_utils.time, "sleep", lambda s: None)

    def fake_post(url, data, timeout):
        assert url == "https://api.telegram.org/botT/sendMessage"
        assert data == {"chat_id": "C", "text": "ok"}
        assert timeout == 5
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

    with patch("backend.utils.telegram_utils.requests.post", fake_post):
        telegram_utils.send_message("ok")


def test_deduplicates_messages_within_ttl(monkeypatch):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")
    monkeypatch.setattr(telegram_utils.time, "time", lambda: 1000.0)
    monkeypatch.setattr(telegram_utils.time, "sleep", lambda s: None)

    calls = []

    def fake_post(url, data, timeout):
        calls.append(1)
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

    with patch("backend.utils.telegram_utils.requests.post", fake_post):
        telegram_utils.send_message("dup")
        telegram_utils.send_message("dup")

    assert len(calls) == 1


def test_sends_messages_after_ttl(monkeypatch):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")

    # Use a state-based function rather than an exhaustible iterator so that
    # background threads from the `limits` library (which also call time.time
    # via the same global patch) cannot raise StopIteration in a daemon thread
    # and corrupt a later test's result.
    call_count = [0]

    def fake_time() -> float:
        call_count[0] += 1
        if call_count[0] <= 3:
            return 1000.0
        return 1000.0 + telegram_utils.MESSAGE_TTL_SECONDS + 1

    monkeypatch.setattr(telegram_utils.time, "time", fake_time)
    monkeypatch.setattr(telegram_utils.time, "sleep", lambda s: None)

    calls = []

    def fake_post(url, data, timeout):
        calls.append(1)
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None)

    with patch("backend.utils.telegram_utils.requests.post", fake_post):
        telegram_utils.send_message("hi")
        telegram_utils.send_message("hi")

    assert len(calls) == 2


def test_handles_http_429(monkeypatch, caplog):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")

    responses = iter(
        [
            SimpleNamespace(status_code=429, headers={}, raise_for_status=lambda: None),
            SimpleNamespace(status_code=200, headers={}, raise_for_status=lambda: None),
        ]
    )

    calls = []

    def fake_post(url, data, timeout):
        calls.append(1)
        return next(responses)

    monkeypatch.setattr(telegram_utils.time, "sleep", lambda s: None)

    with (
        patch("backend.utils.telegram_utils.requests.post", fake_post),
        caplog.at_level(logging.WARNING),
    ):
        telegram_utils.send_message("rate")

    assert len(calls) == 2
    assert any("rate limit" in r.message.lower() for r in caplog.records)


def test_uses_retry_after_header(monkeypatch):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")

    start = 1000.0
    current = [start]
    sleeps = []

    def fake_time():
        return current[0]

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        current[0] += seconds

    responses = iter(
        [
            SimpleNamespace(
                status_code=429,
                headers={"Retry-After": "5"},
                raise_for_status=lambda: None,
            ),
            SimpleNamespace(status_code=200, headers={}, raise_for_status=lambda: None),
        ]
    )

    def fake_post(url, data, timeout):
        return next(responses)

    monkeypatch.setattr(telegram_utils.time, "time", fake_time)
    monkeypatch.setattr(telegram_utils.time, "sleep", fake_sleep)

    with patch("backend.utils.telegram_utils.requests.post", fake_post):
        telegram_utils.send_message("rate")

    assert sleeps == [5]
    assert telegram_utils._NEXT_ALLOWED_TIME == start + 5 + telegram_utils.RATE_LIMIT_SECONDS


def test_handles_timeout(monkeypatch, caplog):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    # A single-letter token like "T" collides with "Timeout"/"Telegram" in the
    # log message once RedactTokenFilter is actually wired onto handlers
    # (see backend/logging_setup.py:_attach_redact_token_filter), corrupting
    # the very substring this test asserts on.
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "TESTTOKEN123")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")

    def fake_post(url, data, timeout):
        raise telegram_utils.req_exc.Timeout()

    with (
        patch("backend.utils.telegram_utils.requests.post", fake_post),
        caplog.at_level(logging.WARNING),
    ):
        telegram_utils.send_message("timeout")

    assert any("timeout" in r.message.lower() for r in caplog.records)


def test_redacts_token_from_errors(monkeypatch, caplog):
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    token = "SECRET"
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", token)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")
    telegram_utils.logger.addFilter(telegram_utils.RedactTokenFilter())

    def fake_post(url, data, timeout):
        raise requests.RequestException(f"boom {url}")

    with patch("backend.utils.telegram_utils.requests.post", fake_post):
        with caplog.at_level(logging.WARNING):
            telegram_utils.send_message("hi")

    assert token not in caplog.text
    assert "***" in caplog.text


def test_redact_token(monkeypatch):
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "XYZ")
    assert telegram_utils.redact_token("use XYZ now") == "use *** now"


def test_send_message_offline(monkeypatch, caplog):
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", True)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")
    with patch("backend.utils.telegram_utils.requests.post") as post:
        telegram_utils.send_message("hi")
    assert not post.called


def test_rate_limit_sleep(monkeypatch):
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")
    telegram_utils._NEXT_ALLOWED_TIME = 10
    sleeps = []

    monkeypatch.setattr(telegram_utils.time, "time", lambda: 0)
    monkeypatch.setattr(telegram_utils.time, "sleep", lambda s: sleeps.append(s))

    def fake_post(url, data, timeout):
        return SimpleNamespace(status_code=200, headers={}, raise_for_status=lambda: None)

    with patch("backend.utils.telegram_utils.requests.post", fake_post):
        telegram_utils.send_message("hi")

    assert sleeps and sleeps[0] == 10


def test_invalid_retry_after(monkeypatch):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")
    sleeps = []
    monkeypatch.setattr(telegram_utils.time, "sleep", lambda s: sleeps.append(s))

    responses = iter(
        [
            SimpleNamespace(status_code=429, headers={"Retry-After": "bad"}, raise_for_status=lambda: None),
            SimpleNamespace(status_code=200, headers={}, raise_for_status=lambda: None),
        ]
    )

    with patch("backend.utils.telegram_utils.requests.post", lambda *a, **k: next(responses)):
        telegram_utils.send_message("hi")

    assert sleeps  # retry occurred


def test_raise_for_status(monkeypatch, caplog):
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "T")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")

    def fake_post(url, data, timeout):
        def boom():
            raise requests.RequestException("boom")

        return SimpleNamespace(status_code=400, headers={}, raise_for_status=boom)

    with (
        patch("backend.utils.telegram_utils.requests.post", fake_post),
        caplog.at_level(logging.WARNING),
    ):
        telegram_utils.send_message("hi")


def test_send_message_skips_gracefully_when_env_vars_absent(monkeypatch, caplog):
    """send_message must not make any HTTP call when TELEGRAM_BOT_TOKEN is unset.

    This is an end-to-end regression guard: it loads credentials via the real
    config/env-var path (reload_config → os.getenv) rather than monkeypatching
    the config object directly, confirming that telegram_utils.py never uses a
    hardcoded fallback token.
    """
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.delenv("TELEGRAM_BOT_TOKEN", raising=False)
    monkeypatch.delenv("TELEGRAM_CHAT_ID", raising=False)
    # Reload config so the module picks up the cleared env vars.
    cfg = reload_config()
    monkeypatch.setattr(telegram_utils.config, "config", cfg)

    with (
        patch(
            "backend.utils.telegram_utils.requests.post",
            side_effect=AssertionError("requests.post must not be called without credentials"),
        ),
        caplog.at_level(logging.DEBUG),
    ):
        telegram_utils.send_message("should not be sent")

    assert "Missing Telegram configuration" in caplog.text


def _configured(monkeypatch, *, offline: bool = False) -> None:
    telegram_utils.RECENT_MESSAGES.clear()
    telegram_utils._NEXT_ALLOWED_TIME = 0
    monkeypatch.setattr(telegram_utils.config.config, "offline_mode", offline)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", "TESTTOKEN123")
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C")
    monkeypatch.setattr(telegram_utils.time, "sleep", lambda s: None)


def test_deliver_message_says_why_nothing_was_sent(monkeypatch):
    """Each way a message is skipped has its own reason (#11625)."""
    telegram_utils.RECENT_MESSAGES.clear()
    monkeypatch.setattr(telegram_utils.config.config, "telegram_bot_token", None, raising=False)
    monkeypatch.setattr(telegram_utils.config.config, "telegram_chat_id", "C", raising=False)
    assert telegram_utils.deliver_message("hi") == telegram_utils.NOT_CONFIGURED

    _configured(monkeypatch, offline=True)
    assert telegram_utils.deliver_message("hi") == telegram_utils.OFFLINE

    _configured(monkeypatch)
    ok = SimpleNamespace(status_code=200, raise_for_status=lambda: None)
    with patch("backend.utils.telegram_utils.requests.post", lambda url, data, timeout: ok):
        assert telegram_utils.deliver_message("once") is None
        assert telegram_utils.deliver_message("once") == telegram_utils.DUPLICATE


def test_deliver_message_reports_failed_requests(monkeypatch):
    _configured(monkeypatch)

    def timeout(url, data, timeout):
        raise telegram_utils.req_exc.Timeout()

    def refused(url, data, timeout):
        raise telegram_utils.req_exc.ConnectionError("refused")

    def server_error(url, data, timeout):
        def fail():
            raise telegram_utils.req_exc.HTTPError("500")

        return SimpleNamespace(status_code=500, raise_for_status=fail)

    def always_429(url, data, timeout):
        return SimpleNamespace(status_code=429, headers={"Retry-After": "0"})

    for fake, reason in [
        (timeout, telegram_utils.TIMEOUT),
        (refused, telegram_utils.REQUEST_FAILED),
        (server_error, telegram_utils.REQUEST_FAILED),
        (always_429, telegram_utils.RATE_LIMITED),
    ]:
        telegram_utils.RECENT_MESSAGES.clear()
        with patch("backend.utils.telegram_utils.requests.post", fake):
            assert telegram_utils.deliver_message(f"msg-{reason}") == reason
