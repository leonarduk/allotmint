"""The external data feeds the app depends on, and how to judge their state (#11621).

:data:`FEEDS` is the inventory behind the Data sources page. Nothing here talks
to a provider: state comes from configuration, the records kept by
:mod:`backend.common.feed_status` and signals the caller has already read.
Key requirements name environment variables; their values are never returned.
"""

from __future__ import annotations

import importlib.util
import os
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any, Callable, Dict, Literal, Optional, Tuple

from backend.common.feed_status import FeedRecord
from backend.config import Config

FeedState = Literal[
    "ok", "stale", "failing", "cooling_down", "disabled", "not_configured", "never_run", "not_tracked", "unknown"
]
DisabledReason = Literal["offline", "setting_off"]


@dataclass(frozen=True)
class Feed:
    id: str
    name: str
    supplies: str
    refreshed_by: str
    # Page that can act on this feed.
    action_path: Optional[str] = None
    # What must be set, by name; ``None`` when the feed needs nothing.
    requires: Optional[str] = None
    configured: Optional[Callable[[Config], bool]] = None
    # ``False`` when a config switch has the feed turned off.
    enabled: Optional[Callable[[Config], bool]] = None
    # Whether offline mode stops this feed.
    offline_applies: bool = False
    # ``False``: nothing records this feed's requests, so only its configuration is known.
    tracked: bool = True
    bot_id: Optional[str] = None
    failure_threshold: int = 3
    # Stale when the last success, or the newest stored data, is older than this.
    stale_success_days: Optional[int] = None
    stale_data_days: Optional[int] = None


def _env_set(*names: str) -> Callable[[Config], bool]:
    return lambda _cfg: all(os.getenv(name) for name in names)


def _alpha_key(cfg: Config) -> bool:
    return bool(cfg.alpha_vantage_key)


def _pro_installed(_cfg: Config) -> bool:
    return importlib.util.find_spec("allotmint_pro") is not None


def _data_sync_configured(_cfg: Config) -> bool:
    token = os.getenv("DATA_SYNC_GITHUB_TOKEN") or os.getenv("DATA_SYNC_TOKEN_PARAMETER")
    return bool(os.getenv("DATA_SYNC_REPO") and token)


# ``Dict[str, Any]``: mypy cannot check a ``**`` splat of mixed value types.
_PRICE: Dict[str, Any] = {"offline_applies": True, "action_path": "/dataadmin"}
_NEWS: Dict[str, Any] = {"refreshed_by": "On request, cached"}
_FUNDS: Dict[str, Any] = {"refreshed_by": "Fund upkeep run, admin refresh"}

