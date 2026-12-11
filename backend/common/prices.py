"""
Price utilities driven entirely by the live portfolio universe
(no securities.csv required).  Persists a JSON snapshot with:

    {
      "TICKER": {
        "last_price":      ...,
        "price_currency":  "GBP" | None,
        "change_7d_pct":   ...,
        "change_30d_pct":  ...,
        "change_90d_pct":  ...,
        "change_180d_pct": ...,
        "change_1y_pct":   ...,
        "last_price_date": "YYYY-MM-DD",
        "last_price_time": "YYYY-MM-DDTHH:MM:SSZ",
        "is_stale":        true
      },
      ...
    }

Note on price_currency semantics
---------------------------------
* ``load_live_prices`` returns GBP-normalised prices, so live snapshots emit
  ``price_currency = "GBP"``.
* ``_load_latest_closes`` also returns GBP-normalised prices, so fallback
  snapshots emit ``price_currency = "GBP"``.

Note on scaling (#8923)
-----------------------
The persisted snapshot (``latest_prices.json``, local and S3) stores
**scaled** GBP values. Write path: :func:`refresh_prices` ->
:func:`get_price_snapshot` -> ``holding_utils.load_latest_closes`` /
``holding_utils.load_live_prices``, which both multiply by
``get_scaling_override`` (``data/scaling_overrides.json``) before the value
becomes ``last_price``; :func:`refresh_prices` then writes it to
``config.prices_json`` and, in AWS, :func:`_upload_snapshot_to_s3`. This
differs from the cached meta timeseries, which stay raw and are scaled at
read time.

A change to the override table therefore only reaches the snapshot when
:func:`refresh_prices` runs again with the new table. On deploy that is
guaranteed in order: ``backend/Dockerfile.lambda`` copies ``data/`` (the
table included) into the Lambda image, and the CDK image asset hash covers
``data/``, so a table change gives ``PriceRefreshLambda`` a new ``ImageUri``
and CDK publishes a new ``currentVersion``. Caveat: before the image build,
the "Sync data from S3" step of ``.github/workflows/deploy-lambda.yml`` runs
``aws s3 sync`` from ``DATA_BUCKET`` into ``data/``, which would overwrite
any file the bucket also holds. That step passes
``--exclude "*scaling_overrides.json"``, which skips that file at any depth,
including the bucket-root copy that would land on ``data/scaling_overrides.json``
(the only path the table is read from). The image therefore carries the git-tracked table; a
post-deploy check of the snapshot's content is tracked in #10352. The CDK
``PriceRefreshOnDeploy`` Trigger (``cdk/stacks/backend_lambda_stack.py``,
REQUEST_RESPONSE) has that ``currentVersion`` as its ``HandlerArn``, as does
the ``live`` alias (pinned by
``cdk/tests/test_backend_lambda_stack.py::test_price_refresh_trigger_and_alias_bind_to_current_version``),
so it re-runs on the new version during ``cdk deploy BackendLambdaStack``,
and the "Warm price snapshot" step of ``.github/workflows/deploy-lambda.yml``
invokes its ``live`` alias again after the deploy. The ``DailyPriceRefresh``
schedule repeats it daily, so no extra regeneration step is needed.

Runtime caveat: on Lambda ``data_root`` is ``/tmp/data``
(``config.lambda.yaml``), and a ``scaling_overrides.json`` there is overlaid
on the bundled table and wins on conflicts
(``timeseries_helpers._scaling_override_paths``). Nothing in the backend
writes that file into ``/tmp/data`` today, so the bundled git table applies;
anything that starts copying a bucket table there must carry the same fixes,
or it silently undoes them in the snapshot.

Note on is_stale semantics (#8595)
----------------------------------
* A live quote is fresh while its timestamp is under 15 minutes old.
  Once its market has closed (Yahoo ``marketState`` other than ``REGULAR``)
  the quote is the last trade of the latest completed session, so it is also
  fresh when dated on or after the latest completed trading day (#10929);
  otherwise the scheduled after-close refresh would flag every entry stale.
  An unknown market state keeps the 15-minute rule.
* A last close is fresh when it is from the latest completed trading day
  (``PricingDateCalculator.reporting_date``); older closes are stale.
  ``last_price_date`` carries the close's own date so consumers can show it.
* A live quote reports the latest trading day as ``last_price_date`` (the
  day its 7/30-day changes are anchored to); ``last_price_time`` carries the
  quote's own timestamp.
* An entry with no price reports ``last_price_date = None``.
* When no price is available, ``price_currency`` is ``None``.
"""

