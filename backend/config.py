from __future__ import annotations

import logging
import math
import os
import re
from copy import deepcopy
from dataclasses import asdict, dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import yaml

logger = logging.getLogger(__name__)

# Valid values for Config.chat_provider / the CHAT_PROVIDER env var.
CHAT_PROVIDERS = ("bedrock", "ollama", "deepseek")


class ConfigValidationError(ValueError):
    """Raised when configuration values are invalid."""


def validate_google_auth(enabled: Optional[bool], client_id: Optional[str]) -> None:
    """Ensure Google auth is configured correctly."""
    if enabled:
        if not client_id or not client_id.strip():
            raise ConfigValidationError("google_auth_enabled is true but google_client_id is missing")


def validate_tabs(tabs_raw: Any) -> TabsConfig:
    """Validate tab configuration ensuring all keys are known booleans."""
    tabs_data = asdict(TabsConfig())
    if isinstance(tabs_raw, dict):
        for key, val in tabs_raw.items():
            normalised_key = key.replace("-", "_")
            if normalised_key == "tradecompliance":
                normalised_key = "trade_compliance"
            if normalised_key not in tabs_data:
                raise ConfigValidationError(f"Unknown tab '{key}'")
            if not isinstance(val, bool):
                raise ConfigValidationError(f"Tab '{key}' must be a boolean")
            tabs_data[normalised_key] = val
    return TabsConfig(**tabs_data)


@dataclass
class TabsConfig:
    instrument: bool = True
    performance: bool = True
    transactions: bool = True
    screener: bool = True
    query: bool = True
    trading: bool = True
    timeseries: bool = True
    watchlist: bool = True
    movers: bool = True
    market: bool = True
    allocation: bool = True
    rebalance: bool = True
    instrumentadmin: bool = True
    group: bool = True
    owner: bool = True
    dataadmin: bool = True
    dataquality: bool = True
    datasources: bool = True
    dataexplorer: bool = True
    awscosts: bool = True
    virtual: bool = True
    support: bool = True
    settings: bool = True
    alerts: bool = True
    alertsettings: bool = True
    trade_compliance: bool = True
    trail: bool = True
    taxtools: bool = True
    profile: bool = False
    pension: bool = True
    reports: bool = True
    scenario: bool = True
    logs: bool = True
    # Dividends page: received dividend income at /dividends (#7831).
    dividends: bool = True
    # Returns vs Volatility scatter at /returns-volatility.
    riskreturn: bool = True
    # Trading costs: what trades cost and a tariff replay at /trading-costs (#11670).
    tradingcosts: bool = True
    # Cash-drag and rate monitor at /cash-drag (#11671).
    cashdrag: bool = True
    research: bool = True
    # Plot mode: the optional gamified skin served at /plot in the SPA.
    plot: bool = True
    # Help page: static end-user help at /help (#7226).
    help: bool = True
    # Bots page: scheduled jobs and AI agents at /bots (#10477).
    bots: bool = True
    # Account management page: household users, accounts and their transactions
    # at /accounts (#11615).
    accounts: bool = True
    # Backup & restore: download all data and restore it at /backup (#12101).
    backup: bool = True


@dataclass
class TradingAgentConfig:
    rsi_buy: float = 30.0
    rsi_sell: float = 70.0
    rsi_window: int = 14
    ma_short_window: int = 20
    ma_long_window: int = 50
    pe_max: Optional[float] = None
    de_max: Optional[float] = None
    min_sharpe: Optional[float] = None
    max_volatility: Optional[float] = None
    # When True, `trading_agent.run()` raises `CoreFeatureUnavailableError`
    # instead of silently degrading when `allotmint-pro` (compliance /
    # fundamental screening) is not installed. Defaults to False so existing
    # free-tier deployments keep returning signals by default.
    require_pro_checks: bool = False


@dataclass
class TrendWatchConfig:
    """Thresholds for the holding trend-watch detector (#10476); see backend/trend_watch/detect.py."""

    # A holding is flagged only when at least this many signals agree...
    min_signals: int = 2
    # ...and at least this many of them are new since the last run.
    min_new_signals: int = 1
    # One "run" in trading days (a week): event signals (a new RS low, a 52-week
    # low break) stay on this long, and without stored state the earlier runs
    # are read from the series this far apart.
    new_lookback_days: int = 5
    # A signal is new only if it was off in each of this many earlier runs, so
    # an indicator flickering on and off around its threshold does not re-flag
    # the same holding week after week.
    memory_runs: int = 4
    # The 200-day average is "falling" when it is lower than this many trading days ago.
    sma_slope_days: int = 20
    # Relative strength is at a "new low" when it is the lowest for this many trading days (~6 months).
    rs_low_days: int = 126
    # Swing windows (trading days) for the lower-high / lower-low test.
    swing_days: int = 20
    # A holding whose move is within this fraction of its benchmark's move is a market-wide move.
    market_move_tolerance: float = 0.05
    # Caps on the LLM investigation: holdings per run, and tool calls per holding.
    max_investigated: int = 5
    max_tool_calls: int = 8


@dataclass
class AwsUiAuthConfig:
    enabled: bool = False
    domain: Optional[str] = None
    client_id: Optional[str] = None


