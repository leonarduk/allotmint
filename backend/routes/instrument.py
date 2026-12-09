# backend/routes/instrument.py
from __future__ import annotations

"""
Instrument (single-ticker) API routes.

Examples
--------
GET /instrument?ticker=XDEV.L&days=365&format=json
GET /instrument?ticker=XDEV.L&days=365&format=html
"""

import logging
import math
from datetime import date
from pathlib import Path
from typing import Annotated, Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import HTMLResponse, JSONResponse
from jinja2 import Environment, FileSystemLoader, select_autoescape
from markupsafe import Markup

from backend.auth import get_optional_owner_check_identity
from backend.common import instrument_api, look_through, nav
from backend.common.constants import ACQUIRED_DATE, COST_BASIS_GBP, EFFECTIVE_COST_BASIS_GBP, UNITS
from backend.common.fund_charges import ongoing_charge_pct
from backend.common.fx_return_split import local_fx_return_split
from backend.common.holding_utils import is_cost_basis_unreliable
from backend.common.instrument_classification import exposure_sector
from backend.common.instruments import get_instrument_meta, list_instruments
from backend.common.portfolio import build_owner_portfolio, price_raw_holdings
from backend.common.portfolio_loader import list_portfolios
from backend.common.portfolio_utils import get_security_meta
from backend.common.risk_return import benchmark_closes
from backend.common.ticker_utils import canonical_ticker
from backend.config import config
from backend.logging_setup import sanitise_log_value
from backend.routes.market import index_info
from backend.timeseries.cache import load_meta_timeseries_range
from backend.timeseries.fetch_yahoo_timeseries import YAHOO_PRICE_BASIS
from backend.utils.fx_rates import fetch_fx_rate_range
from backend.utils.lazy_import import lazy_import
from backend.utils.timeseries_helpers import apply_scaling, get_scaling_override, resolve_date_range

# Heavy scientific libraries — defer to first endpoint call so they are not
# loaded during Lambda INIT or router registration.
np = lazy_import("numpy")
pd = lazy_import("pandas")
# yfinance is only used by the /intraday endpoint; defer loading to first call.
yf = lazy_import("yfinance")

logger = logging.getLogger(__name__)

templates_dir = Path(__file__).resolve().parent.parent / "templates"
env = Environment(
    loader=FileSystemLoader(templates_dir),
    autoescape=select_autoescape(["html", "xml"]),
)

# Group the instrument endpoints under their own router to keep ``app.py``
# tidy and allow reuse across different deployment targets.
router = APIRouter(prefix="/instrument", tags=["instrument"])

MAX_SEARCH_RESULTS = 20

# Upper bound on tickers per /instrument/batch call. Bounds worst-case work for a
# single request; clients chunk beyond it. Exceeding it is a 400 rather than a
# truncation — see instrument_batch for why.
MAX_BATCH_TICKERS = 100


