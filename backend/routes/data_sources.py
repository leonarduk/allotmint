"""``GET /data-sources``: the state of every external data feed, for admins (#11621).

Reads configuration, recorded feed status, stored data dates, in-process
cooldowns and bot run records. It never calls a provider and spends no quota.
Cooldowns and news quotas are held per process (on Lambda, per instance).
"""

from __future__ import annotations

import logging
from dataclasses import asdict
from datetime import datetime, timezone
from typing import Callable, Dict, List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from backend.bots.runs import list_runs
from backend.common import feed_status
from backend.common.data_feeds import FEEDS, DisabledReason, Feed, FeedState, disabled_reason, feed_state
from backend.config import config
from backend.logging_setup import sanitise_log_value
from backend.routes import news
from backend.routes.bots import require_admin
from backend.timeseries import boe_rates, cache, fred_series
from backend.timeseries.fetch_stooq_timeseries import stooq_cooldown_seconds

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/data-sources", tags=["data-sources"])


class BotRun(BaseModel):
    id: str
    status: str
    started_at: datetime


class FeedReport(BaseModel):
    id: str
    name: str
    supplies: str
    refreshed_by: str
    action_path: Optional[str] = None
    requires: Optional[str] = None
    configured: Optional[bool] = None
    state: FeedState
    disabled_reason: Optional[DisabledReason] = None
    last_attempt: Optional[str] = None
    last_success: Optional[str] = None
    last_failure: Optional[str] = None
    last_error: Optional[str] = None
    consecutive_failures: int = 0
    newest_data: Optional[str] = None
    cooldown_seconds: int = 0
    quota_used: Optional[int] = None
    quota_limit: Optional[int] = None
    last_bot_run: Optional[BotRun] = None


class DataSourcesResponse(BaseModel):
    generated_at: datetime
    offline_mode: bool
    feeds: List[FeedReport]


def _oldest_newest(dates: List[Optional[str]]) -> Optional[str]:
    """The stalest series' newest date, so one series that stopped is not hidden by the rest."""
    return min((d for d in dates if d), default=None)


def _last_date(frame) -> Optional[str]:
    return None if frame.empty else frame["Date"].max().date().isoformat()


def _boe_newest() -> Optional[str]:
    return _oldest_newest([_last_date(boe_rates.load_boe_series(code)) for code in boe_rates.BOE_SERIES])


def _fred_newest() -> Optional[str]:
    return _oldest_newest([_last_date(fred_series.load_fred_series(code)) for code in fred_series.FRED_SERIES])


def _fx_newest() -> Optional[str]:
    return _oldest_newest([_last_date(cache.load_fx_history(curr)) for curr in cache.fx_reference_currencies()])


_NEWEST_DATA: Dict[str, Callable[[], Optional[str]]] = {"boe": _boe_newest, "fred": _fred_newest, "fx": _fx_newest}


def _newest_data(feed_id: str) -> Optional[str]:
    reader = _NEWEST_DATA.get(feed_id)
    if reader is None:
        return None
    try:
        return reader()
    except Exception as exc:  # an unreadable store must not take the whole page down
        logger.warning("Could not read newest %s data: %s", sanitise_log_value(feed_id), sanitise_log_value(exc))
        return None


def _live_signals(feed_id: str) -> Dict[str, int]:
    """Cooldown and quota counters held by the provider modules in this process."""
    if feed_id == "stooq":
        return {"cooldown_seconds": stooq_cooldown_seconds()}
    return news.provider_signals(feed_id)


def _last_bot_run(feed: Feed) -> Optional[BotRun]:
    if feed.bot_id is None:
        return None
    try:
        runs = list_runs(feed.bot_id, limit=1)
    except Exception as exc:
        logger.warning("Could not read %s runs: %s", sanitise_log_value(feed.bot_id), sanitise_log_value(exc))
        return None
    if not runs:
        return None
    return BotRun(id=feed.bot_id, status=runs[0].status, started_at=runs[0].started_at)


def _report(feed: Feed) -> FeedReport:
    readable = True
    record = feed_status.FeedRecord()
    if feed.tracked:
        try:
            record = feed_status.load_record(feed.id)
        except feed_status.FeedStatusUnavailable as exc:
            logger.warning("Could not read feed status %s: %s", sanitise_log_value(feed.id), sanitise_log_value(exc))
            readable = False
    newest = _newest_data(feed.id)
    signals = _live_signals(feed.id)
    state = feed_state(feed, config, record, newest_data=newest, cooldown_seconds=signals.get("cooldown_seconds", 0))
    if not readable and state not in ("disabled", "not_configured"):
        state = "unknown"
    return FeedReport(
        id=feed.id,
        name=feed.name,
        supplies=feed.supplies,
        refreshed_by=feed.refreshed_by,
        action_path=feed.action_path,
        requires=feed.requires,
        configured=None if feed.configured is None else feed.configured(config),
        state=state,
        disabled_reason=disabled_reason(feed, config),
        newest_data=newest,
        last_bot_run=_last_bot_run(feed),
        cooldown_seconds=signals.get("cooldown_seconds", 0),
        quota_used=signals.get("quota_used"),
        quota_limit=signals.get("quota_limit"),
        **asdict(record),
    )


@router.get("", response_model=DataSourcesResponse, dependencies=[Depends(require_admin)])
def data_sources() -> DataSourcesResponse:
    """Every external data feed with its configuration, state and last results."""
    feed_status.flush()
    return DataSourcesResponse(
        generated_at=datetime.now(timezone.utc),
        offline_mode=bool(config.offline_mode),
        feeds=[_report(feed) for feed in FEEDS],
    )