@dataclass
class Config:
    # basic app environment
    app_env: Optional[str] = None

    # messaging / alerts
    sns_topic_arn: Optional[str] = None
    telegram_bot_token: Optional[str] = None
    telegram_chat_id: Optional[str] = None

    # paths / app settings
    portfolio_xml_path: Optional[Path] = None
    transactions_output_root: Optional[Path] = None
    uvicorn_port: Optional[int] = None
    reload: Optional[bool] = None
    rate_limit_per_minute: int = 6000
    signup_rate_limit: str = "5/minute"
    log_config: Optional[str] = None
    log_format: Optional[str] = None
    skip_snapshot_warm: Optional[bool] = None
    snapshot_warm_days: Optional[int] = None

    # scraping / automation
    ft_url_template: Optional[str] = None
    selenium_user_agent: Optional[str] = None
    selenium_headless: Optional[bool] = None

    # misc complex config
    error_summary: Optional[dict] = None
    offline_mode: Optional[bool] = None
    google_auth_enabled: Optional[bool] = None
    disable_auth: Optional[bool] = None
    # Per-owner access checks while ``disable_auth`` is set (#11087). The AWS
    # backend Lambda runs with ``disable_auth`` because API Gateway does the
    # sign-in, which used to switch the owner/email/``viewers`` checks off as
    # well. With this on they run against the gateway-verified identity. Off by
    # default so a deploy cannot lock anyone out before each ``person.json``
    # lists the right ``email``/``viewers``; see docs/AUTH.md.
    enforce_owner_access: bool = False
    # Match build_config()'s fallback for an unset key (and demo_identity()'s
    # default): "steve", with smoke_identity following demo_identity (#7672).
    demo_identity: str = "steve"
    smoke_identity: str = "steve"
    # Shareable read-only demo link (#7402 breakdown). Config-only for now:
    # `demo_link_enabled` is the master kill switch (defaults off),
    # `demo_link_owner` is the single owner id a demo-scoped token may read,
    # and `demo_link_ttl_hours` is the TTL applied when minting a demo
    # token. Distinct from `demo_identity` (a display/local-mode identity,
    # see `demo_identity()` below) -- do not conflate the two. Nothing reads
    # these values yet; later steps of #7402 add the token/identity/auth
    # code paths that consume them.
    demo_link_enabled: bool = False
    demo_link_owner: Optional[str] = None
    demo_link_ttl_hours: int = 72
    # Per-IP rate limit applied to POST /demo-link (backend/app.py, #7409) --
    # tight for the same reason signup_rate_limit is tight: it mints
    # something (here, a bearer token an unauthenticated visitor can later
    # use), so it should not be refreshable at an unbounded rate even by an
    # authenticated admin caller.
    demo_link_mint_rate_limit: str = "5/minute"
    google_client_id: Optional[str] = None
    allowed_emails: Optional[List[str]] = None
    local_login_email: Optional[str] = None
    relative_view_enabled: Optional[bool] = None
    # Defaults to False (was True before PR #5872 / #5881): a True default made
    # `/` unexpectedly redirect to `/portfolio/<owner>` on every local and
    # deployed environment instead of landing on the group dashboard
    # (`?group=all`). Set to True only for deployments that explicitly want
    # the family MVP feature (per-owner landing page) enabled.
    enable_family_mvp: bool = False
    enable_compliance_workflows: bool = False
    enable_advanced_analytics: bool = False
    enable_reporting_extended: bool = False
    # Read-write Data Quality Admin surface (issue list + preview/fix/audit).
    # Defaults to enabled; set False to keep the read-only series view only.
    enable_data_quality_admin: bool = True
    theme: Optional[str] = None
    timeseries_cache_base: Optional[str] = None
    fx_proxy_url: Optional[str] = None
    # First date (ISO) of the stored FX history in ``{timeseries}/fx/`` and the
    # currencies always kept there (#9322); None uses the defaults in
    # backend/timeseries/cache.py (2007-01-01; USD, EUR, CAD).
    fx_history_start: Optional[str] = None
    fx_reference_currencies: Optional[List[str]] = None
    default_sector_region: str = "US"

    alpha_vantage_enabled: bool = False
    alpha_vantage_key: Optional[str] = None
    fundamentals_cache_ttl_seconds: Optional[int] = None
    # Max age (days) of an investment trust NAV before its premium/discount is
    # marked stale; None uses allotmint-pro's default (31).
    nav_max_age_days: Optional[int] = None
    # Days after which the Dashboard flags an account's data as stale; None
    # means the frontend's default (#12075).
    data_stale_after_days: Optional[int] = None
    # Daily refresh of held investment trusts' NAVs from their managers'
    # published NAVs (#9232; backend/tasks/nav_refresh.py). Off by default:
    # it fetches from each trust manager's website. ``nav_refresh_time`` is
    # HH:MM, Europe/London -- after the 16:35 close, when managers have
    # posted the previous day's NAV.
    nav_refresh_enabled: bool = False
    nav_refresh_time: str = "18:30"
    # Minimum gap between requests to one manager's site, and how long a
    # fetched page is reused within a run.
    nav_refresh_request_interval_seconds: float = 2.0
    nav_refresh_cache_ttl_seconds: float = 3600.0
    # Bots run on schedule by the app itself when ``app_env == "local"``
    # (#10925; backend/bots/local_scheduler.py). AWS keeps EventBridge as the
    # scheduler. Lists bot ids; ``None`` means the default (price and
    # dividend refresh only), ``[]`` schedules nothing. Bots that send
    # external messages (trading agent, pension report, ...) must be listed
    # explicitly to run on a schedule locally.
    local_bot_schedule: Optional[List[str]] = None
    stooq_timeout: Optional[int] = None
    news_requests_per_day: int = 25
    yahoo_news_endpoint: Optional[str] = None
    yahoo_news_key: Optional[str] = None
    yahoo_news_requests_per_day: int = 500
    google_news_endpoint: Optional[str] = None
    google_news_key: Optional[str] = None
    google_news_requests_per_day: int = 500

    # new vars
    max_trades_per_month: Optional[int] = None
    hold_days_min: Optional[int] = None
    repo_root: Optional[Path] = None
    data_root: Optional[Path] = None
    accounts_root: Optional[Path] = None
    prices_json: Optional[Path] = None
    audit_dir: Optional[Path] = None
    risk_free_rate: Optional[float] = None
    # Benchmark ticker for the periodic-summary report; the report route's
    # ``benchmark`` query parameter overrides it per request.
    report_benchmark: str = "VWRL.L"
    base_currency: Optional[str] = "GBP"

    approval_valid_days: Optional[int] = None
    approval_exempt_types: Optional[List[str]] = None
    approval_exempt_tickers: Optional[List[str]] = None
    allowed_emails: Optional[List[str]] = None
    tabs: TabsConfig = field(default_factory=TabsConfig)
    trading_agent: TradingAgentConfig = field(default_factory=TradingAgentConfig)
    trend_watch: TrendWatchConfig = field(default_factory=TrendWatchConfig)
    cors_origins: Optional[List[str]] = None
    # Regex counterpart to the explicit ``cors_origins`` allowlist, handed to
    # CORSMiddleware's ``allow_origin_regex``. CORS has no notion of a port
    # range, so this is how a dev machine running several frontends at once
    # covers them all without enumerating ports that change every time vite
    # walks past an already-taken one.
    cors_origin_regex: Optional[str] = None
    aws_ui_auth: AwsUiAuthConfig = field(default_factory=AwsUiAuthConfig)
    # allotmint-pro's McpServerLambda Function URL, called by
    # backend/chat/mcp_tools_client.py. None when unset -- POST /chat
    # returns 503 rather than failing at import/boot time, since chat is an
    # optional feature not every deployment enables (see backend/routes/chat.py).
    mcp_server_url: Optional[str] = None
    # Per-tool on/off switches for the MCP tools the chat assistant can call,
    # edited on the admin page and stored as ``mcp.mcp_tools`` in config.yaml.
    # Every tool is on unless set to false here; allotmint-pro's MCP server and
    # the chat agents both honour it (see backend/chat/tool_switches.py).
    mcp_tools: Dict[str, bool] = field(default_factory=dict)
    # Toolset on/off switches (``mcp.mcp_toolsets``): toolset name -> enabled,
    # missing names on. A tool is on only if its toolset is on and its own
    # ``mcp_tools`` switch is not false (allotmint-pro#252, #8587).
    mcp_toolsets: Dict[str, bool] = field(default_factory=dict)
    # Target owner/repo for allotmint-pro's create_github_issue MCP tool.
    mcp_github_repo: Optional[str] = None
    bedrock_model_id: str = "amazon.nova-lite-v1:0"
    # LLM behind POST /chat: "bedrock" (AWS), or "ollama"/"deepseek" via the
    # OpenAI-compatible loop in backend/chat/openai_compat_agent.py. None
    # means "bedrock" unless app_env is "local" (see backend/routes/chat.py).
    chat_provider: Optional[str] = None
    # Model/base URL for the OpenAI-compatible providers; None falls back to
    # the per-provider defaults in backend/routes/chat.py.
    chat_model: Optional[str] = None
    chat_base_url: Optional[str] = None
    # AI picked in the app (PUT /config/ai), used by every AI feature. It wins
    # over CHAT_PROVIDER / CHAT_MODEL; see backend/chat/providers.py:resolve_ai.
    ai_provider: Optional[str] = None
    ai_model: Optional[str] = None
    # Generous relative to signup_rate_limit (5/minute): chat is an
    # authenticated feature, not a public spam-prone endpoint, but each
    # request costs a real Bedrock Converse call (plus MCP tool calls), so
    # it still needs a cap against a runaway client racking up AWS charges.
    chat_rate_limit: str = "20/minute"

    def __post_init__(self) -> None:
        object.__setattr__(self, "_allowed_emails_overridden", False)
        object.__setattr__(self, "_initialised", True)

    def __setattr__(self, name: str, value: Any) -> None:  # type: ignore[override]
        object.__setattr__(self, name, value)
        if name in {"_allowed_emails_overridden", "_initialised"}:
            return
        if name == "allowed_emails" and self.__dict__.get("_initialised", False):
            object.__setattr__(self, "_allowed_emails_overridden", True)