@router.get("/batch")
def instrument_batch(
    tickers: Annotated[str, Query(description="Comma-separated tickers, e.g. VWRL.L,ERNS.L")],
    days: Annotated[int, Query(ge=1, le=3650, description="Rolling window in calendar days")] = 365,
    include_mini: Annotated[
        bool,
        Query(description="Also return the 7/30/180-day slices duplicated from `prices`"),
    ] = False,
):
    """Return price history for many tickers in one request.

    Deliberately a sync ``def``, not ``async def``: ``batch_timeseries_for_tickers``
    calls blocking I/O (parquet reads, and a network fetch on a cold cache) up to
    ``MAX_BATCH_TICKERS`` times, sequentially. An ``async def`` route runs on the
    single event-loop thread, so that loop would stall every other in-flight
    request for the duration. FastAPI/Starlette runs a sync ``def`` route in a
    worker thread instead, which costs nothing here since the function makes no
    ``await`` calls of its own.

    Exists to collapse the per-ticker fan-out: rendering a 40-holding table
    previously issued 40 requests at concurrency 5, all for data that changes once
    a day.

    The response splits the request into three buckets that **partition** it —
    ``instruments`` (resolved, has prices), ``empty`` (resolved, no rows in the
    window) and ``unknown`` (does not resolve at all).  Every requested ticker
    lands in exactly one; their union is the de-duplicated request.  Callers rely
    on that to drive a consolidated "no price history" notice, which is about
    ``empty`` alone.

    Note that "resolve" here is structural, not existence: any ``SYMBOL.EX``
    string parses into a ``(symbol, exchange)`` pair regardless of whether that
    instrument is real, so a typo like ``BOGUS.L`` lands in ``empty`` (no rows),
    not ``unknown``. ``unknown`` only catches a bare symbol with no exchange
    suffix that also isn't in the price snapshot or portfolio metadata.

    Tickers are echoed back in the spelling the caller sent, de-duplicated
    case-insensitively, so a caller can always match a response to its request.

    ``mini`` is omitted by default: those rows duplicate the tail of ``prices``,
    and this is precisely the endpoint where that waste is multiplied by the
    number of holdings.
    """
    # De-duplicating here as well as inside batch_timeseries_for_tickers looks
    # redundant, and is deliberate: the cap below must count *unique* tickers, so
    # the route needs the deduped list before it can decide. The domain function
    # repeats it because it is public API reachable with raw input. Removing
    # either call breaks a contract — test_batch_cap_applies_after_dedupe guards
    # this one.
    requested = [t for t in (tickers or "").split(",")]
    unique = instrument_api.dedupe_tickers(requested)

    if not unique:
        raise HTTPException(400, "tickers is required and must contain at least one ticker")

    # Truncating instead would return a response that looks complete while
    # silently omitting holdings, leaving them blank with no error to trace.
    if len(unique) > MAX_BATCH_TICKERS:
        raise HTTPException(
            400,
            f"Too many tickers: {len(unique)} (max {MAX_BATCH_TICKERS}). Split into smaller batches.",
        )

    return instrument_api.batch_timeseries_for_tickers(unique, days=days, include_mini=include_mini)


@router.get("/search")
def search_instruments(
    q: str | None = Query(None, description="Search term for ticker or name"),
    sector: str | None = Query(None),
    region: str | None = Query(None),
):
    if not q or not q.strip():
        raise HTTPException(400, "query is required")
    if sector is not None and not sector.strip():
        raise HTTPException(400, "sector must be non-empty")
    if region is not None and not region.strip():
        raise HTTPException(400, "region must be non-empty")

    q_lower = q.strip().lower()
    sector_lower = sector.strip().lower() if sector else None
    region_lower = region.strip().lower() if region else None

    matches: list[dict[str, Any]] = []
    for inst in list_instruments():
        ticker = inst.get("ticker") or ""
        name = inst.get("name") or ""
        if q_lower not in ticker.lower() and q_lower not in name.lower():
            continue
        # A fund's exposure sector, not its issuer's, before backfill (#9196).
        inst_sector = exposure_sector(inst)
        if sector_lower and (inst_sector or "").lower() != sector_lower:
            continue
        if region_lower and (inst.get("region") or "").lower() != region_lower:
            continue
        matches.append(
            {
                "ticker": ticker,
                "name": name,
                "sector": inst_sector,
                "region": inst.get("region"),
            }
        )
        if len(matches) >= MAX_SEARCH_RESULTS:
            break
    return matches


@router.get("/nav-discount")
def instrument_nav_discount(
    ticker: Annotated[str, Query(description="Full ticker of a closed-end fund, e.g. 3IN.L")],
) -> Dict[str, Any]:
    """Latest NAV, the close on its date and the premium/discount (``backend/common/nav.py``).

    Always 200 for a well-formed ticker. ``applicable``/``reason`` explain a
    null result: not a closed-end fund, no NAV recorded, no price, or units
    that do not add up.
    """

    _validate_ticker(ticker.strip())
    return nav.nav_discount(ticker).as_dict()


@router.get("/allocation")
def instrument_allocation(
    ticker: Annotated[str, Query(description="Full ticker, e.g. MINV.L or GSK.L")],
) -> Dict[str, Any]:
    """Country, sector and top-holding breakdown of one instrument (#9974).

    Funds use their stored look-through snapshot; a single share is 100% its
    own country and sector. Reads stored metadata only -- never fetches.
    """

    _validate_ticker(ticker.strip())
    return look_through.instrument_allocation(ticker.strip().upper())


