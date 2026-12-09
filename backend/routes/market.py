from __future__ import annotations

"""Market overview endpoint aggregating indexes, sectors and headlines."""

import asyncio
import functools
import logging
import math
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, NamedTuple, NotRequired, Optional, TypedDict

import pandas as pd
from fastapi import APIRouter, HTTPException, Query

from backend import config_module
from backend.common import market_sectors
from backend.common.ttl_cache import TTLCache
from backend.common.yahoo_chart import chart_quote
from backend.logging_setup import sanitise_log_value
from backend.routes.news import NewsQuotaExceeded, get_cached_news
from backend.utils.lazy_import import lazy_import

# yfinance is only needed when market endpoints are called, not at import time.
yf = lazy_import("yfinance")

cfg = getattr(config_module, "settings", config_module.config)
config = cfg

router = APIRouter(tags=["market"])

INDEX_SYMBOLS = {
    "S&P 500": "^GSPC",
    "Dow Jones": "^DJI",
    "NASDAQ": "^IXIC",
    "FTSE 100": "^FTSE",
    "FTSE 250": "^FTMC",
}


logger = logging.getLogger(__name__)

# Headlines older than this are excluded from the Market Overview feed so the
# page doesn't surface stale stories mixed in with recent ones.  Mirrors the
# staleness-threshold pattern used for cache freshness in
# ``backend.routes.news.NEWS_MAX_STALENESS``, but this applies to the
# article's own publish date rather than the cache's age.
DEFAULT_HEADLINE_MAX_AGE_HOURS = 72.0


def _get_headline_max_age() -> timedelta:
    """Return the configured headline age limit, or the safe default."""

    raw_hours = os.getenv("HEADLINE_MAX_AGE_HOURS")
    if raw_hours is None:
        return timedelta(hours=DEFAULT_HEADLINE_MAX_AGE_HOURS)

    try:
        hours = float(raw_hours)
    except ValueError:
        logger.warning(
            "Invalid HEADLINE_MAX_AGE_HOURS=%r; using the %.0f-hour default",
            sanitise_log_value(raw_hours),
            DEFAULT_HEADLINE_MAX_AGE_HOURS,
        )
        return timedelta(hours=DEFAULT_HEADLINE_MAX_AGE_HOURS)

    if not math.isfinite(hours) or hours <= 0:
        logger.warning(
            "HEADLINE_MAX_AGE_HOURS must be positive; using the %.0f-hour default",
            DEFAULT_HEADLINE_MAX_AGE_HOURS,
        )
        return timedelta(hours=DEFAULT_HEADLINE_MAX_AGE_HOURS)

    return timedelta(hours=hours)


# Read once at module import time: HEADLINE_MAX_AGE_HOURS is not re-read on
# each request, so changing the env var requires restarting the process for
# the new value to take effect.
HEADLINE_MAX_AGE = _get_headline_max_age()


class IndexPayload(TypedDict):
    value: float
    change: float
    # The Yahoo symbol, so the page can link to the index's detail page (#11942).
    symbol: NotRequired[str]
    # When the level was struck (ISO-8601, UTC), so the page can say how old
    # it is instead of leaving live and stale data indistinguishable (#7788).
    # Omitted when the provider gives no timestamp.
    as_of: NotRequired[str]


def _epoch_to_iso(epoch: Any) -> Optional[str]:
    """Return ``epoch`` seconds as an ISO-8601 UTC string, or ``None``."""

    if not isinstance(epoch, (int, float)) or isinstance(epoch, bool) or epoch <= 0:
        return None
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat()