def _project_config_path() -> Path:
    return Path(__file__).resolve().parents[1] / "config.yaml"


def _env_flag(name: str) -> Optional[bool]:
    val = os.getenv(name)
    if val is None:
        return None
    return val.lower() in {"1", "true", "yes"}


def _coerce_bool_with_default(value: Any, *, key: str, default: bool) -> bool:
    """Return ``default`` for ``None`` and validate non-null boolean values."""
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    raise ConfigValidationError(f"'{key}' must be a boolean when provided")


def _parse_alpha_vantage_enabled(value: Any) -> bool:
    """Return ``alpha_vantage_enabled``, treating anything but a boolean as off.

    The key was never loaded before #11623, so an existing file may hold any
    value; warn rather than fail startup. ``PUT /config`` only accepts booleans.
    """
    if value is not None and not isinstance(value, bool):
        logger.warning("Ignoring alpha_vantage_enabled: expected true or false, got %s", type(value).__name__)
        return False
    return bool(value)


def _flatten_dict(src: Dict[str, Any], dst: Dict[str, Any]) -> None:
    """Flatten one level of ``src`` into ``dst`` while preserving nested maps.

    Canonical section-based values always win over duplicated legacy top-level
    entries, regardless of the order they appear in the source data.
    """
    for key, value in src.items():
        if isinstance(value, dict):
            for sub_key, sub_val in value.items():
                dst[sub_key] = sub_val
        else:
            dst.setdefault(key, value)


def _parse_error_summary(val: Any) -> Optional[dict]:
    """Return ``error_summary`` only when it is a mapping.

    The old Settings UI saved this section back as the string
    ``'[object Object]'`` (and ``config.example.yaml`` shipped that value), which
    then leaked out of ``/config`` verbatim (#7788). Ignore any non-mapping with
    a warning rather than failing startup on configs that still carry it.
    """
    if val is None or isinstance(val, dict):
        return val
    logger.warning(
        "Ignoring error_summary: expected a mapping such as {default_command: [...]}, got %s",
        type(val).__name__,
    )
    return None