from __future__ import annotations

import contextvars
import json
import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Dict, Iterable, Iterator, List, Optional

import pandas as pd

from backend import price_triggers
from backend.common import feed_status, instrument_api, portfolio_utils, refresh_progress, refresh_single_flight
from backend.common.constants import PRICE_CHANGE_WINDOWS
from backend.common.holding_utils import gbp_close_from_frame, load_live_prices
from backend.common.holding_utils import load_latest_closes as _load_latest_closes
from backend.common.numeric_utils import is_nan
from backend.common.peak_drop_alerts import check_peak_drop_alerts
from backend.common.portfolio_drawdown_alerts import check_portfolio_drawdown_alerts
from backend.common.portfolio_loader import list_portfolios
from backend.common.portfolio_utils import (
    DATA_BUCKET_ENV,
    PRICES_S3_KEY,
    check_price_alerts,
    list_all_unique_tickers,
    refresh_snapshot_in_memory,
)
from backend.common.refresh_extra import extra_refresh_tickers

# ──────────────────────────────────────────────────────────────
# Local imports
# ──────────────────────────────────────────────────────────────
from backend.config import config
from backend.data_quality import price_scale
from backend.logging_setup import sanitise_log_value
from backend.timeseries.boe_rates import refresh_boe_series
from backend.timeseries.cache import (
    cache_only,
    load_meta_timeseries,
    load_meta_timeseries_range,
    map_in_caller_context,
    refresh_fx_cache_for_tickers,
)
from backend.timeseries.fred_series import refresh_fred_series
from backend.utils.pricing_dates import PricingDateCalculator
from backend.utils.timeseries_helpers import _nearest_weekday

logger = logging.getLogger(__name__)

# Scopes refresh_progress reporting to the exact call chain started by
# refresh_prices(), rather than to get_price_snapshot's signature: other
# callers of get_price_snapshot (there are none today, but the contract
# should hold regardless) keep their normal signature and simply never opt
# in, so they can't corrupt an in-flight refresh's progress with an
# unrelated, differently-sized ticker list. Thread-local by construction
# (a plain synchronous call within refresh_prices()'s own worker thread),
# so concurrent requests on other threads are unaffected.
_REPORT_PROGRESS: contextvars.ContextVar[bool] = contextvars.ContextVar("refresh_progress_reporting", default=False)


@contextmanager
def _reporting_progress() -> Iterator[None]:
    token = _REPORT_PROGRESS.set(True)
    try:
        yield
    finally:
        _REPORT_PROGRESS.reset(token)


def _close_on(sym: str, exch: str, d: date) -> Optional[float]:
    """Fetch the close price in GBP for ``sym.exch`` on or nearest before ``d``.

    Goes through :func:`gbp_close_from_frame`, as the latest close and live
    quote do, so the scaling override, pence handling and FX match the price it
    is compared with. A different path here showed -99% changes (#11649).
    """

    snap = _nearest_weekday(d, forward=False)
    df = load_meta_timeseries_range(sym, exch, start_date=snap, end_date=snap)
    if df is None or df.empty:
        return None

    try:
        priced = gbp_close_from_frame(df.iloc[:1], sym, exch, f"{sym}.{exch}", {})
    except (ValueError, TypeError) as exc:
        logger.warning("Unusable close for %s: %s", sanitise_log_value(f"{sym}.{exch}"), sanitise_log_value(exc))
        return None

    return None if priced is None else priced[0]


LIVE_QUOTE_MAX_AGE = timedelta(minutes=15)
# Yahoo marketState while the regular session is trading (yahoo_chart.market_state).
_MARKET_OPEN_STATE = "REGULAR"


def _live_quote_is_stale(
    ts: Optional[datetime],
    market_state: Optional[str],
    now: datetime,
    last_trading_day: date,
) -> bool:
    """Whether a live quote taken at ``ts`` is stale at ``now`` (#8595, #10929).

    While the market is open (or its state is unknown) a quote is stale once
    it is more than :data:`LIVE_QUOTE_MAX_AGE` old. Once the market has
    closed, the quote is the last trade of the latest session: it is fresh
    when dated on or after ``last_trading_day`` (the latest completed trading
    day) and stale only when older, matching the rule for last closes.
    """
    if ts is None:
        return True
    if now - ts <= LIVE_QUOTE_MAX_AGE:
        return False
    # An unknown state (None, blank or not a string) keeps the 15-minute rule.
    if not isinstance(market_state, str) or market_state.strip().upper() in ("", _MARKET_OPEN_STATE):
        return True
    return ts.date() < last_trading_day