def _fetch_indexes() -> Dict[str, IndexPayload]:
    tickers = yf.Tickers(" ".join(INDEX_SYMBOLS.values())).tickers
    out: Dict[str, IndexPayload] = {}
    for name, sym in INDEX_SYMBOLS.items():
        ticker = tickers.get(sym)
        if ticker is None:
            continue
        # Chart endpoint, not ``.info``: ``quoteSummary`` fails with
        # ``401 Invalid Crumb`` when Yahoo rejects yfinance's crumb handshake.
        info = chart_quote(ticker)
        price = info.get("regularMarketPrice")
        change = info.get("regularMarketChangePercent")
        if price is not None:
            payload: IndexPayload = {
                "value": float(price),
                "change": float(change) if change is not None else 0.0,
                "symbol": sym,
            }
            as_of = _epoch_to_iso(info.get("regularMarketTime"))
            if as_of is not None:
                payload["as_of"] = as_of
            out[name] = payload
    return out


def _fetch_index_period_changes(period: market_sectors.Period) -> Dict[str, IndexPayload]:
    """Return each index's latest close and % change over ``period``.

    Multi-day periods come from daily closes rather than the live chart
    quote, so ``value`` is the last close, not an intraday level.
    """

    history = market_sectors.download_period_history(list(INDEX_SYMBOLS.values()), period)
    out: Dict[str, IndexPayload] = {}
    for name, sym in INDEX_SYMBOLS.items():
        change = market_sectors.period_change(market_sectors.series_for(history.total_return, sym), period)
        if change is None:
            logger.warning(
                "No %s index change for %s: close data missing", sanitise_log_value(period), sanitise_log_value(sym)
            )
            continue
        # The level shown is the traded close, not the reinvested index.
        traded = market_sectors.series_for(history.traded, sym)
        payload: IndexPayload = {"value": float(traded.iloc[-1]), "change": change, "symbol": sym}
        as_of = _index_label_to_iso(traded.index[-1])
        if as_of is not None:
            payload["as_of"] = as_of
        out[name] = payload
    return out


class Benchmark(NamedTuple):
    """A benchmark row: the price index shown, and where its total return comes from."""

    name: str
    symbol: str
    # Yahoo has total-return indices only for some benchmarks (``^XNDX``, the
    # NASDAQ-100 one, has no history), so the rest use a distributing tracker
    # ETF whose dividends are reinvested. Each source is priced in its index's
    # currency (the ``.L`` ETFs in pence, with dividends in pence too).
    total_return_symbol: str
    total_return_source: Literal["index", "etf"]
    # The source's currency. The 1Y total return is converted to sterling so it
    # compares with the owners' GBP returns; a GBP source needs no conversion.
    currency: str
    # An ETF proxy's annual ongoing charge, in %. Funds take it out of the
    # price daily, so it is added back to measure the index rather than the
    # fund; a total-return index has none.
    fee_pct: float = 0.0


# Benchmark rows beside the owner summary table, in display order. Fees are
# Yahoo's ``netExpenseRatio`` for each fund, checked 2026-10-15; hard-coded
# because the quoteSummary endpoint behind it often rejects requests (see
# ``backend.common.yahoo_chart``) and a fund's charge rarely changes.
BENCHMARKS: tuple[Benchmark, ...] = (
    Benchmark("FTSE 100", "^FTSE", "ISF.L", "etf", "GBP", fee_pct=0.07),
    Benchmark("FTSE 250", "^FTMC", "MIDD.L", "etf", "GBP", fee_pct=0.40),
    Benchmark("S&P 500", "^GSPC", "^SP500TR", "index", "USD"),
    Benchmark("NASDAQ-100", "^NDX", "QQQ", "etf", "USD", fee_pct=0.18),
)
# Yahoo FX pairs quoting GBP per one unit of each non-sterling currency.
GBP_PER_UNIT_SYMBOLS: Dict[str, str] = {"USD": "USDGBP=X"}
# Windows reported per benchmark index; ``1D`` is the day change.
BENCHMARK_PERIODS: tuple[market_sectors.Period, ...] = ("1D", "1W", "1M", "1Y", "3Y")
# Windows a total return is reported for, keyed by the response field.
TOTAL_RETURN_PERIODS: Dict[str, market_sectors.Period] = {"total_return_1y": "1Y", "total_return_3y": "3Y"}
# Plausible gap, in percentage points per year, between a benchmark's total
# return and its price return: dividends add up to ~10pp, while ETF fees and
# tracking can cost a little. Outside it the source is wrong (e.g. dividends
# in other units than the closes, #10742), so no figure is better than a bad one.
TOTAL_RETURN_GAP_PP = (-3.0, 10.0)
# Daily closes move at most once per session, so a few minutes is plenty and
# keeps every dashboard load from re-downloading two years of history.
_BENCHMARK_CACHE: TTLCache[List[Dict[str, Any]]] = TTLCache(300, name="market_index_summary")