def _parse_mcp_switches(val: Any, key: str, item: str) -> Dict[str, bool]:
    """Validate an ``mcp.<key>`` map of ``item`` name to boolean (missing names are on)."""
    if val is None:
        return {}
    message = f"'{key}' must be a mapping of {item} name to true/false"
    if not isinstance(val, dict):
        raise ConfigValidationError(message)
    switches: Dict[str, bool] = {}
    for name, enabled in val.items():
        if not isinstance(name, str) or not name.strip() or not isinstance(enabled, bool):
            raise ConfigValidationError(message)
        switches[name.strip()] = enabled
    return switches


def _parse_mcp_tools(val: Any) -> Dict[str, bool]:
    """Validate ``mcp.mcp_tools``: a map of tool name to boolean (missing names are on)."""
    return _parse_mcp_switches(val, "mcp_tools", "tool")


def _parse_mcp_toolsets(val: Any) -> Dict[str, bool]:
    """Validate ``mcp.mcp_toolsets``: a map of toolset name to boolean (missing names are on).

    Names are not checked against a list: allotmint-pro's MCP server owns the
    toolsets and ignores (with a warning) any it does not know.
    """
    return _parse_mcp_switches(val, "mcp_toolsets", "toolset")


def _parse_hh_mm(value: Any, *, key: str, default: str) -> str:
    """Return ``value`` as a validated 24-hour ``HH:MM`` string (``default`` when unset)."""
    if value is None or value == "":
        return default
    text = str(value).strip()
    hours, sep, minutes = text.partition(":")
    if sep and hours.isdigit() and minutes.isdigit() and len(minutes) == 2:
        if 0 <= int(hours) <= 23 and 0 <= int(minutes) <= 59:
            return f"{int(hours):02d}:{minutes}"
    raise ConfigValidationError(f"'{key}' must be a 24-hour HH:MM time, got {text!r}")


def _parse_non_negative(value: Any, *, key: str, default: float) -> float:
    """Return ``value`` as a non-negative number (``default`` when unset)."""
    if value is None or value == "":
        return float(default)
    if isinstance(value, bool):
        raise ConfigValidationError(f"'{key}' must be a non-negative number, got {value!r}")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ConfigValidationError(f"'{key}' must be a non-negative number, got {value!r}") from exc
    if not (math.isfinite(number) and number >= 0):
        raise ConfigValidationError(f"'{key}' must be a non-negative number, got {value!r}")
    return number


def _parse_positive_int(value: Any, *, key: str, default: int) -> int:
    """Return ``value`` as a positive integer (``default`` when unset).

    Accepts an ``int`` or a string of digits (e.g. ``"72"`` from an env-style
    override); rejects booleans, floats, non-numeric strings and values <= 0.
    """
    if value is None or value == "":
        return default
    if isinstance(value, str) and value.strip().isascii() and value.strip().isdigit():
        value = int(value.strip())
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ConfigValidationError(f"'{key}' must be a positive integer, got {value!r}")
    return value


def _parse_optional_positive_int(value: Any, *, key: str) -> Optional[int]:
    """Like :func:`_parse_positive_int`, but ``None`` when unset (no default)."""
    if value is None or value == "":
        return None
    return _parse_positive_int(value, key=key, default=1)


def _parse_str_list(val: Any) -> Optional[List[str]]:
    """Convert comma-separated strings or lists into list of strings."""
    if isinstance(val, list):
        items = [str(v).strip() for v in val if str(v).strip()]
        return items or []
    if isinstance(val, str):
        items = [s.strip() for s in val.split(",") if s.strip()]
        return items or []
    return None


def _load_cors_origins(data: Dict[str, Any]) -> Optional[List[str]]:
    """Load CORS origins from config and environment overrides."""
    cors_raw = data.get("cors")
    cors_origins = None
    if isinstance(cors_raw, dict):
        env = data.get("app_env")
        if env:
            cors_origins = cors_raw.get(env) or cors_raw.get("default")
        else:
            cors_origins = cors_raw.get("default")

    env_cors_origins = os.getenv("CORS_ORIGINS")
    if env_cors_origins is not None:
        parsed_env_cors = _parse_str_list(env_cors_origins)
        if parsed_env_cors is not None:
            cors_origins = parsed_env_cors

    return cors_origins


def _load_cors_origin_regex(data: Dict[str, Any]) -> Optional[str]:
    """Load the CORS origin regex from config and environment overrides.

    Mirrors :func:`_load_cors_origins`: a ``cors.origin_regex`` key, overridable
    by ``CORS_ORIGIN_REGEX`` (empty string disables it, matching how an operator
    would expect to switch it off from the environment).

    The pattern is compiled here so a malformed one fails at config load with a
    clear message, rather than surfacing later as an opaque middleware error on
    the first cross-origin request.
    """
    cors_raw = data.get("cors")
    origin_regex: Optional[str] = None
    if isinstance(cors_raw, dict):
        raw = cors_raw.get("origin_regex")
        if raw is not None:
            origin_regex = str(raw)

    env_regex = os.getenv("CORS_ORIGIN_REGEX")
    if env_regex is not None:
        origin_regex = env_regex or None

    if origin_regex is not None:
        try:
            re.compile(origin_regex)
        except re.error as exc:
            raise ConfigValidationError(f"Invalid CORS origin regex {origin_regex!r}: {exc}") from exc

    return origin_regex


def _set(value: Optional[str]) -> bool:
    return value is not None


def _non_empty(value: Optional[str]) -> bool:
    return bool(value and value.strip())


def _parses_as_list(value: Optional[str]) -> bool:
    return value is not None and _parse_str_list(value) is not None