@router.get("/indirect-exposure")
def instrument_indirect_exposure(
    ticker: Annotated[str, Query(description="Full ticker, e.g. GSK.L")],
    owner: Annotated[Optional[str], Query(description="Only this owner; default all visible owners")] = None,
    identity: Annotated[Optional[str], Depends(get_optional_owner_check_identity)] = None,
) -> Dict[str, Any]:
    """Exposure to ``ticker`` through funds' published top holdings, per owner and account (#11476).

    Covers the same owners as the direct positions on ``GET /instrument``.
    Each row is fund value x the fund's top-holding weight in the instrument,
    matched as the Allocation page's look-through matches holdings. Only each
    fund's published top holdings are known, so the indirect total can
    understate. Reads stored metadata only -- never fetches.
    """

    tkr = ticker.strip().upper()
    _validate_ticker(tkr)
    rows: List[Dict[str, Any]] = []
    direct = 0.0
    exposed = _ExposureFilter(tkr)
    for name, raw in _owners_exposed(exposed, identity, owner):
        try:
            # Only the instrument and the funds listing it are priced (#11485):
            # building the whole owner portfolio priced every holding and ran
            # past the client's 30s timeout on a cold or busy backend.
            exposure = look_through.indirect_exposure(price_raw_holdings(raw, exposed), tkr)
        except Exception as exc:  # noqa: BLE001 -- one bad portfolio must not 500 the page
            logger.warning(
                "instrument indirect exposure: skipping owner %s for %s: %s",
                sanitise_log_value(name),
                sanitise_log_value(tkr),
                sanitise_log_value(exc),
            )
            continue
        direct += exposure["direct_value_gbp"]
        rows.extend({"owner": name, **row} for row in exposure["funds"])
    rows.sort(key=lambda r: -r["exposure_gbp"])
    indirect = sum(r["exposure_gbp"] for r in rows)
    return {
        "ticker": tkr,
        "direct_value_gbp": round(direct, 2),
        "indirect_value_gbp": round(indirect, 2),
        "total_value_gbp": round(direct + indirect, 2),
        "funds": rows,
    }


class _ExposureFilter:
    """``filter(held_ticker)``: is ``held_ticker`` the instrument, or a fund whose top holdings list it?

    Each fund's look-through block is matched once per request, however many
    owners and accounts hold it. Pass canonical tickers (:func:`canonical_ticker`),
    as :func:`_raw_tickers` and :func:`price_raw_holdings` do.
    """

    def __init__(self, tkr: str) -> None:
        self.tkr = tkr.upper()
        self._identity = look_through.instrument_identity(tkr)
        self._funds: Dict[str, bool] = {}

    def __call__(self, held: str) -> bool:
        held = (held or "").upper()
        if held == self.tkr:
            return True
        if held not in self._funds:
            self._funds[held] = look_through.fund_holds_instrument(held, self.tkr, self._identity)
        return self._funds[held]


def _owners_exposed(
    exposed: _ExposureFilter, identity: Optional[str], only: Optional[str]
) -> List[tuple[str, Dict[str, Any]]]:
    """``(owner, raw portfolio)`` for owners visible to ``identity`` holding the instrument or a fund listing it.

    Matching is on the raw account files, so only holdings that could
    contribute are priced afterwards (:func:`price_raw_holdings`, which keeps
    holdings by the same ``exposed`` filter). An owner it lets through with no
    priced match simply yields no rows.
    """

    owners: List[tuple[str, Dict[str, Any]]] = []
    seen: set[str] = set()
    for pf in list_portfolios(current_user=identity):
        name = pf.get("owner")
        if not name or name in seen or (only and name != only):
            continue
        if any(exposed(t) for t in _raw_tickers(pf)):
            seen.add(name)
            owners.append((name, pf))
    return owners


def _raw_tickers(pf: Dict[str, Any]) -> set[str]:
    """Canonical tickers in a raw portfolio's account files, skipping malformed entries.

    Canonical (``BP.`` -> ``BP.L``) as :func:`price_raw_holdings` keys them, so
    the owner pre-filter and the pricing filter agree on every holding.
    """

    return {
        canonical_ticker(h.get("ticker"))
        for acct in pf.get("accounts") or []
        if isinstance(acct, dict)
        for h in acct.get("holdings") or []
        if isinstance(h, dict) and h.get("ticker")
    }


# ────────────────────────────────────────────────────────────────
# helpers
# ────────────────────────────────────────────────────────────────
def _validate_ticker(tkr: str) -> None:
    """Basic sanity checks for user supplied tickers.

    ``XDEV.L`` is valid whereas ``.L`` or ``.UK`` are rejected. This is mainly a
    guard against empty or malformed inputs that would otherwise result in large
    upstream downloads.
    """

    if not tkr or tkr in {".L", ".UK"}:
        raise HTTPException(400, f'Invalid ticker: "{tkr}"')