def get_price_snapshot(tickers: List[str]) -> Dict[str, Dict]:
    """Return last price and 7/30 day % changes for each ticker.

    Uses cached meta timeseries data; callers are responsible for priming the
    cache via ``fetch_meta_timeseries`` beforehand. Missing data results in
    ``None`` values so downstream consumers can skip incomplete entries.

    ``price_currency`` reflects the *actual* currency of ``last_price``:
    - Live-price path: ``load_live_prices`` already converts to GBP → "GBP".
    - Last-close fallback: ``_load_latest_closes`` already converts to GBP
      → "GBP".
    - No-data path: ``None`` (last_price is also None; consumers should skip).

    Reports ``refresh_progress`` for its ``_load_latest_closes`` call only
    when invoked through :func:`refresh_prices`'s ``_reporting_progress``
    context — see the module-level note there for why this is scoped by
    context rather than by a parameter here.
    """

    calc = PricingDateCalculator(today=date.today(), weekday_func=_nearest_weekday)
    last_trading_day = calc.reporting_date
    latest_kwargs = {"report_progress": True} if _REPORT_PROGRESS.get() else {}
    latest_closes = _load_latest_closes(list(tickers), **latest_kwargs)
    latest = {key: price for key, (price, _close_date) in latest_closes.items()}
    live = load_live_prices(list(tickers))
    now = datetime.now(UTC)

    snapshot: Dict[str, Dict] = {}
    for full in tickers:
        live_info = live.get(full.upper())
        last_close, close_date = latest_closes.get(full, (None, None))
        price = None
        ts: Optional[datetime] = None
        price_date: Optional[date] = None
        is_stale = True
        # price_currency tracks the currency denomination of `price`.
        # Both live and last-close sources are GBP-normalised at this point.
        # None means no price data was available at all.
        price_currency: Optional[str]

        if live_info:
            live_price = live_info.get("price")
            price = float(live_price) if live_price is not None else None
            if is_nan(price):
                price = None
            ts = live_info.get("timestamp")
            is_stale = _live_quote_is_stale(ts, live_info.get("market_state"), now, last_trading_day)
            # Live quotes are dated by the trading day their 7/30-day changes
            # are anchored to; last_price_time carries the quote's own time.
            price_date = last_trading_day
            # load_live_prices converts to GBP internally
            price_currency = "GBP"
        elif not is_nan(last_close):
            price = float(last_close)
            # A close from the latest completed trading day is fresh; only an
            # older (or undated) close is stale (#8595). A close dated after
            # the trading day (feed clock ahead of ours) is not older, so fresh.
            price_date = close_date
            is_stale = close_date is None or close_date < last_trading_day
            # _load_latest_closes already normalises to GBP.
            price_currency = "GBP"
        else:
            # No price data available. Emit None so consumers can distinguish
            # "priced at GBP" from "no data" without guessing.
            price_currency = None

        info = {
            "last_price": price,
            "price_currency": price_currency,
            **{key: None for key in PRICE_CHANGE_WINDOWS},
            "last_price_date": price_date.isoformat() if price is not None and price_date else None,
            "last_price_time": ts.isoformat().replace("+00:00", "Z") if ts else None,
            "is_stale": is_stale,
        }

        if price is not None:
            resolved = instrument_api._resolve_full_ticker(full, latest)
            if resolved:
                sym, exch = resolved
            else:
                sym = full.split(".", 1)[0]
                exch = "L"
                logger.debug("Could not resolve exchange for %s; defaulting to L", full)

            for key, days in PRICE_CHANGE_WINDOWS.items():
                px_then = _close_on(sym, exch, calc.reporting_date - timedelta(days=days))
                if px_then not in (None, 0):
                    info[key] = (float(price) / px_then - 1.0) * 100.0

        snapshot[full] = info

    return snapshot