def _valid_bool_flag(value: Optional[str]) -> bool:
    # build_config applies only these; anything else fails validation instead.
    return value is not None and value.strip().lower() in {"1", "true", "yes", "0", "false", "no"}


# Settings whose config.yaml value build_config replaces when an environment
# variable is set, with the test build_config applies to that variable. Kept
# beside build_config so the two change together (#11625).
_ENV_OVERRIDES: tuple[tuple[str, str, Callable[[Optional[str]], bool]], ...] = (
    ("app_env", "APP_ENV", _non_empty),
    ("disable_auth", "DISABLE_AUTH", _set),
    ("enforce_owner_access", "ENFORCE_OWNER_ACCESS", _set),
    ("skip_snapshot_warm", "SKIP_SNAPSHOT_WARM", _set),
    ("log_format", "LOG_FORMAT", _set),
    ("telegram_chat_id", "TELEGRAM_CHAT_ID", _set),
    ("data_root", "DATA_ROOT", _non_empty),
    ("timeseries_cache_base", "TIMESERIES_CACHE_BASE", _non_empty),
    ("local_login_email", "LOCAL_LOGIN_EMAIL", _set),
    ("allowed_emails", "ALLOWED_EMAILS", _set),
    ("google_auth_enabled", "GOOGLE_AUTH_ENABLED", _valid_bool_flag),
    ("google_client_id", "GOOGLE_CLIENT_ID", _non_empty),
    ("cors_origins", "CORS_ORIGINS", _parses_as_list),
    ("cors_origin_regex", "CORS_ORIGIN_REGEX", _set),
)

# Settings build_config reads only from the environment: a config.yaml value
# for them is never used.
_ENV_ONLY: tuple[tuple[str, str], ...] = (
    ("mcp_server_url", "MCP_SERVER_URL"),
    ("bedrock_model_id", "BEDROCK_MODEL_ID"),
    ("chat_provider", "CHAT_PROVIDER"),
    ("chat_model", "CHAT_MODEL"),
    ("chat_base_url", "CHAT_BASE_URL"),
)


def environment_sources() -> Dict[str, Dict[str, str]]:
    """Which settings come from environment variables rather than config.yaml.

    ``overridden`` maps a setting to the variable currently replacing its
    config.yaml value; ``env_only`` maps the settings that are only ever read
    from the environment. Only variable names are returned, never values.
    """
    overridden = {key: var for key, var, applies in _ENV_OVERRIDES if applies(os.getenv(var))}
    return {"overridden": overridden, "env_only": dict(_ENV_ONLY)}