def _finite(value: Any) -> float | None:
    """Return ``value`` as a float, or ``None`` when missing/non-numeric/NaN/inf."""

    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _holding_cost_gbp(h: Dict[str, Any]) -> float | None:
    """Return the cost the holdings pipeline used for this row's gain.

    Mirrors ``enrich_holding``: a booked ``cost_basis_gbp`` wins, otherwise the
    effective (derived) cost. A guessed or implausible cost (#7220/#8472) is
    reported as unknown rather than as a figure (#8283/#8471).
    """

    if is_cost_basis_unreliable(h.get("cost_basis_source")):
        return None
    booked = _finite(h.get(COST_BASIS_GBP))
    if booked is not None and booked > 0:
        return booked
    effective = _finite(h.get(EFFECTIVE_COST_BASIS_GBP))
    return effective if effective is not None and effective > 0 else None


def _position_from_holding(owner: str, account: str, h: Dict[str, Any], owner_total: float | None) -> Dict[str, Any]:
    """Project one enriched holding row onto the instrument positions shape.

    Every figure is read from the enriched row produced by
    :func:`backend.common.holding_utils.enrich_holding` (the dashboard's
    pipeline), so the research page and the dashboard agree by construction.
    """

    units = _finite(h.get(UNITS) if h.get(UNITS) is not None else h.get("quantity"))
    market_value = _finite(h.get("market_value_gbp"))
    cost = _holding_cost_gbp(h)
    # enrich_holding already nulls the gain for an unreliable cost; enforce it
    # here too so the API never pairs a null cost with a gain figure.
    cost_unreliable = is_cost_basis_unreliable(h.get("cost_basis_source"))
    gain_gbp = None if cost_unreliable else _finite(h.get("gain_gbp"))
    gain_pct = None if cost_unreliable else _finite(h.get("gain_pct"))
    weight = market_value / owner_total * 100.0 if market_value is not None and owner_total else None
    return {
        "owner": owner,
        "account": account,
        "units": units,
        "market_value_gbp": market_value,
        # Legacy key kept for backward compatibility; same value as gain_gbp.
        "unrealised_gain_gbp": gain_gbp,
        "gain_gbp": gain_gbp,
        "gain_pct": gain_pct,
        "cost_basis_gbp": cost,
        "avg_cost_gbp": cost / units if cost is not None and units else None,
        "current_price_gbp": _finite(h.get("current_price_gbp")),
        "weight_pct": weight,
        "acquired_date": h.get(ACQUIRED_DATE),
        "days_held": h.get("days_held"),
        "cost_basis_source": h.get("cost_basis_source"),
        "cost_basis_warning": h.get("cost_basis_warning"),
        # Set when cost_basis_source is "estimate" (#10095): the day today's price was taken as the cost.
        "cost_basis_estimate_date": h.get("cost_basis_estimate_date"),
        # Total return (#9038), with income estimated from dividend history
        # when the broker's dividend rows don't name the holding (#10351).
        "income_gbp": _finite(h.get("income_gbp")),
        # None (unknown) when the holding has no transactions to derive income from.
        "income_estimated": h.get("income_estimated"),
        "total_return_gbp": None if cost_unreliable else _finite(h.get("total_return_gbp")),
        "total_return_pct": None if cost_unreliable else _finite(h.get("total_return_pct")),
    }


def _owners_holding(tkr: str, identity: Optional[str]) -> List[str]:
    """Return the owners visible to ``identity`` whose raw account files hold ``tkr`` (first-seen order).

    ``list_portfolios(current_user=identity)`` lists the owners ``/owners``
    would show this caller (#11355).
    """

    owners: List[str] = []
    for pf in list_portfolios(current_user=identity):
        owner = pf.get("owner")
        if not owner or owner in owners:
            continue
        holds = any(
            (h.get("ticker") or "").upper() == tkr for acct in pf.get("accounts", []) for h in acct.get("holdings", [])
        )
        if holds:
            owners.append(owner)
    return owners