# ──────────────────────────────────────────────────────────────
# Securities universe : derived from portfolios
# ──────────────────────────────────────────────────────────────
def _resolve_instrument_type(ticker: str, holding: Optional[Dict] = None) -> Optional[str]:
    """Resolve ``instrument_type`` for ``ticker`` from canonical metadata.

    Raw holding documents -- including the ones produced by the supported
    CSV-import and transaction-rebuild paths -- usually do not carry
    ``instrument_type``, and default Screener watchlist symbols may have no
    holding at all. Canonical instrument metadata (with its camelCase and
    ``asset_class`` fallbacks) is therefore the primary source; the raw
    holding value is only used when canonical metadata has nothing.
    """

    from backend.common.instrument_classification import resolve_instrument_type
    from backend.common.instruments import get_instrument_meta, resolve_instrument_ticker

    resolved_ticker = resolve_instrument_ticker(ticker, create_missing=False) or ticker
    meta = get_instrument_meta(resolved_ticker) or {}
    # Case-insensitive asset-class fallback: legacy "Equity" == "equity" (#9196).
    resolved = resolve_instrument_type(meta)
    if resolved:
        return resolved
    if holding is not None:
        return holding.get("instrument_type")
    return None


def _build_securities_from_portfolios() -> Dict[str, Dict]:
    securities: Dict[str, Dict] = {}
    portfolios = list_portfolios()
    logger.debug("Loaded %d portfolios", len(portfolios))
    for pf in portfolios:
        for acct in pf.get("accounts", []):
            for h in acct.get("holdings", []):
                tkr = (h.get("ticker") or "").upper()
                if not tkr:
                    continue
                securities[tkr] = {
                    "ticker": tkr,
                    "name": h.get("name", tkr),
                    "instrument_type": _resolve_instrument_type(tkr, h),
                }
    return securities


# Not built eagerly at import time / on every call: _build_securities_from_portfolios()
# does a full portfolios/accounts/holdings scan plus a _resolve_instrument_type()
# lookup (potential S3 GetObject) per distinct holding ticker. Without caching,
# a screener request iterating ~500 result rows -- each calling get_security_meta()
# once -- reran that full rebuild up to 500x per request. Cached lazily on first
# use per process, mirroring the _SECURITIES precedent in portfolio_utils.py.
_SECURITIES: Dict[str, Dict] | None = None
# RLock (not Lock): _build_securities_from_portfolios() calls into
# list_portfolios(), and a future change could end up calling get_security_meta()
# again before _SECURITIES is set. A plain Lock would deadlock that case; RLock
# lets the same thread re-enter.
_SECURITIES_LOCK = threading.RLock()


def get_security_meta(ticker: str) -> Optional[Dict]:
    """Return metadata derived from latest portfolios, cached per process.

    Falls back to canonical instrument metadata for tickers that are not
    held in any portfolio at all (e.g. watchlist-only Screener symbols), so
    callers still receive a resolvable ``instrument_type`` for them.
    """
    global _SECURITIES
    if _SECURITIES is None:
        with _SECURITIES_LOCK:
            if _SECURITIES is None:
                _SECURITIES = _build_securities_from_portfolios()
    t = ticker.upper()
    meta = _SECURITIES.get(t)
    if meta:
        return meta
    instrument_type = _resolve_instrument_type(t)
    if instrument_type is None:
        return None
    return {"ticker": t, "name": t, "instrument_type": instrument_type}


# ──────────────────────────────────────────────────────────────
# In-memory latest-price cache (GBP closes only)
# ──────────────────────────────────────────────────────────────
_price_cache: Dict[str, float] = {}


def get_price_gbp(ticker: str) -> Optional[float]:
    """Return the cached last close in GBP, or None if unseen."""
    return _price_cache.get(ticker.upper())


# ──────────────────────────────────────────────────────────────
# Refresh logic
# ──────────────────────────────────────────────────────────────
def refresh_universe() -> List[str]:
    """Return every ticker the scheduled price refresh keeps fresh.

    That is held tickers (real and virtual portfolios), tickers watched by an
    enabled price trigger, and any extra tickers listed for the refresh
    (:mod:`backend.common.refresh_extra`, #10624). A cached series outside this
    set is never refreshed, which the Data Quality report uses to tell a
    failing refresh apart from an orphaned cache file (#8599).
    """
    # Never raises: an unreadable or malformed list means no extras.
    return sorted(set(held_and_watched_tickers()) | set(extra_refresh_tickers()))


def held_and_watched_tickers() -> List[str]:
    """Held and trigger-watched tickers: what the manual refresh prices (#11952)."""
    tickers: List[str] = list_all_unique_tickers()
    try:
        # Watched tickers are priced too so a trigger on a non-held ticker can fire.
        tickers = sorted(set(tickers) | set(price_triggers.watched_tickers()))
    except Exception as exc:  # trigger problems must not fail the price refresh
        logger.error("Could not load price trigger tickers: %s", sanitise_log_value(exc))
    return tickers