def build_config(data: Dict[str, Any], *, check_google_auth: bool = True) -> Config:
    """Build a :class:`Config` from an already-flattened config document.

    ``data`` is the shape produced by :func:`_flatten_dict` over the parsed
    ``config.yaml`` -- i.e. section maps such as ``ui``/``auth`` already
    collapsed into top-level keys. Environment overrides are applied here, so
    this is the single place where raw config data becomes a validated
    ``Config``, whether it came from disk (:func:`load_config`) or from an
    in-flight update that has not been persisted yet
    (:func:`validate_config_data`).

    Set ``check_google_auth`` to ``False`` to skip the ``GOOGLE_AUTH_ENABLED``
    environment resolution and :func:`validate_google_auth` entirely, leaving
    ``google_auth_enabled`` as the document supplies it. ``PUT /config`` needs
    this: it does its own Google-auth handling, and deliberately tolerates
    cases this function rejects (a blank ``GOOGLE_AUTH_ENABLED``, or an
    env-forced one with no client id, which it downgrades to a warning). Those
    are environment problems rather than defects in the document being saved,
    so they must not block persisting an otherwise valid config.
    """
    base_dir = _project_config_path().parent

    app_env_env = os.getenv("APP_ENV")
    if app_env_env:
        allowed_envs = {"local", "production", "aws"}
        if app_env_env not in allowed_envs:
            raise ValueError(f"Unexpected APP_ENV '{app_env_env}'")
        data["app_env"] = app_env_env

    disable_auth_env = _env_flag("DISABLE_AUTH")
    if disable_auth_env is not None:
        data["disable_auth"] = disable_auth_env

    enforce_owner_access_env = _env_flag("ENFORCE_OWNER_ACCESS")
    if enforce_owner_access_env is not None:
        data["enforce_owner_access"] = enforce_owner_access_env

    skip_snapshot_warm_env = _env_flag("SKIP_SNAPSHOT_WARM")
    if skip_snapshot_warm_env is not None:
        data["skip_snapshot_warm"] = skip_snapshot_warm_env

    log_format_env = os.getenv("LOG_FORMAT")
    if log_format_env is not None:
        data["log_format"] = log_format_env

    telegram_token_env = os.getenv("TELEGRAM_BOT_TOKEN")
    if telegram_token_env is not None:
        data["telegram_bot_token"] = telegram_token_env

    telegram_chat_id_env = os.getenv("TELEGRAM_CHAT_ID")
    if telegram_chat_id_env is not None:
        data["telegram_chat_id"] = telegram_chat_id_env

    repo_root_raw = data.get("repo_root")
    repo_root = (base_dir / repo_root_raw).resolve() if repo_root_raw else base_dir

    data_root_raw = data.get("data_root") or "data"
    env_data_root = os.getenv("DATA_ROOT")
    if env_data_root:
        data_root_raw = env_data_root
    data_root_path = Path(data_root_raw)
    data_root = (data_root_path if data_root_path.is_absolute() else (repo_root / data_root_path)).resolve()

    accounts_root_raw = data.get("accounts_root")
    accounts_root = (data_root / accounts_root_raw).resolve() if accounts_root_raw else None

    prices_json_raw = data.get("prices_json")
    prices_json = (data_root / prices_json_raw).resolve() if prices_json_raw else None

    # Where the data-quality admin audit trail is written (append-only JSONL).
    # Defaults to ``{data_root}/audit`` when not set explicitly. A custom
    # ``audit_dir`` (relative or absolute) must resolve to a descendant of
    # ``data_root`` — same defense-in-depth as the ``_OWNER_RE``/``_TICKER_RE``
    # path validation in data_quality_admin.py — so config.yaml cannot point
    # the audit trail outside the data root via ``..`` or an absolute path.
    audit_dir_raw = data.get("audit_dir")
    if audit_dir_raw is None:
        audit_dir = (data_root / "audit").resolve()
    else:
        audit_dir = (data_root / audit_dir_raw).resolve()
        if audit_dir != data_root and data_root not in audit_dir.parents:
            raise ConfigValidationError(
                f"audit_dir {audit_dir_raw!r} resolves to {audit_dir}, which is not under "
                f"data_root {data_root}; use a path inside data_root."
            )

    ts_cache_raw = data.get("timeseries_cache_base")
    env_ts_cache = os.getenv("TIMESERIES_CACHE_BASE")
    if env_ts_cache:
        timeseries_cache_base = env_ts_cache
    else:
        timeseries_cache_base = str((data_root / ts_cache_raw).resolve()) if ts_cache_raw else None

    portfolio_xml_raw = data.get("portfolio_xml_path")
    portfolio_xml_path = (data_root / portfolio_xml_raw).resolve() if portfolio_xml_raw else None

    tx_output_raw = data.get("transactions_output_root")
    transactions_output_root = (data_root / tx_output_raw).resolve() if tx_output_raw else None

    tabs_raw = data.get("tabs")
    tabs = validate_tabs(tabs_raw)

    ta_raw = data.get("trading_agent")
    ta_data = asdict(TradingAgentConfig())
    if isinstance(ta_raw, dict):
        ta_data.update(ta_raw)
    trading_agent = TradingAgentConfig(**ta_data)

    tw_raw = data.get("trend_watch")
    tw_data = asdict(TrendWatchConfig())
    if isinstance(tw_raw, dict):
        tw_data.update({k: v for k, v in tw_raw.items() if k in tw_data and v is not None})
    trend_watch = TrendWatchConfig(**tw_data)

    cors_origins = _load_cors_origins(data)
    cors_origin_regex = _load_cors_origin_regex(data)

    approval_exempt_types = _parse_str_list(data.get("approval_exempt_types"))
    approval_exempt_tickers = _parse_str_list(data.get("approval_exempt_tickers"))
    allowed_emails = _parse_str_list(data.get("allowed_emails"))

    raw_local_login = data.get("local_login_email")
    local_login_email = None
    if isinstance(raw_local_login, str):
        stripped_local_login = raw_local_login.strip()
        if stripped_local_login:
            local_login_email = stripped_local_login

    env_local_login = os.getenv("LOCAL_LOGIN_EMAIL")
    if env_local_login is not None:
        stripped_env_login = env_local_login.strip()
        local_login_email = stripped_env_login or None

    env_allowed_emails = os.getenv("ALLOWED_EMAILS")
    if env_allowed_emails is not None:
        parsed_env_allowed = _parse_str_list(env_allowed_emails)
        if parsed_env_allowed is not None:
            allowed_emails = parsed_env_allowed

    google_auth_enabled = data.get("google_auth_enabled")
    env_google_auth = os.getenv("GOOGLE_AUTH_ENABLED")
    if check_google_auth and env_google_auth is not None:
        env_val = env_google_auth.strip().lower()
        if env_val in {"1", "true", "yes"}:
            google_auth_enabled = True
        elif env_val in {"0", "false", "no"}:
            google_auth_enabled = False
        else:
            raise ConfigValidationError(
                "GOOGLE_AUTH_ENABLED must be one of: "
                "'1', 'true', 'yes', '0', 'false', 'no' "
                f"(case-insensitive); got '{env_google_auth}'",
            )

    google_client_id = data.get("google_client_id")
    if isinstance(google_client_id, str):
        google_client_id = google_client_id.strip() or None

    env_client_id = os.getenv("GOOGLE_CLIENT_ID")
    if env_client_id is not None:
        env_val = env_client_id.strip()
        if env_val:
            google_client_id = env_val

    allowed_emails_raw = _parse_str_list(data.get("allowed_emails"))
    allowed_emails = None
    if allowed_emails_raw is not None:
        allowed_emails = [email.lower() for email in allowed_emails_raw]

    env_allowed_emails = os.getenv("ALLOWED_EMAILS")
    if env_allowed_emails is not None:
        env_allowed = [item.strip().lower() for item in env_allowed_emails.split(",") if item.strip()]
        allowed_emails = env_allowed or []

    # Only validate Google auth in non-test environments
    environment = os.getenv("ENVIRONMENT", "").lower()
    if check_google_auth and environment not in ("test", "testing"):
        validate_google_auth(google_auth_enabled, google_client_id)

    ui_auth_domain = os.getenv("UI_AUTH_DOMAIN", "").strip() or None
    ui_auth_client_id = os.getenv("UI_AUTH_CLIENT_ID", "").strip() or None
    aws_ui_auth = AwsUiAuthConfig(
        enabled=bool(ui_auth_domain and ui_auth_client_id),
        domain=ui_auth_domain,
        client_id=ui_auth_client_id,
    )

    mcp_server_url = os.getenv("MCP_SERVER_URL", "").strip() or None
    mcp_tools = _parse_mcp_tools(data.get("mcp_tools"))
    mcp_toolsets = _parse_mcp_toolsets(data.get("mcp_toolsets"))
    mcp_github_repo = str(data.get("mcp_github_repo") or "").strip() or None
    bedrock_model_id = os.getenv("BEDROCK_MODEL_ID", "").strip() or "amazon.nova-lite-v1:0"
    chat_provider = os.getenv("CHAT_PROVIDER", "").strip().lower() or None
    if chat_provider is not None and chat_provider not in CHAT_PROVIDERS:
        raise ValueError(f"Unexpected CHAT_PROVIDER '{chat_provider}'")
    chat_model = os.getenv("CHAT_MODEL", "").strip() or None
    chat_base_url = os.getenv("CHAT_BASE_URL", "").strip() or None

    ai_provider = str(data.get("ai_provider") or "").strip().lower() or None
    if ai_provider is not None and ai_provider not in CHAT_PROVIDERS:
        # Warn rather than fail startup on a hand-edited file.
        logger.warning("Ignoring unknown ai_provider in config.yaml")
        ai_provider = None
    ai_model = str(data.get("ai_model") or "").strip() or None

    # Optional env override for Alpha Vantage API key to avoid committing secrets
    alpha_key_env = os.getenv("ALPHA_VANTAGE_KEY")
    if alpha_key_env:
        data["alpha_vantage_key"] = alpha_key_env

    demo_identity = data.get("demo_identity")
    if isinstance(demo_identity, str):
        demo_identity = demo_identity.strip()
    if not demo_identity:
        demo_identity = "steve"

    smoke_identity = data.get("smoke_identity")
    if isinstance(smoke_identity, str):
        smoke_identity = smoke_identity.strip()
    if not smoke_identity:
        smoke_identity = demo_identity

    demo_link_owner = data.get("demo_link_owner")
    if isinstance(demo_link_owner, str):
        demo_link_owner = demo_link_owner.strip()
    if not demo_link_owner:
        demo_link_owner = None

    demo_link_enabled = _coerce_bool_with_default(
        data.get("demo_link_enabled"),
        key="demo_link_enabled",
        default=False,
    )
    demo_link_ttl_hours = _parse_positive_int(
        data.get("demo_link_ttl_hours"),
        key="demo_link_ttl_hours",
        default=72,
    )

    cfg = Config(
        app_env=data.get("app_env"),
        sns_topic_arn=data.get("sns_topic_arn"),
        telegram_bot_token=data.get("telegram_bot_token"),
        telegram_chat_id=data.get("telegram_chat_id"),
        portfolio_xml_path=portfolio_xml_path,
        transactions_output_root=transactions_output_root,
        uvicorn_port=data.get("uvicorn_port"),
        reload=data.get("reload"),
        rate_limit_per_minute=data.get("rate_limit_per_minute", 6000),
        signup_rate_limit=data.get("signup_rate_limit", "5/minute"),
        chat_rate_limit=data.get("chat_rate_limit", "20/minute"),
        log_config=data.get("log_config"),
        log_format=data.get("log_format"),
        skip_snapshot_warm=data.get("skip_snapshot_warm"),
        snapshot_warm_days=data.get("snapshot_warm_days"),
        ft_url_template=data.get("ft_url_template"),
        selenium_user_agent=data.get("selenium_user_agent"),
        selenium_headless=data.get("selenium_headless"),
        error_summary=_parse_error_summary(data.get("error_summary")),
        offline_mode=data.get("offline_mode"),
        disable_auth=data.get("disable_auth"),
        enforce_owner_access=_coerce_bool_with_default(
            data.get("enforce_owner_access"),
            key="enforce_owner_access",
            default=False,
        ),
        google_auth_enabled=google_auth_enabled,
        google_client_id=google_client_id,
        allowed_emails=allowed_emails,
        local_login_email=local_login_email,
        demo_identity=demo_identity,
        smoke_identity=smoke_identity,
        demo_link_enabled=demo_link_enabled,
        demo_link_owner=demo_link_owner,
        demo_link_ttl_hours=demo_link_ttl_hours,
        demo_link_mint_rate_limit=data.get("demo_link_mint_rate_limit", "5/minute"),
        relative_view_enabled=data.get("relative_view_enabled"),
        enable_family_mvp=_coerce_bool_with_default(
            data.get("enable_family_mvp"),
            key="enable_family_mvp",
            default=False,
        ),
        enable_compliance_workflows=_coerce_bool_with_default(
            data.get("enable_compliance_workflows"),
            key="enable_compliance_workflows",
            default=False,
        ),
        enable_advanced_analytics=_coerce_bool_with_default(
            data.get("enable_advanced_analytics"),
            key="enable_advanced_analytics",
            default=False,
        ),
        enable_reporting_extended=_coerce_bool_with_default(
            data.get("enable_reporting_extended"),
            key="enable_reporting_extended",
            default=False,
        ),
        enable_data_quality_admin=_coerce_bool_with_default(
            data.get("enable_data_quality_admin"),
            key="enable_data_quality_admin",
            default=True,
        ),
        theme=data.get("theme"),
        timeseries_cache_base=timeseries_cache_base,
        fx_proxy_url=data.get("fx_proxy_url"),
        fx_history_start=str(data["fx_history_start"]) if data.get("fx_history_start") else None,
        fx_reference_currencies=_parse_str_list(data.get("fx_reference_currencies")),
        default_sector_region=data.get("default_sector_region", "US"),
        alpha_vantage_enabled=_parse_alpha_vantage_enabled(data.get("alpha_vantage_enabled")),
        alpha_vantage_key=data.get("alpha_vantage_key"),
        fundamentals_cache_ttl_seconds=data.get("fundamentals_cache_ttl_seconds"),
        nav_max_age_days=_parse_optional_positive_int(data.get("nav_max_age_days"), key="nav_max_age_days"),
        data_stale_after_days=_parse_optional_positive_int(
            data.get("data_stale_after_days"), key="data_stale_after_days"
        ),
        nav_refresh_enabled=_coerce_bool_with_default(
            data.get("nav_refresh_enabled"),
            key="nav_refresh_enabled",
            default=False,
        ),
        nav_refresh_time=_parse_hh_mm(data.get("nav_refresh_time"), key="nav_refresh_time", default="18:30"),
        local_bot_schedule=_parse_str_list(data.get("local_bot_schedule")),
        nav_refresh_request_interval_seconds=_parse_non_negative(
            data.get("nav_refresh_request_interval_seconds"),
            key="nav_refresh_request_interval_seconds",
            default=2.0,
        ),
        nav_refresh_cache_ttl_seconds=_parse_non_negative(
            data.get("nav_refresh_cache_ttl_seconds"),
            key="nav_refresh_cache_ttl_seconds",
            default=3600.0,
        ),
        stooq_timeout=data.get("stooq_timeout"),
        news_requests_per_day=data.get("news_requests_per_day", 25),
        yahoo_news_endpoint=data.get("yahoo_news_endpoint") or None,
        yahoo_news_key=data.get("yahoo_news_key") or None,
        yahoo_news_requests_per_day=data.get("yahoo_news_requests_per_day", 500),
        google_news_endpoint=data.get("google_news_endpoint") or None,
        google_news_key=data.get("google_news_key") or None,
        google_news_requests_per_day=data.get("google_news_requests_per_day", 500),
        max_trades_per_month=data.get("max_trades_per_month"),
        hold_days_min=data.get("hold_days_min"),
        repo_root=repo_root,
        data_root=data_root,
        accounts_root=accounts_root,
        prices_json=prices_json,
        audit_dir=audit_dir,
        risk_free_rate=data.get("risk_free_rate"),
        report_benchmark=str(data.get("report_benchmark") or "VWRL.L"),
        base_currency=data.get("base_currency") or "GBP",
        approval_valid_days=data.get("approval_valid_days"),
        approval_exempt_types=approval_exempt_types,
        approval_exempt_tickers=approval_exempt_tickers,
        tabs=tabs,
        trading_agent=trading_agent,
        trend_watch=trend_watch,
        cors_origins=cors_origins,
        cors_origin_regex=cors_origin_regex,
        aws_ui_auth=aws_ui_auth,
        mcp_server_url=mcp_server_url,
        mcp_tools=mcp_tools,
        mcp_toolsets=mcp_toolsets,
        mcp_github_repo=mcp_github_repo,
        bedrock_model_id=bedrock_model_id,
        chat_provider=chat_provider,
        chat_model=chat_model,
        chat_base_url=chat_base_url,
        ai_provider=ai_provider,
        ai_model=ai_model,
    )

    return cfg


