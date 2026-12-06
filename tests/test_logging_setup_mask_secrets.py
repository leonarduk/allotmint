"""``backend.logging_setup.mask_secrets`` (leonarduk/allotmint-pro#1013).

The masking tables are ported from allotmint-pro's ``tests/mcp_server/test_run_log_tools.py``
so the backend helper can replace that tool's private regex without changing its output.
"""

from __future__ import annotations

import pytest

from backend.config import config
from backend.logging_setup import mask_secrets


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("api_key='abc", "api_key='***"),  # unterminated quote
        ("api_key='my secret value' end", "api_key='***' end"),
        ("GET /prices?token=abc123 failed", "GET /prices?token=*** failed"),
        ("https://x.test/c?a=1&access_token=abc&b=2 (timeout)", "https://x.test/c?a=1&access_token=***&b=2 (timeout)"),
        ("password: hunter2", "password: ***"),
        ("password='hunter2' x", "password='***' x"),
        ("Authorization: Basic dXNlcjpwYXNz rejected", "Authorization: Basic *** rejected"),
        ("Authorization: Bearer abc.def rejected", "Authorization: Bearer *** rejected"),
        ('{"Authorization": "Bearer abc.def"}', '{"Authorization": "Bearer ***"}'),
        ('ValueError: bad {"token": "abc123"}', 'ValueError: bad {"token": "***"}'),
        ("aws_secret_access_key=abc", "aws_secret_access_key=***"),
        ("access_token=abc", "access_token=***"),
        ("authorization_code=abc", "authorization_code=***"),
        ("API-KEY=abc", "API-KEY=***"),
        ("apikey=abc", "apikey=***"),
        ("db_passwd=abc", "db_passwd=***"),
        # A generic unquoted value may contain spaces, so it is masked to the next delimiter.
        ("api_key=abc123 failed to connect", "api_key=***"),
        ("Auth failed: password=hunter2 and more, retry", "Auth failed: password=***, retry"),
    ],
)
def test_secrets_are_masked(raw, expected):
    assert mask_secrets(raw) == expected


@pytest.mark.parametrize(
    "text",
    [
        "RuntimeError: token bucket exhausted",
        "Please complete the password reset flow",
        "token refresh failed",
        "secret rotation scheduled",
        "RuntimeError: tokenizer=bert failed",
        "secretary=bob rejected the request",
        "passwordless=true is not supported",
        "authorization header missing",
    ],
)
def test_benign_text_is_not_masked(text):
    assert mask_secrets(text) == text


def test_output_is_a_single_line():
    assert mask_secrets("first\r\nsecond, token=abc") == "firstsecond, token=***"
    # Newlines go before masking, so an unquoted value runs on into the next line and is masked with it.
    assert mask_secrets("token=abc\nmore") == "token=***"


def test_configured_telegram_token_is_redacted(monkeypatch):
    monkeypatch.setattr(config, "telegram_bot_token", "1234:ABCD", raising=False)
    assert mask_secrets("send failed for bot1234:ABCD") == "send failed for bot***"


@pytest.mark.parametrize("raw", ["api_key=abc", "Authorization: Bearer abc", "?token=abc&x=1", 'x {"secret": "s"}'])
def test_masking_is_idempotent(raw):
    once = mask_secrets(raw)
    assert mask_secrets(once) == once