def _positions_for_ticker(tkr: str, identity: Optional[str]) -> List[Dict[str, Any]]:
    """Return every holding of ``tkr`` across the owners ``identity`` may see, as the dashboard sees it.

    Owners are discovered from the raw account files (cheap), then each
    matching owner's portfolio is built with :func:`build_owner_portfolio` --
    the same call behind ``/portfolio/{owner}`` -- and the matching enriched
    rows are projected. This replaces an earlier re-derivation from raw
    holdings that used its own price/GBX handling and cost logic and so
    disagreed with the dashboard (#8533).
    """

    positions: List[Dict[str, Any]] = []
    for owner in _owners_holding(tkr, identity):
        try:
            pf = build_owner_portfolio(owner)
        except Exception as exc:  # noqa: BLE001 -- one bad portfolio must not 500 the page
            # Any owner whose portfolio cannot be built (missing plot, malformed
            # account file, pricing error) is logged and skipped so the rest of
            # the research page still renders.
            logger.warning(
                "instrument positions: skipping owner %s holding %s: %s",
                sanitise_log_value(owner),
                sanitise_log_value(tkr),
                sanitise_log_value(exc),
            )
            continue
        owner_total = _finite(pf.get("total_value_estimate_gbp"))
        for acct in pf.get("accounts", []):
            account = acct.get("account_type", "account")
            for h in acct.get("holdings", []):
                if (h.get("ticker") or "").upper() == tkr:
                    positions.append(_position_from_holding(owner, account, h, owner_total))
    return positions


def _as_iso(d) -> str:
    """Return ``d`` as a simple ``YYYY-MM-DD`` string."""

    if isinstance(d, (pd.Timestamp, date)):
        return d.date().isoformat() if isinstance(d, pd.Timestamp) else d.isoformat()
    return str(d)[:10]


def _render_html(
    ticker: str,
    df: pd.DataFrame,
    positions: List[Dict[str, Any]],
    window_days: int,
) -> str:
    """Render a minimal HTML page summarising price and position data."""
    prices_tbl = Markup(df[["Date", "Close"]].tail(30).to_html(index=False, escape=True, classes="prices"))
    pos_tbl = (
        Markup(pd.DataFrame(positions).to_html(index=False, escape=True, classes="positions")) if positions else None
    )

    begin, end = _as_iso(df.iloc[0]["Date"]), _as_iso(df.iloc[-1]["Date"])

    template = env.get_template("instrument.html")
    return template.render(
        ticker=ticker,
        window_days=window_days,
        prices_tbl=prices_tbl,
        pos_tbl=pos_tbl,
        begin=begin,
        end=end,
        rows_count=f"{len(df):,}",
        today=date.today().isoformat(),
    )


def _index_response(ticker: str, start: date, end: date, days: int, format: str):
    """Price history of a headline index (``^FTSE``...), in its own points.

    Indices are not instruments: nothing is stored for them and nobody holds
    one, so the closes come from Yahoo and ``positions`` is empty (#11942).
    """

    info = index_info(ticker)
    if info is None:
        raise HTTPException(status_code=404, detail="Unknown index")
    closes = benchmark_closes(info.symbol, start, end)
    if closes.empty:
        raise HTTPException(status_code=404, detail="No price history available")
    if format != "json":
        df = pd.DataFrame({"Date": closes.index, "Close": closes.to_numpy()})
        window_days = days if days > 0 else (closes.index[-1] - closes.index[0]).days + 1
        return HTMLResponse(_render_html(ticker=info.symbol, df=df, positions=[], window_days=window_days))
    prices = [{"date": _as_iso(day), "close": float(close)} for day, close in closes.items()]
    return JSONResponse(
        {
            "ticker": info.symbol,
            "from": start.isoformat(),
            "to": end.isoformat(),
            "rows": len(prices),
            "positions": [],
            "prices": prices,
            "currency": info.currency,
            "name": info.name,
            "sector": None,
            "ongoing_charge_pct": None,
            "base_currency": info.currency,
        }
    )