@lru_cache(maxsize=None)
def load_config() -> Config:
    """Load configuration from config.yaml with optional env overrides.

    This function is cached so repeated calls avoid re-parsing configuration
    files. Tests and callers that need a fresh configuration can clear the
    cache via ``load_config.cache_clear()``.
    """
    path = _project_config_path()
    data: Dict[str, Any] = {}

    if path.exists():
        try:
            with path.open("r", encoding="utf-8") as f:
                file_data = yaml.safe_load(f) or {}
                if isinstance(file_data, dict):
                    _flatten_dict(file_data, data)
        except yaml.YAMLError as exc:
            logger.exception("Failed to parse config file %s", path)
            raise ConfigValidationError(f"Error parsing config file '{path}': {exc}") from exc
        except OSError as exc:
            logger.exception("Failed to read config file %s", path)
            raise ConfigValidationError(f"Error reading config file '{path}': {exc}") from exc

    return build_config(data)


def validate_config_data(raw: Dict[str, Any], *, check_google_auth: bool = False) -> Config:
    """Validate a config *document* without reading or writing ``config.yaml``.

    ``raw`` is the nested form that would be written to ``config.yaml`` (with
    ``ui``/``auth`` sections intact). It is flattened and built exactly as
    :func:`load_config` would, so anything that would make a later
    :func:`reload_config` fail -- an unknown ``ui.tabs`` key, a non-boolean
    feature flag, an out-of-tree ``audit_dir`` -- raises here instead.

    Callers use this to reject an invalid update *before* persisting it: a bad
    document written to disk would otherwise break every subsequent process
    start, because :func:`load_config` runs at import time.
    """
    data: Dict[str, Any] = {}
    _flatten_dict(deepcopy(raw), data)
    return build_config(data, check_google_auth=check_google_auth)