class IndexInfo(NamedTuple):
    symbol: str
    name: str
    currency: str


def index_info(symbol: str) -> Optional[IndexInfo]:
    """The index the dashboard or Market page shows as ``symbol``, or ``None``.

    The allow-list for index detail requests, so a caller cannot make the
    server download any symbol it names (#11942).
    """

    wanted = symbol.upper()
    for benchmark in BENCHMARKS:
        if benchmark.symbol == wanted:
            return IndexInfo(benchmark.symbol, benchmark.name, benchmark.currency)
    for name, sym in INDEX_SYMBOLS.items():
        if sym == wanted:
            return IndexInfo(sym, name, "GBP" if sym.startswith("^FT") else "USD")
    return None


class IndexChange(TypedDict):
    # ``change`` (points) and ``pct`` are on the GBP level, so they agree with
    # each other and with ``value_gbp``; ``None`` without an FX rate. The
    # ``local_`` pair is the same move on the index's own-currency level.
    change: Optional[float]
    pct: Optional[float]
    local_change: float
    local_pct: float


class IndexTotalReturn(TypedDict):
    # In GBP; ``local_pct`` is the same return in ``local_currency``.
    pct: float
    symbol: str
    source: Literal["index", "etf"]
    local_currency: str
    local_pct: float
    # The annual fee added back to an ETF proxy's return (0 for an index).
    fee_pct: float


def _index_changes(series: pd.Series, in_gbp: Optional[pd.Series]) -> Dict[str, Optional[IndexChange]]:
    """Points and % change of ``series`` over each benchmark period (``None`` when too short).

    ``in_gbp`` is ``series`` in sterling (the series itself for a GBP index);
    its move is what the row shows, so a US index's includes the dollar's.
    """

    out: Dict[str, Optional[IndexChange]] = {}
    for period in BENCHMARK_PERIODS:
        local = _move(series, period)
        if local is None:
            out[period] = None
            continue
        gbp = _move(in_gbp, period) if in_gbp is not None and not in_gbp.empty else None
        out[period] = {
            "change": gbp[0] if gbp else None,
            "pct": gbp[1] if gbp else None,
            "local_change": local[0],
            "local_pct": local[1],
        }
    return out


def _move(series: pd.Series, period: market_sectors.Period) -> Optional[tuple[float, float]]:
    """Points and % change of ``series`` over ``period``, ``None`` when too short.

    Points and % share one base close, so the pair can never disagree. A zero
    base is a bad tick (no index closes at 0), so it counts as no data.
    """

    base = market_sectors.period_base(series, period)
    if not base:
        return None
    change = float(series.iloc[-1]) - base
    return change, change / base * 100.0


def _in_gbp(series: pd.Series, currency: str, history: market_sectors.PriceHistory) -> Optional[pd.Series]:
    """``series`` converted to sterling at each day's rate, or ``None`` without FX data.

    The FX rate is carried forward onto the series' trading days, so a US
    holiday or a missing FX print uses the latest earlier rate.
    """

    if currency == "GBP":
        return series
    symbol = GBP_PER_UNIT_SYMBOLS.get(currency)
    rates = market_sectors.series_for(history.traded, symbol) if symbol else pd.Series(dtype=float)
    if rates.empty:
        return None
    aligned = rates.reindex(rates.index.union(series.index)).ffill().reindex(series.index)
    return (series * aligned).dropna()