def put_empty_snapshot_if_absent(client, bucket: str) -> bool:
    """Write ``{}`` to ``PRICES_S3_KEY`` only if no snapshot exists; return whether it wrote.

    Uses an S3 conditional write (``IfNoneMatch="*"``), so the existence check
    and the write are one atomic call: a missing key is always created (the
    post-deploy check needs it, #3685) and an existing snapshot -- however it
    got there -- is never replaced with ``{}`` (#8805). Other errors raise.
    """
    try:
        client.put_object(
            Bucket=bucket,
            Key=PRICES_S3_KEY,
            Body=b"{}",
            ContentType="application/json",
            IfNoneMatch="*",
        )
        return True
    except Exception as exc:
        code = str(getattr(exc, "response", {}).get("Error", {}).get("Code", ""))
        # 412: the key exists. 409: a concurrent write to the key won the race.
        if code in {"PreconditionFailed", "412", "ConditionalRequestConflict", "409"}:
            return False
        raise


def _upload_snapshot_to_s3(merged: Dict) -> None:
    """Upload ``merged`` as the shared snapshot, never replacing one with ``{}``.

    The key must always exist after a refresh so post-deploy checks don't wait
    forever (#3685). But an empty ``merged`` -- nothing fetched and no local
    seed, the normal case in a fresh Lambda container -- is only written when
    no snapshot exists yet (an atomic conditional write); overwriting a good
    snapshot with ``{}`` left every holding without a snapshot price (#8805).
    """
    _s3_bucket = os.getenv(DATA_BUCKET_ENV)
    if not _s3_bucket:
        logger.warning("DATA_BUCKET not set; skipping S3 upload of price snapshot")
        return
    try:
        import boto3  # type: ignore

        client = boto3.client("s3")
        if not merged:
            if put_empty_snapshot_if_absent(client, _s3_bucket):
                logger.warning("No prices fetched; seeded an empty S3 price snapshot because none existed")
            else:
                logger.error("No prices fetched; keeping the existing S3 price snapshot rather than uploading {}")
            return
        client.put_object(
            Bucket=_s3_bucket,
            Key=PRICES_S3_KEY,
            Body=json.dumps(merged, indent=2).encode("utf-8"),
            ContentType="application/json",
        )
        logger.info(
            "Uploaded price snapshot to s3://%s/%s", sanitise_log_value(_s3_bucket), sanitise_log_value(PRICES_S3_KEY)
        )
    except Exception as exc:
        if merged:
            # The previous snapshot, if any, is still in place.
            logger.warning("Failed to upload price snapshot to S3: %s", sanitise_log_value(exc))
        else:
            # The conditional seed failed for a reason other than "key exists", so
            # the key may be missing and the post-deploy check will fail (#3685, #8943).
            logger.error(
                "Failed to seed a missing S3 price snapshot; the key may not exist: %s", sanitise_log_value(exc)
            )


def _refresh_reference_data(tickers: List[str]) -> None:
    """Refresh the FX cache and the stored Bank of England and FRED series alongside the prices.

    Page requests convert non-GBP closes from the FX cache only (#7917), and
    MCP tools read FX history, BoE rates (#9322) and FRED credit spreads
    (#10602) from the data root only.
    A failure here must not stop the price snapshot being persisted.
    """
    try:
        refresh_fx_cache_for_tickers(tickers)
    except Exception as exc:
        logger.warning("FX cache refresh failed: %s", sanitise_log_value(exc))
    if config.offline_mode:
        return
    try:
        refresh_boe_series()
    except Exception as exc:
        logger.warning("Bank of England rates refresh failed: %s", sanitise_log_value(exc))
    try:
        refresh_fred_series()
    except Exception as exc:
        logger.warning("FRED credit-spread refresh failed: %s", sanitise_log_value(exc))


# Calendar days of cached closes read per ticker for the refresh-time move check.
_MOVE_CHECK_DAYS = 10


def _latest_move_suspect(full: str) -> Optional[Dict]:
    """The latest day-on-day move of ``full`` if it exceeds its threshold (#8602)."""
    from backend.common.instruments import get_instrument_meta

    resolved = instrument_api._resolve_full_ticker(full, {})
    if not resolved:
        return None
    sym, exch = resolved
    with cache_only():
        closes = price_scale.close_series(load_meta_timeseries(sym, exch, _MOVE_CHECK_DAYS))
    threshold = price_scale.large_move_threshold(get_instrument_meta(f"{sym}.{exch}"))
    step = price_scale.latest_move(closes, threshold)
    return None if step is None else {"ticker": f"{sym}.{exch}", "threshold": threshold, **step}


