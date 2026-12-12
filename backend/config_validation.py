"""Type and range checks for values being written to ``config.yaml`` (#11623).

Only values a save actually *changes* are checked. Loading stays as tolerant as
it was, so an existing file with an odd value still starts the backend and still
lets unrelated settings be saved.
"""

from __future__ import annotations

import math
from datetime import date
from typing import Any, Callable, Dict, Mapping

from limits import parse_many

from backend.config import (
    CHAT_PROVIDERS,
    ConfigValidationError,
    _parse_hh_mm,
    _parse_non_negative,
    _parse_optional_positive_int,
    _parse_positive_int,
)
from backend.utils.yaml_edit import same_value


class ConfigFieldError(ConfigValidationError):
    """A value that cannot be saved; ``field`` is the (dotted) setting name."""

    def __init__(self, field: str, reason: str) -> None:
        super().__init__(f"{field}: {reason}")
        self.field = field
        self.reason = reason


Rule = Callable[[str, Any], None]

# Top-level headings in config.yaml that only group other settings.
SECTION_NAMES = frozenset({"paths", "auth", "server", "market_data", "trading", "ui", "mcp"})


def _fail(field: str, expected: str, value: Any) -> None:
    raise ConfigFieldError(field, f"must be {expected}, got {value!r}")


def _optional(rule: Rule) -> Rule:
    def check(field: str, value: Any) -> None:
        if value is not None:
            rule(field, value)

    return check


def _boolean(field: str, value: Any) -> None:
    if not isinstance(value, bool):
        _fail(field, "true or false", value)


def _text(field: str, value: Any) -> None:
    if not isinstance(value, str):
        _fail(field, "text", value)


def _text_or_int(field: str, value: Any) -> None:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        _fail(field, "text or a whole number", value)


def _one_of(*allowed: str) -> Rule:
    def check(field: str, value: Any) -> None:
        if value not in allowed:
            _fail(field, f"one of {', '.join(allowed)}", value)

    return check


def _integer(minimum: int, maximum: int | None = None) -> Rule:
    expected = f"a whole number of at least {minimum}"
    if maximum is not None:
        expected = f"a whole number from {minimum} to {maximum}"

    def check(field: str, value: Any) -> None:
        is_int = isinstance(value, int) and not isinstance(value, bool)
        if not is_int or value < minimum or (maximum is not None and value > maximum):
            _fail(field, expected, value)

    return check


def _number(accepts: Callable[[float], bool], expected: str) -> Rule:
    def check(field: str, value: Any) -> None:
        is_number = isinstance(value, (int, float)) and not isinstance(value, bool)
        if not is_number or not math.isfinite(value) or not accepts(value):
            _fail(field, expected, value)

    return check


_ANY_NUMBER = _number(lambda _: True, "a number")
_NON_NEGATIVE = _number(lambda n: n >= 0, "a number of at least 0")
_POSITIVE = _number(lambda n: n > 0, "a number greater than 0")
_PERCENT_POINT = _number(lambda n: 0 <= n <= 100, "a number from 0 to 100")


def _rate_limit(field: str, value: Any) -> None:
    try:
        parse_many(value if isinstance(value, str) else "")
    except ValueError:
        _fail(field, "a rate limit such as 5/minute", value)


def _text_list(field: str, value: Any) -> None:
    is_list = isinstance(value, list) and all(isinstance(item, str) for item in value)
    if not (isinstance(value, str) or is_list):
        _fail(field, "a list of text values or comma-separated text", value)


def _iso_date(field: str, value: Any) -> None:
    if isinstance(value, date) or value == "":
        return
    try:
        date.fromisoformat(value)
    except (TypeError, ValueError):
        _fail(field, "a date as YYYY-MM-DD", value)


def _existing_parser(parser: Callable[..., Any], expected: str, **kwargs: Any) -> Rule:
    """Reuse a loader parser, reporting a rejected value like the other rules."""

    def check(field: str, value: Any) -> None:
        try:
            parser(value, key=field, **kwargs)
        except ConfigValidationError as exc:
            raise ConfigFieldError(field, f"must be {expected}, got {value!r}") from exc

    return check


def _mapping(field: str, value: Any) -> None:
    if not isinstance(value, dict):
        _fail(field, "a group of named settings", value)


def _settings_group(rules: Mapping[str, Rule]) -> Callable[[str, Any, Any], None]:
    """Check each changed entry of a mapping setting such as ``trading_agent``."""

    def check(field: str, value: Any, stored: Any) -> None:
        _mapping(field, value)
        before = stored if isinstance(stored, dict) else {}
        for name, item in value.items():
            if name in before and same_value(before[name], item):
                continue
            if name not in rules:
                raise ConfigFieldError(f"{field}.{name}", "is not a known setting")
            rules[name](f"{field}.{name}", item)

    return check


TRADING_AGENT_RULES: Dict[str, Rule] = {
    "rsi_buy": _PERCENT_POINT,
    "rsi_sell": _PERCENT_POINT,
    "rsi_window": _integer(1),
    "ma_short_window": _integer(1),
    "ma_long_window": _integer(1),
    "pe_max": _optional(_ANY_NUMBER),
    "de_max": _optional(_ANY_NUMBER),
    "min_sharpe": _optional(_ANY_NUMBER),
    "max_volatility": _optional(_NON_NEGATIVE),
    "require_pro_checks": _boolean,
}