def _without_fee(series: pd.Series, fee_pct: float) -> pd.Series:
    """``series`` with an annual ``fee_pct`` added back, compounding daily.

    Each close grows by the fee for the time since the first close, so any
    window's return rises by about the fee prorated over its length.
    """

    if not fee_pct or series.empty:
        return series
    years = (pd.DatetimeIndex(series.index) - pd.Timestamp(series.index[0])).days / 365.25
    return series * (1.0 + fee_pct / 100.0) ** years


def _total_return(
    benchmark: Benchmark,
    history: market_sectors.PriceHistory,
    period: market_sectors.Period,
    price_change: Optional[IndexChange],
) -> Optional[IndexTotalReturn]:
    """``period`` total return % of ``benchmark`` in GBP, or ``None`` when missing or implausible."""

    series = _without_fee(
        market_sectors.series_for(history.total_return, benchmark.total_return_symbol), benchmark.fee_pct
    )
    local_pct = market_sectors.period_change(series, period) if not series.empty else None
    if local_pct is None:
        return None
    # Judged in the source's own currency, against the price index's return in
    # that currency, so an FX move cannot trip the dividend-sized band.
    # The band is per year, so it widens with the window.
    if price_change is not None:
        gap = local_pct - price_change["local_pct"]
        years = market_sectors.PERIOD_DAYS[period] / 365
        low, high = (bound * years for bound in TOTAL_RETURN_GAP_PP)
        if not low <= gap <= high:
            logger.warning(
                "Dropping %s %s total return from %s: %spp from the price return",
                sanitise_log_value(benchmark.name),
                sanitise_log_value(period),
                sanitise_log_value(benchmark.total_return_symbol),
                sanitise_log_value(f"{gap:.1f}"),
            )
            return None
    in_gbp = _in_gbp(series, benchmark.currency, history)
    pct = market_sectors.period_change(in_gbp, period) if in_gbp is not None and not in_gbp.empty else None
    if pct is None:
        logger.warning("No GBP rate to convert %s total return", sanitise_log_value(benchmark.name))
        return None
    return {
        "pct": pct,
        "symbol": benchmark.total_return_symbol,
        "source": benchmark.total_return_source,
        "local_currency": benchmark.currency,
        "local_pct": local_pct,
        "fee_pct": benchmark.fee_pct,
    }


def _fetch_index_summary() -> List[Dict[str, Any]]:
    """Return each benchmark index's latest close with day/1W/1M/1Y/3Y changes.

    One 3Y download covers every window, every total-return source and the FX
    rates. Levels and point changes are in index points; every % (price
    changes and ``total_return_1y``/``total_return_3y``, which add reinvested
    dividends) is in
    GBP, with the index-currency figure alongside as ``local_pct``.
    """

    fx = sorted({GBP_PER_UNIT_SYMBOLS[b.currency] for b in BENCHMARKS if b.currency in GBP_PER_UNIT_SYMBOLS})
    symbols = [b.symbol for b in BENCHMARKS] + [b.total_return_symbol for b in BENCHMARKS] + fx
    history = market_sectors.download_period_history(symbols, "3Y")
    out: List[Dict[str, Any]] = []
    for benchmark in BENCHMARKS:
        series = market_sectors.series_for(history.traded, benchmark.symbol)
        if series.empty:
            logger.warning("No closes for benchmark index %s", sanitise_log_value(benchmark.name))
            continue
        in_gbp = _in_gbp(series, benchmark.currency, history)
        changes = _index_changes(series, in_gbp)
        row: Dict[str, Any] = {
            "name": benchmark.name,
            "symbol": benchmark.symbol,
            "currency": benchmark.currency,
            "value": float(series.iloc[-1]),
            # The level at the latest GBP rate (the level itself for a GBP
            # index); ``None`` without an FX rate.
            "value_gbp": float(in_gbp.iloc[-1]) if in_gbp is not None and not in_gbp.empty else None,
            "as_of": _index_label_to_iso(series.index[-1]),
            "changes": changes,
        }
        for field, period in TOTAL_RETURN_PERIODS.items():
            row[field] = _total_return(benchmark, history, period, changes[period])
        out.append(row)
    return out