def log_large_move_suspects(tickers: Iterable[str]) -> List[Dict]:
    """Warn about each ticker whose latest close moved more than its threshold (#8602).

    Detection only: reads the cached series and never alters prices. Runs at
    the end of every refresh so a bad override or unit mismatch (e.g. ADM.L's
    10x step, #8597 / PR #8598) shows in the refresh log the day it lands; the
    Data Quality page's ``LARGE_DAILY_MOVE`` check covers the full history.
    """
    suspects: List[Dict] = []
    for full in tickers:
        try:
            suspect = _latest_move_suspect(full)
        except Exception as exc:  # a detector failure must not fail the refresh
            logger.warning("Large-move check failed for %s: %s", sanitise_log_value(full), sanitise_log_value(exc))
            continue
        if suspect is None:
            continue
        suspects.append(suspect)
        move = (
            f"{(suspect['ratio'] - 1.0) * 100.0:+.0f}% on {suspect['date']} "
            f"({suspect['previous']:g} -> {suspect['value']:g}), "
            f"above its {suspect['threshold'] * 100.0:.0f}% threshold"
        )
        logger.warning(
            "Price move suspect: %s moved %s",
            sanitise_log_value(suspect["ticker"]),
            sanitise_log_value(move),
        )
    return suspects


def _unpriced_reason(entry: Optional[Dict]) -> Optional[str]:
    """Why a snapshot entry can't be persisted, or ``None`` when it can."""
    if entry is None:
        return "missing from snapshot"
    price = entry.get("last_price")
    if price is None or pd.isna(price):
        return "no price returned"
    if price <= 0:
        return f"non-positive price {price}"
    return None


def _unpriced_reasons(tickers: List[str], snapshot: Dict, previous: Dict) -> Dict[str, str]:
    """Return ``{ticker: reason}`` for every ticker the refresh could not price (#8595).

    These tickers keep their previous cached price, which goes stale; naming
    them, with the age of the price they keep (from ``previous``, the snapshot
    on disk), lets the refresh job's logs say which series failed and why.
    """
    reasons: Dict[str, str] = {}
    for t in tickers:
        reason = _unpriced_reason(snapshot.get(t))
        if reason is None:
            continue
        kept = previous.get(t)
        kept_date = kept.get("last_price_date") if isinstance(kept, dict) else None
        reasons[t] = f"{reason}; keeping price from {kept_date}" if kept_date else f"{reason}; no previous price"
    return reasons


def refresh_prices(include_extra: bool = True) -> Dict:
    """
    Pulls latest close, 7- and 30-day % moves for every ticker in
    the current portfolios.  Writes to JSON and updates the cache.
    Tickers it could not price are logged and returned under ``unpriced``.

    ``include_extra=False`` prices only held and watched tickers and keeps the
    saved prices of all others. Only one refresh runs at a time: a call that an
    in-progress run covers waits for it and returns its result (#11952).
    """
    return refresh_single_flight.run_exclusive(include_extra, lambda: run_price_refresh(include_extra))


def run_price_refresh(include_extra: bool) -> Dict:
    """One refresh without the single-run guard; call through :func:`refresh_prices`
    or as a :mod:`backend.common.refresh_single_flight` job."""
    tickers = refresh_universe() if include_extra else held_and_watched_tickers()
    if not tickers:
        # Nothing held or watched is almost always a discovery failure (e.g.
        # owners hidden from a user-less job, #8805), not a real empty book.
        logger.error("Price refresh universe is empty: no held or watched tickers found")
    logger.info("Updating price snapshot for: %s", [sanitise_log_value(t) for t in tickers])

    # ``running`` spans the whole job -- snapshot, FX/reference data and
    # persistence -- and is cleared even if any step raises (#8056).
    refresh_progress.start(len(tickers))
    try:
        return _snapshot_and_persist(tickers, partial=not include_extra)
    finally:
        refresh_progress.finish()
        # A Lambda may freeze after this run, so write what its fetches recorded.
        feed_status.flush()