# ────────────────────────────────────────────────────────────────
# route
# ────────────────────────────────────────────────────────────────
@router.get("/", response_class=HTMLResponse)
def instrument(
    ticker: str = Query(..., description="Full ticker, e.g. VWRL.L"),
    days: int = Query(365, ge=0, le=36500),
    start_date: Annotated[Optional[date], Query(description="Start date YYYY-MM-DD; overrides days")] = None,
    end_date: Annotated[Optional[date], Query(description="End date YYYY-MM-DD; overrides today")] = None,
    format: str = Query("html", pattern="^(html|json)$"),
    base_currency: str | None = Query(None, description="Reporting currency for prices"),
    include_mini: Annotated[
        bool,
        Query(description="Also return the 7/30/180-day slices duplicated from `prices`"),
    ] = False,
    identity: Annotated[Optional[str], Depends(get_optional_owner_check_identity)] = None,
):
    """Return price history and portfolio positions for a ticker.

    Depending on ``format`` the response is either a small HTML page or a JSON
    payload that includes the price history plus all the holdings where the
    instrument appears.

    ``mini`` (the 7/30/180-day slices duplicated from the tail of ``prices``)
    is omitted by default -- pass ``include_mini=true`` to get it back. This
    mirrors ``/instrument/batch``'s ``include_mini`` convention (ADR #6911
    §5.2/§8, Phase 3b): the frontend derives the same slices client-side from
    a cached ``prices`` array instead (see ``useInstrumentHistory.ts``'s
    ``withDerivedMini``), so shipping it on every response was pure duplicated
    payload -- roughly 37% of the body on a full-window request.
    """

    _validate_ticker(ticker)

    # Resolve start/end: explicit dates override the days-based defaults.
    # The instrument route historically used date.today() as the end anchor,
    # so we preserve that default when end_date is not supplied.
    resolved_start, resolved_end = resolve_date_range(
        days,
        start_date=start_date,
        end_date=end_date if end_date is not None else date.today(),
    )
    if resolved_start > resolved_end:
        raise HTTPException(status_code=400, detail="start_date must not be after end_date")
    start = resolved_start
    if ticker.startswith("^"):
        return _index_response(ticker, start, resolved_end, days, format)
    tkr, exch = (ticker.split(".", 1) + ["L"])[:2]

    # ── history ────────────────────────────────────────────────
    df = load_meta_timeseries_range(tkr, exch, start_date=start, end_date=resolved_end)

    meta = get_security_meta(ticker) or {}
    name = meta.get("name")
    sector = meta.get("sector")
    currency = meta.get("currency")
    # Portfolio-derived security meta lacks catalogue-only fields such as the
    # fund charge, so read it from the instrument file directly (#7834).
    charge_pct = ongoing_charge_pct(get_instrument_meta(ticker))

    is_gbp_ticker = ticker.upper().endswith(".L") or ticker.upper().endswith(".UK")

    native_currency = currency or ("GBP" if is_gbp_ticker else None)

    base_currency = (base_currency or getattr(config, "base_currency", None) or "GBP").upper()

    if df.empty:
        positions = _positions_for_ticker(ticker.upper(), identity)
        if format == "json":
            # Known tickers (present in portfolio or instrument metadata) with no
            # price history return an empty series with 200 so dashboard preloads
            # stop logging console errors for expected missing history; genuinely
            # unknown tickers keep the 404 contract. "Known" means informative
            # metadata: at least a name, sector or currency is present.
            if not (name or sector or currency):
                raise HTTPException(status_code=404, detail="No price history available")
            if currency == "GBX" or (currency is None and is_gbp_ticker):
                currency = "GBP"
            payload = {
                "ticker": ticker,
                "from": start.isoformat(),
                "to": resolved_end.isoformat(),
                "rows": 0,
                "positions": positions,
                "prices": [],
                "currency": currency,
                "name": name,
                "sector": sector,
                "ongoing_charge_pct": charge_pct,
                "base_currency": base_currency,
            }
            if include_mini:
                payload["mini"] = {"7": [], "30": [], "180": []}
            return JSONResponse(jsonable_encoder(payload))

        pos_tbl = (
            Markup(pd.DataFrame(positions).to_html(index=False, escape=True, classes="positions"))
            if positions
            else None
        )
        template = env.get_template("instrument_empty.html")
        html = template.render(
            ticker=ticker,
            name=name,
            window_days=days,
            today=date.today().isoformat(),
            positions_table=pos_tbl,
        )
        return HTMLResponse(html)

    df = df.copy()
    df["Date"] = pd.to_datetime(df["Date"])

    df.replace([np.inf, -np.inf], np.nan, inplace=True)

    # Ensure Close column exists for downstream processing
    if "Close" not in df.columns and "Close_gbp" in df.columns:
        df["Close"] = df["Close_gbp"]

    # Track whether Close_gbp was derived directly from GBX native prices in this
    # request so we can keep Close and Close_gbp in sync after scaling.
    close_gbp_from_gbx_native = False

    if "Close_gbp" not in df.columns and "Close" in df.columns:
        close_native = pd.to_numeric(df["Close"], errors="coerce")

        if native_currency == "GBX":
            df["Close_gbp"] = close_native / 100.0
            native_currency = "GBP"
            close_gbp_from_gbx_native = True
        elif native_currency == "GBP" or native_currency is None:
            df["Close_gbp"] = close_native
        else:
            start_fx = df["Date"].dt.date.min()
            end_fx = df["Date"].dt.date.max()
            try:
                fx = fetch_fx_rate_range(native_currency, "GBP", start_fx, end_fx)
                if not fx.empty:
                    fx["Date"] = pd.to_datetime(fx["Date"])
                    df = df.merge(fx, on="Date", how="left")
                    df["Close_gbp"] = pd.to_numeric(df["Close"], errors="coerce") * pd.to_numeric(
                        df["Rate"], errors="coerce"
                    )
                    df.drop(columns=["Rate"], inplace=True, errors="ignore")
            except Exception:
                pass

    ts_is_gbp = currency == "GBP" or "Close_gbp" in df.columns
    if ts_is_gbp and "Close_gbp" not in df.columns and "Close" in df.columns:
        df["Close_gbp"] = df["Close"]

    # Apply instrument-specific scaling
    scale = get_scaling_override(tkr, exch, None)
    if scale != 1.0:
        df = apply_scaling(df, scale)
        if "Close_gbp" in df.columns:
            if close_gbp_from_gbx_native:
                # GBX native prices are already converted once (pence -> pounds)
                # when Close_gbp is initially created. If scale is the same
                # pence->GBP factor, Close has now been converted too and should
                # match Close_gbp directly. For any other scaling factor, apply
                # it to Close_gbp as a real adjustment (e.g., split override).
                gbx_to_gbp_scale = 0.01
                if np.isclose(scale, gbx_to_gbp_scale) and "Close" in df.columns:
                    df["Close_gbp"] = pd.to_numeric(df["Close"], errors="coerce")
                else:
                    df["Close_gbp"] = pd.to_numeric(df["Close_gbp"], errors="coerce") * scale
            else:
                df["Close_gbp"] = pd.to_numeric(df["Close_gbp"], errors="coerce") * scale

    df = df[pd.notnull(df["Close"])]

    # Positions come from the dashboard's enriched holdings pipeline, which
    # prices (and scales) each holding itself; they do not depend on this
    # request's price window (#8533).
    positions = _positions_for_ticker(ticker.upper(), identity)

    # ── JSON ───────────────────────────────────────────────────
    if format == "json":
        cols = ["Date", "Close"]
        rename = {"Date": "date", "Close": "close"}
        assigns = {
            "date": lambda d: d["date"].dt.strftime("%Y-%m-%d"),
            "close": lambda d: d["close"].astype(float),
        }
        fx_links: Dict[str, str] = {}

        is_gbp_ticker = ticker.upper().endswith(".L") or ticker.upper().endswith(".UK")
        if currency == "GBX" or (currency is None and is_gbp_ticker):
            currency = "GBP"
        if "Close_gbp" not in df.columns and "Close" in df.columns and (currency == "GBP" or is_gbp_ticker):
            df["Close_gbp"] = df["Close"]

        if currency not in {"GBP", "GBX"}:
            pair = f"{currency}GBP"
            fx_links[pair] = f"/timeseries/meta?ticker={pair}"

        if "Close_gbp" in df.columns:
            cols.append("Close_gbp")
            rename["Close_gbp"] = "close_gbp"
            assigns["close_gbp"] = lambda d: d["close_gbp"].astype(float)
            currency = "GBP"

        base_lower = base_currency.lower()
        if base_currency != currency:
            if "Close_gbp" not in df.columns:
                df["Close_gbp"] = df["Close"]
            start_fx = df["Date"].dt.date.min()
            end_fx = df["Date"].dt.date.max()
            try:
                fx = fetch_fx_rate_range(base_currency, "GBP", start_fx, end_fx)
                if not fx.empty:
                    fx["Date"] = pd.to_datetime(fx["Date"])
                    df = df.merge(fx, on="Date", how="left")
                    col_name = f"Close_{base_lower}"
                    df[col_name] = df["Close_gbp"] / pd.to_numeric(df["Rate"], errors="coerce")
                    df.drop(columns=["Rate"], inplace=True)
                    cols.append(col_name)
                    rename[col_name] = f"close_{base_lower}"
                    assigns[f"close_{base_lower}"] = lambda d, c=f"close_{base_lower}": d[c].astype(float)
                    pair = f"{base_currency}GBP"
                    fx_links[pair] = f"/timeseries/meta?ticker={pair}"
            except Exception:
                pass

        system_base = getattr(config, "base_currency", "").upper()
        if system_base == "USD" and "Close_gbp" in df.columns and "Close_usd" not in df.columns:
            start_fx = df["Date"].dt.date.min()
            end_fx = df["Date"].dt.date.max()
            try:
                fx_usd = fetch_fx_rate_range("USD", "GBP", start_fx, end_fx).rename(columns={"Rate": "Rate_usd"})
                if not fx_usd.empty:
                    fx_usd["Date"] = pd.to_datetime(fx_usd["Date"])
                    df = df.merge(fx_usd, on="Date", how="left")
                    df["Close_usd"] = df["Close_gbp"] / pd.to_numeric(df["Rate_usd"], errors="coerce")
                    df.drop(columns=["Rate_usd"], inplace=True)
                    cols.append("Close_usd")
                    rename["Close_usd"] = "close_usd"
                    assigns["close_usd"] = lambda d: d["close_usd"].astype(float)
                    fx_links["USDGBP"] = "/timeseries/meta?ticker=USDGBP"
            except Exception:
                pass

        prices = df[cols].rename(columns=rename).assign(**assigns).to_dict(orient="records")
        payload = {
            "ticker": ticker,
            "from": start.isoformat(),
            "to": resolved_end.isoformat(),
            "rows": len(prices),
            "positions": positions,
            "prices": prices,
            "currency": currency,
            "name": name,
            "sector": sector,
            "ongoing_charge_pct": charge_pct,
            "base_currency": base_currency,
        }
        if include_mini:
            payload["mini"] = {"7": prices[-7:], "30": prices[-30:], "180": prices[-180:]}
        if fx_links:
            payload["fx"] = fx_links
        return JSONResponse(jsonable_encoder(payload))

    # ── HTML ───────────────────────────────────────────────────
    window_days = days if days > 0 else (df["Date"].dt.date.max() - df["Date"].dt.date.min()).days + 1
    return HTMLResponse(
        _render_html(
            ticker=ticker,
            df=df,
            positions=positions,
            window_days=window_days,
        )
    )