def _index_label_to_iso(label: Any) -> Optional[str]:
    """Return a close's date label as ISO-8601, or ``None`` if it isn't a date."""

    isoformat = getattr(label, "isoformat", None)
    return isoformat() if callable(isoformat) else None


def _parse_published_at(value: Any) -> Optional[datetime]:
    """Parse an ISO-8601 ``published_at`` string into a timezone-aware datetime."""

    if not isinstance(value, str) or not value:
        return None

    cleaned = value.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        return None

    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _sort_and_filter_headlines(headlines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Sort headlines newest-first and drop ones older than ``HEADLINE_MAX_AGE``.

    Items whose ``published_at`` is missing or unparsable are treated as
    undated: they're excluded from the primary (recency-filtered) result but
    kept as a fallback, sorted after any dated items, so the page still shows
    something when upstream providers return sparse or undated coverage
    instead of going to an empty state.
    """

    now = datetime.now(timezone.utc)
    dated: List[tuple[datetime, Dict[str, Any]]] = []
    undated: List[Dict[str, Any]] = []

    for item in headlines:
        published = _parse_published_at(item.get("published_at"))
        if published is None:
            undated.append(item)
        else:
            dated.append((published, item))

    dated.sort(key=lambda pair: pair[0], reverse=True)
    recent = [item for published, item in dated if now - published <= HEADLINE_MAX_AGE]

    if recent:
        return recent

    return [item for _, item in dated] + undated


HeadlineStatus = Literal["ok", "quota_exhausted", "unavailable"]


class HeadlineList(List[Dict[str, Any]]):
    """Headlines plus why the list is what it is.

    A plain ``list`` subclass so existing callers and tests that compare it to
    a list keep working; ``status`` lets the page tell "no news source
    answered" apart from "the provider quota ran out" instead of one bare
    "No headlines available" (#7788 item 13).
    """

    def __init__(self, items: List[Dict[str, Any]], status: HeadlineStatus) -> None:
        super().__init__(items)
        self.status: HeadlineStatus = status


def _headline_status(headlines: List[Dict[str, Any]]) -> HeadlineStatus:
    """Return the status for ``headlines``, defaulting plain lists by emptiness."""

    status = getattr(headlines, "status", None)
    if status is not None:
        return status
    return "ok" if headlines else "unavailable"


def _fetch_headlines() -> HeadlineList:
    """Fetch latest headlines for all known index symbols.

    Each index symbol is queried individually; results are aggregated and
    de-duplicated by URL or headline, then sorted newest-first and filtered
    to ``HEADLINE_MAX_AGE`` (see ``_sort_and_filter_headlines``).  Each item
    carries the ``stale`` flag from ``get_cached_news`` so the frontend can
    flag headlines served from an aged cache.  If all requests fail, an error
    is logged so callers have some visibility into the failure.
    """

    logger = logging.getLogger(__name__)
    headlines: List[Dict[str, Any]] = []
    seen: set[str] = set()
    success = False
    quota_exhausted = False
    # Some symbol's lookup completed without an error, even if it found
    # nothing: an empty feed is then a quiet day, not a dead source (#7788).
    answered = False

    for sym in INDEX_SYMBOLS.values():
        try:
            # Raise rather than return [] on exhaustion, so the page can say
            # the quota ran out; a symbol with a cached payload still returns it.
            items = get_cached_news(sym, raise_on_quota_exhausted=True)
        except NewsQuotaExceeded:
            logger.warning("News quota exhausted for %s; skipping it", sanitise_log_value(sym))
            quota_exhausted = True
            continue
        except Exception:
            # One failing symbol must not blank the whole headline list, and
            # an unexpected error must not masquerade as quota exhaustion.
            logger.exception("Failed to fetch news for %s", sanitise_log_value(sym))
            continue

        answered = True
        if not items:
            continue

        success = True
        for item in items:
            key = item.get("url") or item.get("headline")
            if key and key not in seen:
                seen.add(key)
                headlines.append(item)

    if not success:
        logger.error("Failed to fetch news for all index symbols")

    return HeadlineList(
        _sort_and_filter_headlines(headlines),
        _empty_or_ok_status(success, quota_exhausted, answered),
    )


def _empty_or_ok_status(success: bool, quota_exhausted: bool, answered: bool) -> HeadlineStatus:
    """Status for a headline fetch: ``ok`` unless the feed is empty for a known reason.

    An empty feed after the quota ran out is ``quota_exhausted``; one where no
    symbol's lookup completed is ``unavailable``. Otherwise a source answered
    with nothing (a quiet day), which is ``ok`` with no headlines.
    """

    if success:
        return "ok"
    if quota_exhausted:
        return "quota_exhausted"
    return "ok" if answered else "unavailable"


def _safe(func, default):
    try:
        return func()
    except Exception:  # pragma: no cover - network errors
        return default


@router.get("/market/overview")
async def market_overview(
    region: Optional[str] = Query(
        None, description="Sector region: global, us or uk; defaults to default_sector_region."
    ),
    sectors: bool = Query(
        True,
        description="Set to false to skip sector data, e.g. when the caller loads it from /market/sectors.",
    ),
) -> Dict[str, Any]:
    """Return index levels, sector performance and latest headlines."""

    # Called directly (not via FastAPI), unset params are ``Query`` objects.
    region_value = region if isinstance(region, str) else None
    # Unlike /market/sectors, an unknown region here falls back to the
    # default rather than failing the whole overview.
    selected = market_sectors.normalise_region(region_value) or _default_region()
    if sectors is False:
        fetcher = _no_sectors
    else:
        fetcher = functools.partial(market_sectors.fetch_region_sectors, selected)

    # Each fetcher does blocking network I/O, so run them on the default
    # executor's thread pool and await them together instead of one after
    # another - total latency becomes roughly the slowest fetcher instead of
    # the sum of all three. `_safe` still runs inside each thread, so an
    # exception in one fetcher only replaces that fetcher's own result with
    # its default and doesn't affect the others or fail the gather.
    #
    # `run_in_executor(None, ...)` uses the event loop's *default* executor,
    # a single process-wide `ThreadPoolExecutor` shared by every coroutine in
    # this process that doesn't pass its own executor. Under concurrent
    # traffic, requests here compete for the same worker threads as any other
    # blocking work offloaded elsewhere in the app - a burst of slow fetchers
    # can starve unrelated `run_in_executor(None, ...)` calls of workers. If
    # this becomes a bottleneck, give this route (or the app) a dedicated
    # `ThreadPoolExecutor` instead of relying on the shared default.
    loop = asyncio.get_running_loop()
    indexes, sector_rows, headlines = await asyncio.gather(
        loop.run_in_executor(None, _safe, _fetch_indexes, {}),
        loop.run_in_executor(None, _safe, fetcher, []),
        loop.run_in_executor(None, _safe, _fetch_headlines, []),
    )
    return {
        "indexes": indexes,
        "sectors": sector_rows,
        "headlines": headlines,
        "headlines_status": _headline_status(headlines),
    }


def _no_sectors() -> List[market_sectors.RegionSector]:
    return []


def _default_region() -> market_sectors.Region:
    """Return the configured sector region, or ``us`` if it's missing/unknown."""

    return market_sectors.normalise_region(getattr(cfg, "default_sector_region", None)) or "us"


def _resolve_period(period: Optional[str]) -> market_sectors.Period:
    """Map the ``period`` query value to a canonical period (default ``1D``)."""

    if period is None:
        return "1D"
    resolved = market_sectors.normalise_period(period)
    if resolved is None:
        allowed = ", ".join(market_sectors.PERIODS)
        raise HTTPException(status_code=400, detail=f"Unknown period; expected one of: {allowed}")
    return resolved


PERIOD_QUERY_DESCRIPTION = "Change window: 1D, 1W, 1M (30 days), 3M (90 days) or 1Y; defaults to 1D."


def _resolve_region(region: Optional[str]) -> market_sectors.Region:
    """Map the query value (or the configured default) to a sector region.

    An explicit unknown value is a client error; an unknown configured default
    falls back to ``us`` so a bad config can't take the page down.
    """

    if region is not None:
        resolved = market_sectors.normalise_region(region)
        if resolved is None:
            allowed = ", ".join(market_sectors.REGIONS)
            raise HTTPException(status_code=400, detail=f"Unknown region; expected one of: {allowed}")
        return resolved
    return _default_region()


@router.get("/market/indexes")
async def market_indexes(
    period: Optional[str] = Query(None, description=PERIOD_QUERY_DESCRIPTION),
) -> Dict[str, Any]:
    """Return each headline index's level and % change over ``period``."""

    resolved = _resolve_period(period)
    # 1D keeps the live chart quote the overview uses, so both agree.
    fetcher = _fetch_indexes if resolved == "1D" else functools.partial(_fetch_index_period_changes, resolved)
    loop = asyncio.get_running_loop()
    try:
        indexes = await loop.run_in_executor(None, fetcher)
    except Exception as exc:
        logger.exception("Index fetch failed for period %s", sanitise_log_value(resolved))
        raise HTTPException(status_code=502, detail="Index data is unavailable") from exc
    return {"period": resolved, "indexes": indexes}


@router.get("/market/index-summary")
async def market_index_summary() -> Dict[str, Any]:
    """Return benchmark index levels with day/1W/1M/1Y points and % changes."""

    loop = asyncio.get_running_loop()
    try:
        indexes = await loop.run_in_executor(None, _BENCHMARK_CACHE.get_or_build, ("summary",), _fetch_index_summary)
    except Exception as exc:
        logger.exception("Benchmark index summary fetch failed")
        raise HTTPException(status_code=502, detail="Index data is unavailable") from exc
    return {"indexes": indexes}


@router.get("/market/sectors")
async def market_sectors_by_region(
    region: Optional[str] = Query(None, description="global, us or uk; defaults to default_sector_region."),
    period: Optional[str] = Query(None, description=PERIOD_QUERY_DESCRIPTION),
) -> Dict[str, Any]:
    """Return the % change per GICS sector for one region over ``period``."""

    resolved = _resolve_region(region)
    resolved_period = _resolve_period(period)
    loop = asyncio.get_running_loop()
    try:
        rows = await loop.run_in_executor(None, market_sectors.fetch_region_sectors, resolved, resolved_period)
    except Exception as exc:
        logger.exception(
            "Sector fetch failed for region %s period %s",
            sanitise_log_value(resolved),
            sanitise_log_value(resolved_period),
        )
        raise HTTPException(status_code=502, detail="Sector data is unavailable") from exc
    return {"region": resolved, "period": resolved_period, "sectors": rows}


@router.get("/market/sectors/{region}/{sector}")
async def market_sector_detail(region: str, sector: str) -> Dict[str, Any]:
    """Return returns, recent history and representative constituents for a sector."""

    resolved = market_sectors.normalise_region(region)
    if resolved is None:
        raise HTTPException(status_code=404, detail="Unknown region")
    name = market_sectors.find_sector(resolved, sector)
    if name is None:
        raise HTTPException(status_code=404, detail="No detail available for this sector")
    loop = asyncio.get_running_loop()
    try:
        detail = await loop.run_in_executor(None, market_sectors.fetch_sector_detail, resolved, name)
    except Exception as exc:
        logger.exception("Sector detail fetch failed for %s/%s", sanitise_log_value(resolved), sanitise_log_value(name))
        raise HTTPException(status_code=502, detail="Sector data is unavailable") from exc
    return dict(detail)