FEEDS: Tuple[Feed, ...] = (
    Feed(
        "yahoo-prices",
        "Yahoo Finance price history",
        "Primary daily prices, with dividends and splits",
        "Price refresh, cache misses",
        bot_id="price-refresh",
        stale_success_days=4,
        **_PRICE,
    ),
    Feed(
        "yahoo-quotes",
        "Yahoo Finance quotes",
        "Live quotes and market indexes",
        "On request",
        offline_applies=True,
    ),
    Feed(
        "yahoo-dividends",
        "Yahoo Finance dividends",
        "Declared dividends for held tickers",
        "Dividend refresh",
        action_path="/bots",
        offline_applies=True,
        bot_id="dividend-refresh",
    ),
    Feed("stooq", "Stooq", "Fills gaps in price history", "Price fallback", **_PRICE),
    Feed(
        "alphavantage-prices",
        "Alpha Vantage prices",
        "Fills gaps in price history",
        "Price fallback",
        requires="ALPHA_VANTAGE_KEY",
        configured=_alpha_key,
        enabled=lambda cfg: bool(cfg.alpha_vantage_enabled),
        **_PRICE,
    ),
    Feed("ft", "FT Markets", "Fund prices by ISIN, last-resort prices", "Price fallback", **_PRICE),
    Feed(
        "fx",
        "Yahoo Finance FX",
        "Exchange rates used to convert prices",
        "Price refresh",
        action_path="/support",
        offline_applies=True,
        bot_id="price-refresh",
        stale_success_days=4,
        stale_data_days=6,
    ),
    Feed(
        "boe",
        "Bank of England",
        "Bank Rate and gilt yields",
        "Price refresh",
        action_path="/bots",
        offline_applies=True,
        bot_id="price-refresh",
        failure_threshold=1,
        stale_data_days=6,
    ),
    Feed(
        "fred",
        "FRED",
        "Corporate credit spreads",
        "Price refresh",
        action_path="/bots",
        offline_applies=True,
        bot_id="price-refresh",
        failure_threshold=1,
        stale_data_days=7,
    ),
    Feed(
        "news-alphavantage",
        "Alpha Vantage news",
        "Headlines",
        requires="ALPHA_VANTAGE_KEY",
        configured=_alpha_key,
        **_NEWS,
    ),
    Feed("news-yahoo", "Yahoo Finance news", "Headlines", **_NEWS),
    Feed("news-google", "Google News", "Headlines", **_NEWS),
    Feed("morningstar", "Morningstar", "Fund look-through and listing ids", **_FUNDS),
    Feed("justetf", "justETF", "Fund look-through", **_FUNDS),
    Feed("spdr", "SPDR holdings files", "Full fund holdings", **_FUNDS),
    Feed(
        "trust-nav",
        "Investment trust NAV pages",
        "Net asset value per share (allotmint-pro)",
        "Daily NAV refresh",
        requires="allotmint-pro",
        configured=_pro_installed,
        enabled=lambda cfg: bool(cfg.nav_refresh_enabled),
        offline_applies=True,
        failure_threshold=1,
        stale_success_days=4,
    ),
    Feed(
        "fundamentals",
        "Fundamentals",
        "Screener and valuation data (allotmint-pro)",
        "On request, cached",
        requires="allotmint-pro",
        configured=_pro_installed,
        tracked=False,
    ),
    Feed(
        "brave-search",
        "Brave Search",
        "Finds fund factsheets for charge proposals",
        "Fund upkeep run",
        requires="ALLOTMINT_MCP_BRAVE_API_KEY",
        configured=_env_set("ALLOTMINT_MCP_BRAVE_API_KEY"),
    ),
    Feed(
        "moneyhub",
        "Moneyhub",
        "Open Banking transactions",
        "On demand",
        requires="MONEYHUB_CLIENT_ID, MONEYHUB_CLIENT_SECRET",
        configured=_env_set("MONEYHUB_CLIENT_ID", "MONEYHUB_CLIENT_SECRET"),
        tracked=False,
    ),
    Feed(
        "alpaca",
        "Alpaca",
        "Broker trade import",
        "Trades task",
        requires="ALPACA_KEY, ALPACA_SECRET",
        configured=_env_set("ALPACA_KEY", "ALPACA_SECRET"),
        tracked=False,
    ),
    Feed(
        "github-data-sync",
        "GitHub data sync",
        "Data repository sync",
        "On demand",
        action_path="/support",
        requires="DATA_SYNC_REPO and a GitHub token",
        configured=_data_sync_configured,
        tracked=False,
    ),
)


def disabled_reason(feed: Feed, cfg: Config) -> Optional[DisabledReason]:
    if feed.offline_applies and cfg.offline_mode:
        return "offline"
    if feed.enabled is not None and not feed.enabled(cfg):
        return "setting_off"
    return None


def _age_days(value: str, today: date) -> int:
    return (today - date.fromisoformat(value[:10])).days


def _is_stale(feed: Feed, record: FeedRecord, newest_data: Optional[str], today: date) -> bool:
    if feed.stale_data_days is not None and newest_data:
        if _age_days(newest_data, today) > feed.stale_data_days:
            return True
    if feed.stale_success_days is not None and record.last_success:
        return _age_days(record.last_success, today) > feed.stale_success_days
    return False


def _is_failing(feed: Feed, record: FeedRecord) -> bool:
    if record.consecutive_failures >= feed.failure_threshold:
        return True
    # A feed that has only ever failed is not healthy, whatever the threshold.
    return record.consecutive_failures > 0 and record.last_success is None


def feed_state(
    feed: Feed,
    cfg: Config,
    record: FeedRecord,
    *,
    newest_data: Optional[str] = None,
    cooldown_seconds: int = 0,
    today: Optional[date] = None,
) -> FeedState:
    """The one word shown for ``feed``; earlier checks win."""
    if disabled_reason(feed, cfg):
        return "disabled"
    if feed.configured is not None and not feed.configured(cfg):
        return "not_configured"
    if not feed.tracked:
        return "not_tracked"
    if cooldown_seconds > 0:
        return "cooling_down"
    if _is_failing(feed, record):
        return "failing"
    if _is_stale(feed, record, newest_data, today or datetime.now(timezone.utc).date()):
        return "stale"
    return "ok" if record.last_attempt else "never_run"