settings = load_config()
config = settings


def reload_config() -> Config:
    """Reload configuration and update module-level ``config``."""
    global config, settings
    load_config.cache_clear()
    new_config = load_config()
    if isinstance(config, Config):
        allowed_override = config.allowed_emails
        preserve_allowed = getattr(config, "_allowed_emails_overridden", False) and (
            allowed_override != new_config.allowed_emails
        )
        config.__dict__.update(new_config.__dict__)
        if preserve_allowed:
            config.allowed_emails = allowed_override
        else:
            object.__setattr__(config, "_allowed_emails_overridden", False)
        settings = config
        return config
    config = settings = new_config
    return new_config


def demo_identity(default: str = "steve") -> str:
    """Return the configured demo identity or ``default`` when unset."""

    identity = getattr(config, "demo_identity", None)
    if isinstance(identity, str):
        stripped = identity.strip()
        if stripped:
            return stripped
    return default


def local_login_identity(default: Optional[str] = None) -> Optional[str]:
    """Return the configured local login email used when auth is disabled."""

    identity = getattr(config, "local_login_email", None)
    if isinstance(identity, str):
        stripped = identity.strip()
        if stripped:
            return stripped
    return default


def smoke_identity(default: Optional[str] = None) -> str:
    """Return the configured smoke-test identity."""

    identity = getattr(config, "smoke_identity", None)
    if isinstance(identity, str):
        stripped = identity.strip()
        if stripped:
            return stripped
    if default is not None:
        return default
    return demo_identity()


def __getattr__(name: str) -> Any:
    try:
        return getattr(load_config(), name)
    except AttributeError as exc:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}") from exc