@router.get("/fx-split")
def instrument_fx_split(
    ticker: str = Query(..., description="Full ticker, e.g. AAPL.N"),
    days: int = Query(365, ge=0, le=36500, description="Window in calendar days; 0 for all history"),
):
    """Split the ticker's GBP price return over the window into local, FX and cross-term parts (#9776).

    The window resolves as ``GET /instrument/`` resolves it, so the split
    covers the page's selected range. Cache-only (#8028): it reads stored
    closes and FX rates and never calls Yahoo. A sterling (GBP/GBX)
    instrument comes back ``applicable: false``. A missing FX rate at either
    end gives ``null`` components and a ``reason``.
    """
    _validate_ticker(ticker)
    start, end = resolve_date_range(days, end_date=date.today())
    tkr, exch = (ticker.split(".", 1) + ["L"])[:2]
    return local_fx_return_split(tkr.upper(), exch.upper(), start, end)


@router.get("/intraday")
def intraday(
    ticker: str = Query(..., description="Full ticker, e.g. VWRL.L"),
):
    """Return ~48h of intraday prices for ``ticker``.

    Data is sourced from Yahoo Finance with a 5 minute interval. If no data is
    available the endpoint responds with HTTP 404.
    """

    _validate_ticker(ticker)

    tkr, *exch = ticker.split(".", 1)
    full = f"{tkr}.{exch[0]}" if exch else tkr
    detail_ticker = ticker.upper()
    try:
        stock = yf.Ticker(full)
        df = stock.history(period="2d", interval="5m", **YAHOO_PRICE_BASIS)
    except Exception as exc:  # pragma: no cover - network/IO errors
        raise HTTPException(502, str(exc))
    if df.empty:
        raise HTTPException(status_code=404, detail=f"No intraday data for {detail_ticker}")

    df = df.reset_index()
    prices = [
        {
            "timestamp": row["Datetime"].to_pydatetime().isoformat(),
            "close": float(row["Close"]),
        }
        for _, row in df.iterrows()
    ]

    return {"ticker": ticker, "prices": prices}