def _read_shared_snapshot() -> Optional[Dict]:
    """The S3 price snapshot, ``{}`` if there is none yet, ``None`` if it cannot be read."""
    bucket = os.getenv(DATA_BUCKET_ENV)
    if not bucket:
        return {}
    try:
        import boto3  # type: ignore

        body = boto3.client("s3").get_object(Bucket=bucket, Key=PRICES_S3_KEY)["Body"]
        data = json.loads(body.read().decode("utf-8"))
        return data if isinstance(data, dict) else None
    except Exception as exc:
        if str(getattr(exc, "response", {}).get("Error", {}).get("Code", "")) == "NoSuchKey":
            return {}
        logger.warning("Could not read the S3 price snapshot: %s", sanitise_log_value(exc))
        return None


def _with_saved_prices(on_disk: Dict, shared: Optional[Dict]) -> Dict:
    """``on_disk`` plus newer or missing prices from memory and S3.

    A partial refresh writes back more tickers than it fetched, so its base must
    hold every saved price: a fresh container's file may not (#11952).
    """
    in_memory = {t: v for t, v in portfolio_utils._PRICE_SNAPSHOT.items() if v}
    base = portfolio_utils._merge_snapshot_keep_newer(on_disk, in_memory)
    return portfolio_utils._merge_snapshot_keep_newer(base, shared or {})


def _run_alert_checks(snapshot: Dict) -> None:
    """Run the alert checks after a refresh; prices are already saved, so none of them may fail it."""
    try:
        check_price_alerts()
    except Exception as exc:  # per-owner cost-basis alerts (#12080)
        logger.warning("Cost-basis alert check failed: %s", sanitise_log_value(exc))
    try:
        price_triggers.evaluate({t: (info or {}).get("last_price") for t, info in snapshot.items()})
    except Exception as exc:
        logger.error("Price trigger evaluation failed: %s", sanitise_log_value(exc))
    try:
        check_peak_drop_alerts()
    except Exception as exc:  # the optional fall-from-peak check (#11471)
        logger.warning("Fall-from-peak alert check failed: %s", sanitise_log_value(exc))
    try:
        check_portfolio_drawdown_alerts()
    except Exception as exc:  # the optional portfolio fall-from-high check (#12080)
        logger.warning("Portfolio fall-from-high alert check failed: %s", sanitise_log_value(exc))


def _snapshot_and_persist(tickers: List[str], partial: bool = False) -> Dict:
    """Body of :func:`run_price_refresh`: fetch, persist and publish the snapshot."""
    with _reporting_progress():
        snapshot = get_price_snapshot(tickers)

    _refresh_reference_data(tickers)
    log_large_move_suspects(tickers)

    # ---- persist to disk --------------------------------------------------
    if not config.prices_json:
        raise RuntimeError("config.prices_json not configured")
    path = Path(config.prices_json)
    path.parent.mkdir(parents=True, exist_ok=True)

    # Merge strategy: only write entries where we successfully fetched a finite,
    # positive price. This preserves existing seed/cached prices for tickers that
    # returned None or a non-finite value (offline mode, market closed,
    # data-source outage) rather than trashing them.
    to_persist = {
        t: v
        for t, v in snapshot.items()
        if v.get("last_price") is not None and pd.notna(v.get("last_price")) and v.get("last_price") > 0
    }
    existing: Dict = {}
    if path.exists():
        try:
            existing = json.loads(path.read_text())
        except (json.JSONDecodeError, OSError):
            pass

    shared: Optional[Dict] = {}
    if partial:
        if config.app_env == "aws":
            shared = _read_shared_snapshot()
        existing = _with_saved_prices(existing, shared)

    # Reported in the log and the return value only; never written to prices.json.
    unpriced = _unpriced_reasons(tickers, snapshot, existing)
    if unpriced:
        logger.warning(
            "Price refresh could not price %s tickers (keeping previous prices): %s",
            sanitise_log_value(f"{len(unpriced)} of {len(tickers)}"),
            sanitise_log_value(dict(sorted(unpriced.items()))),
        )

    if to_persist:
        merged = {**existing, **to_persist}
        path.write_text(json.dumps(merged, indent=2))
    else:
        merged = existing
        logger.info(
            "Skipping local snapshot write — no valid prices fetched" " (offline mode or data-source unavailable)"
        )

    # ---- persist to S3 (primary store read by all Lambda instances) ---------
    if config.app_env == "aws":
        if shared is None:
            # Uploading now could drop the tickers this partial run did not fetch.
            logger.warning("Skipping the S3 upload of a partial price refresh: current snapshot unreadable")
        else:
            _upload_snapshot_to_s3(merged)

    # ---- refresh in-memory cache -----------------------------------------
    # Use merged (which includes preserved seed prices) when available; leave
    # the existing in-memory state intact when no prices were fetched so a
    # null-producing offline refresh does not trash valid cached entries.
    if to_persist:
        # merged = existing (disk) overwritten by to_persist (fresh, non-null).
        # existing entries come from our own prior writes so are already non-null;
        # any manually-corrupted null in existing is harmless — it will be
        # overwritten on the next successful refresh for that ticker.
        _price_cache.clear()
        for tkr, info in merged.items():
            _price_cache[tkr.upper()] = info["last_price"]
        refresh_snapshot_in_memory(merged)
    _run_alert_checks(snapshot)

    logger.debug("Snapshot written to %s", sanitise_log_value(path))
    ts = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    return {
        "tickers": tickers,
        "snapshot": snapshot,
        "unpriced": unpriced,
        "timestamp": ts,
    }