# ``None`` is allowed throughout: the loader keeps the default for it.
TREND_WATCH_RULES: Dict[str, Rule] = {
    name: _optional(rule)
    for name, rule in {
        "min_signals": _integer(1),
        "min_new_signals": _integer(0),
        "new_lookback_days": _integer(1),
        "memory_runs": _integer(0),
        "sma_slope_days": _integer(1),
        "rs_low_days": _integer(1),
        "swing_days": _integer(1),
        "market_move_tolerance": _NON_NEGATIVE,
        "max_investigated": _integer(0),
        "max_tool_calls": _integer(0),
    }.items()
}

GROUP_RULES = {
    "trading_agent": _settings_group(TRADING_AGENT_RULES),
    "trend_watch": _settings_group(TREND_WATCH_RULES),
}

# Entries of these mappings are validated by the loader itself.
MAPPING_SETTINGS = frozenset({"tabs", "cors", "mcp_tools", "mcp_toolsets"})

_OPTIONAL_BOOLEANS = (
    "reload",
    "skip_snapshot_warm",
    "selenium_headless",
    "offline_mode",
    "disable_auth",
    "relative_view_enabled",
    "alpha_vantage_enabled",
    "enforce_owner_access",
    "demo_link_enabled",
    "enable_family_mvp",
    "enable_compliance_workflows",
    "enable_advanced_analytics",
    "enable_reporting_extended",
    "enable_data_quality_admin",
    "nav_refresh_enabled",
)
_OPTIONAL_TEXTS = (
    "ai_model",
    "sns_topic_arn",
    "telegram_bot_token",
    "portfolio_xml_path",
    "transactions_output_root",
    "log_config",
    "log_format",
    "ft_url_template",
    "selenium_user_agent",
    "google_client_id",
    "local_login_email",
    "demo_identity",
    "smoke_identity",
    "demo_link_owner",
    "timeseries_cache_base",
    "fx_proxy_url",
    "default_sector_region",
    "alpha_vantage_key",
    "yahoo_news_endpoint",
    "yahoo_news_key",
    "google_news_endpoint",
    "google_news_key",
    "repo_root",
    "data_root",
    "accounts_root",
    "prices_json",
    "audit_dir",
    "report_benchmark",
    "base_currency",
    "cors_origin_regex",
    "mcp_github_repo",
    "uvicorn_host",
)
_TEXT_LISTS = (
    "allowed_emails",
    "approval_exempt_types",
    "approval_exempt_tickers",
    "fx_reference_currencies",
    "local_bot_schedule",
    "cors_origins",
)

FIELD_RULES: Dict[str, Rule] = {
    **{name: _optional(_boolean) for name in _OPTIONAL_BOOLEANS},
    **{name: _optional(_text) for name in _OPTIONAL_TEXTS},
    **{name: _optional(_text_list) for name in _TEXT_LISTS},
    "app_env": _optional(_one_of("local", "production", "aws")),
    "theme": _optional(_one_of("dark", "light", "system")),
    "telegram_chat_id": _optional(_text_or_int),
    "uvicorn_port": _optional(_integer(1, 65535)),
    "rate_limit_per_minute": _integer(1),
    "signup_rate_limit": _rate_limit,
    "chat_rate_limit": _rate_limit,
    "demo_link_mint_rate_limit": _rate_limit,
    "snapshot_warm_days": _optional(_integer(0)),
    "fundamentals_cache_ttl_seconds": _optional(_integer(0)),
    "stooq_timeout": _optional(_POSITIVE),
    "stooq_requests_per_minute": _optional(_integer(1)),
    "news_requests_per_day": _integer(0),
    "yahoo_news_requests_per_day": _integer(0),
    "google_news_requests_per_day": _integer(0),
    "max_trades_per_month": _optional(_integer(0)),
    "hold_days_min": _optional(_integer(0)),
    "approval_valid_days": _optional(_integer(0)),
    # A fraction, not a percentage: 0.04 is 4%.
    "risk_free_rate": _optional(_number(lambda n: -1 < n < 1, "a fraction between -1 and 1 (0.04 for 4%)")),
    "fx_history_start": _optional(_iso_date),
    "demo_link_ttl_hours": _existing_parser(_parse_positive_int, "a positive whole number", default=72),
    "nav_max_age_days": _existing_parser(_parse_optional_positive_int, "a positive whole number"),
    "ai_provider": _optional(_one_of(*CHAT_PROVIDERS)),
    "data_stale_after_days": _existing_parser(_parse_optional_positive_int, "a positive whole number"),
    "nav_refresh_time": _existing_parser(_parse_hh_mm, "a 24-hour HH:MM time", default="18:30"),
    "nav_refresh_request_interval_seconds": _existing_parser(
        _parse_non_negative, "a number of at least 0", default=2.0
    ),
    "nav_refresh_cache_ttl_seconds": _existing_parser(_parse_non_negative, "a number of at least 0", default=3600.0),
    "error_summary": _optional(_mapping),
}


def _check_entry(name: str, value: Any, stored: Any) -> None:
    if name in GROUP_RULES:
        GROUP_RULES[name](name, value, stored)
    elif name in MAPPING_SETTINGS:
        _mapping(name, value)
    elif name in FIELD_RULES:
        FIELD_RULES[name](name, value)
    elif name in SECTION_NAMES or isinstance(stored, dict) or isinstance(value, dict):
        _mapping(name, value)
        validate_config_changes(value, stored if isinstance(stored, dict) else {})


def validate_config_changes(incoming: Mapping[str, Any], stored: Mapping[str, Any]) -> None:
    """Raise :class:`ConfigFieldError` for the first changed value that is unsafe to save.

    ``incoming`` and ``stored`` are nested config documents (sections intact).
    Keys that are unknown here are passed through.
    """
    for name, value in incoming.items():
        if name in stored and same_value(stored[name], value):
            continue
        _check_entry(name, value, stored.get(name))