# ──────────────────────────────────────────────────────────────
# Ad-hoc helpers
# ──────────────────────────────────────────────────────────────
def load_latest_prices(tickers: List[str]) -> Dict[str, float]:
    """
    Convenience helper for notebooks / quick scripts:
    returns {'TICKER': last_close_gbp, ...}
    """
    if not tickers:
        return {}
    calc = PricingDateCalculator(today=date.today(), weekday_func=_nearest_weekday)
    start_candidate = calc.today - timedelta(days=365)
    end_candidate = calc.today - timedelta(days=1)
    start_date = calc.resolve_weekday(start_candidate, forward=False)
    end_date = calc.resolve_weekday(end_candidate, forward=False)

    prices: Dict[str, float] = {}
    for full in tickers:
        resolved = instrument_api._resolve_full_ticker(full, prices)
        if resolved:
            ticker_only, exchange = resolved
        else:
            ticker_only = full.split(".", 1)[0]
            exchange = "L"
            logger.debug("Could not resolve exchange for %s; defaulting to L", full)
        df = load_meta_timeseries_range(ticker_only, exchange, start_date=start_date, end_date=end_date)
        if df is not None and not df.empty:
            prices[full] = float(df.iloc[-1]["close"])
    return prices


def load_prices_for_tickers(
    tickers: Iterable[str],
    days: int = 365,
) -> pd.DataFrame:
    """
    Fetch historical daily closes for a list of tickers and return a
    concatenated dataframe; keeps each original suffix (e.g. '.L').
    """
    calc = PricingDateCalculator(today=date.today(), weekday_func=_nearest_weekday)
    start_date, end_date = calc.lookback_range(days, end=calc.today, forward_end=True)

    ticker_list = list(tickers)

    def _fetch_one(full: str) -> Optional[pd.DataFrame]:
        try:
            resolved = instrument_api._resolve_full_ticker(full, {})
            if resolved:
                ticker_only, exchange = resolved
            else:
                ticker_only = full.split(".", 1)[0]
                exchange = "L"
                logger.debug("Could not resolve exchange for %s; defaulting to L", full)
            df = load_meta_timeseries_range(ticker_only, exchange, start_date=start_date, end_date=end_date)
            if not df.empty:
                df = df.copy()
                df["Ticker"] = full  # restore suffix for display
                return df
        except Exception as exc:
            logger.warning("Failed to fetch prices for %s: %s", sanitise_log_value(full), sanitise_log_value(exc))
        return None

    # load_meta_timeseries_range is I/O-bound (S3 read, occasionally a live
    # provider fetch on a cache miss) and independent per ticker, so fetch
    # every ticker concurrently rather than one at a time -- for a 10-ticker
    # portfolio this was ~6-12s sequential, confirmed live against
    # production. The underlying cache layer already locks its shared
    # LRU/mtime state (backend/timeseries/cache.py), so this is safe.
    frames: List[pd.DataFrame] = []
    if ticker_list:
        with ThreadPoolExecutor(max_workers=min(8, len(ticker_list))) as pool:
            for df in map_in_caller_context(pool, _fetch_one, ticker_list):
                if df is not None:
                    frames.append(df)

    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


# ──────────────────────────────────────────────────────────────
# CLI test
# ──────────────────────────────────────────────────────────────
if __name__ == "__main__":  # pragma: no cover
    print(json.dumps(refresh_prices(), indent=2))
