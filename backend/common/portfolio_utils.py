"""
Common portfolio helpers

- list_all_unique_tickers()     -> returns all tickers in every portfolio
- get_security_meta(tkr)        -> basic metadata from portfolios
- aggregate_by_ticker(tree)     -> one row per ticker with latest-price snapshot
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import threading
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Dict, List, Sequence

import numpy as np
import pandas as pd

from backend.common import group_portfolio, ledger_performance, portfolio_cache
from backend.common import portfolio as portfolio_mod
from backend.common.account_scaffold import load_transactions
from backend.common.cash_tickers import (
    CASH_SYMBOL,
    cash_price_key,
    cash_ticker_currency,
    is_cash_listing,
    is_cash_ticker,
)
from backend.common.constants import PRICE_CHANGE_WINDOWS
from backend.common.currency import CurrencyNormaliser
from backend.common.data_loader import DATA_BUCKET_ENV
from backend.common.dividend_attribution import is_attribution_only
from backend.common.holding_utils import BOOK_COST_SUSPECT_SOURCE, _get_price_for_date_scaled, is_cost_basis_unreliable
from backend.common.instrument_classification import (
    canonical_asset_class,
    explicit_instrument_type,
    exposure_region,
    exposure_sector,
    normalise_instrument_type,
    resolve_instrument_type,
)
from backend.common.instruments import (
    decode_html_entities,
    get_instrument_meta,
    instrument_meta_path,
    resolve_instrument_ticker,
)
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY, list_portfolios  # existing helper
from backend.common.sector_labels import (
    CASH_SECTOR_LABEL,
    REGION_ALIASES,
    SECTOR_ALIASES,
    is_cash_instrument,
    normalise_optional_region,
    normalise_optional_sector,
    normalise_region_label,
    normalise_sector_label,
)
from backend.common.ticker_utils import canonical_ticker
from backend.common.virtual_portfolio import (
    VirtualPortfolio,
    list_virtual_portfolios,
)
from backend.config import config
from backend.logging_setup import sanitise_log_value
from backend.timeseries.cache import (
    _MAX_FX_GAP_FILL_DAYS,
    EXCHANGE_TO_CCY,
    align_fx_rates,
    cache_only,
    cached_fx_rate_to_gbp,
    instrument_currency,
    is_cache_only,
    load_fx_history,
    load_meta_timeseries,
    load_meta_timeseries_range,
)
from backend.timeseries.total_return import (
    MIXED_RETURN_BASIS,
    PRICE_RETURN_BASIS,
    stored_return_basis,
    total_return_closes,
    total_return_frame,
)
from backend.utils.fx_rates import (
    FX_RATE_SOURCE_CACHE,
    FX_RATE_SOURCE_FALLBACK,
    FX_RATE_SOURCE_LIVE,
    FX_RATE_SOURCE_MISSING,
    FX_SOURCE_ATTR,
    fallback_fx_rate,
    fetch_fx_rate_range,
)
from backend.utils.pricing_dates import PricingDateCalculator
from backend.utils.timeseries_helpers import apply_scaling, get_scaling_override

try:
    from backend.common.anomaly_repair import _detect_single_day_flash_crash
except ModuleNotFoundError:
    # Flash-crash auto-repair lives in the private allotmint-pro package;
    # aggregation still works without it, just without the repair step.
    _detect_single_day_flash_crash = None

logger = logging.getLogger(__name__)


# ──────────────────────────────────────────────────────────────
# Risk helpers
# ──────────────────────────────────────────────────────────────
def compute_var(
    df: pd.DataFrame,
    confidence: float = 0.95,
    *,
    ticker: str | None = None,
    exchange: str | None = None,
) -> float | None:
    """Simple Value-at-Risk calculation from a price series.

    Returns the 1-day VaR for a notional single unit position based on the
    historical distribution of daily percentage returns. ``None`` is returned
    when the input ``DataFrame`` does not contain enough data. See
    :func:`compute_var_with_basis` for the return basis.
    """

    value, _basis = compute_var_with_basis(df, confidence, ticker=ticker, exchange=exchange)
    return value


def compute_var_with_basis(
    df: pd.DataFrame,
    confidence: float = 0.95,
    *,
    ticker: str | None = None,
    exchange: str | None = None,
) -> tuple[float | None, str]:
    """``(VaR, return_basis)``: :func:`compute_var` plus the basis of its daily returns.

    Given ``ticker``/``exchange`` the returns are total returns (price plus
    reinvested stored dividends, #9370), else -- or with no stored corporate
    actions -- price returns. The loss is scaled by the last *traded* close,
    the price the position is valued at.
    """

    if df is None or df.empty or "Close" not in df.columns:
        return None, PRICE_RETURN_BASIS

    closes = pd.to_numeric(df["Close"], errors="coerce").dropna()
    if len(closes) < 2:
        return None, PRICE_RETURN_BASIS

    basis = PRICE_RETURN_BASIS
    return_closes = closes
    if ticker and exchange:
        tr_df, basis = total_return_frame(df, ticker, exchange)
        return_closes = pd.to_numeric(tr_df["Close"], errors="coerce").dropna()

    returns = return_closes.pct_change().dropna()
    if returns.empty:
        return None, basis

    var_pct = np.quantile(returns, 1 - confidence)
    last_price = float(closes.iloc[-1])
    var = -var_pct * last_price
    return float(var), basis


# ──────────────────────────────────────────────────────────────
# Numeric helper
# ──────────────────────────────────────────────────────────────
def _safe_num(val, default: float = 0.0) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _first_nonempty_str(*values: Any) -> str | None:
    """Return the first non-empty string from ``values`` if present."""

    for value in values:
        if isinstance(value, str):
            candidate = value.strip()
            if candidate:
                return candidate
    return None


def _first_nonempty_str_with_source(
    *pairs: tuple[str, Any],
) -> tuple[str | None, str | None]:
    """Return the first non-empty string and its source label from ``pairs``.

    ``pairs`` should contain ``(label, value)`` tuples. ``None`` is returned when
    no suitable value is found.
    """

    for label, value in pairs:
        if isinstance(value, str):
            candidate = value.strip()
            if candidate:
                return candidate, label
    return None, None


def _live_fx_rate_to_gbp(ccy: str) -> tuple[float | None, str | None]:
    """Latest live ``ccy``->GBP rate and its source, or ``(None, None)`` when the fetch fails."""
    end = date.today()
    start = end - timedelta(days=7)
    try:
        df = fetch_fx_rate_range(ccy, "GBP", start, end)
    except Exception as exc:
        logger.warning("Failed to fetch FX rate for %s: %s", sanitise_log_value(ccy), sanitise_log_value(exc))
        return None, None
    if df.empty:
        return None, None
    rate = _safe_num(df["Rate"].iloc[-1], default=float("nan"))
    if not math.isfinite(rate) or rate <= 0:
        return None, None
    # fetch_fx_rate_range tags a frame built from the approximate constants.
    return rate, df.attrs.get(FX_SOURCE_ATTR, FX_RATE_SOURCE_LIVE)


def fx_rate_to_gbp_with_source(currency: str | None) -> tuple[float | None, str | None]:
    """Return ``(GBP per unit of currency, source)`` without ever inventing a rate (#9664).

    Resolution order: the live rate (the FX cache instead on a cache-only page
    request, #8028 -- never Yahoo, and a missing or stale cache is queued for
    a background refresh), then an approximate ``FALLBACK_RATES`` constant
    (source ``"fallback"``), else ``(None, "missing")``. GBP is ``(1.0, None)``.
    """
    ccy = (currency or "").strip().upper()
    if not ccy or ccy == "GBP":
        return 1.0, None
    if is_cache_only():
        cached = cached_fx_rate_to_gbp(ccy)
        if cached is not None:
            return cached, FX_RATE_SOURCE_CACHE
    else:
        rate, source = _live_fx_rate_to_gbp(ccy)
        if rate is not None:
            return rate, source
    fallback = fallback_fx_rate(ccy, "GBP")
    if fallback is not None:
        return fallback, FX_RATE_SOURCE_FALLBACK
    logger.warning("No FX rate for %s->GBP: no live, cached or fallback rate", sanitise_log_value(ccy))
    return None, FX_RATE_SOURCE_MISSING


def _fx_to_base(currency: str | None, base_currency: str, cache: Dict[str, float | None]) -> float | None:
    """Return ``base_currency`` per unit of ``currency`` using recent FX rates.

    ``None`` when either leg has no rate (#9664) -- never a fabricated 1.0.
    ``cache`` memoises each currency's GBP rate (``None`` included) per call
    site; see :func:`fx_rate_to_gbp_with_source` for the resolution order.
    """

    def _rate_to_gbp(ccy: str) -> float | None:
        ccy = ccy.upper()
        if ccy not in cache:
            cache[ccy], _source = fx_rate_to_gbp_with_source(ccy)
        return cache[ccy]

    currency = (currency or "").upper()
    base_currency = base_currency.upper()
    if not currency or currency == base_currency:
        return 1.0

    cur_rate = _rate_to_gbp(currency)
    base_rate = _rate_to_gbp(base_currency)
    if cur_rate is None or not base_rate:
        return None
    return cur_rate / base_rate


def _normalize_currency_code(currency: str | None) -> str:
    """Normalise currency variants used across feeds/metadata.

    Returns a canonical uppercase currency code, with one special case:
    pence-style variants ("GBp", "GBX", "GBXP", "GBPX") are all mapped to
    "GBX", which callers use as a signal to divide the price by 100 before
    FX conversion.

    Note: "GBX" is not a standard ISO 4217 code but is a widely-used
    convention for GBp in financial data. _fx_to_base does not handle "GBX"
    directly — callers must convert GBX→GBP (divide by 100, set currency to
    "GBP") before calling _fx_to_base.
    """

    raw = (currency or "").strip()
    if not raw:
        logger.warning(
            "_normalize_currency_code received empty/missing currency; defaulting to GBP. " "Check instrument metadata."
        )
        return "GBP"
    if raw == "GBp":
        return "GBX"
    upper = raw.upper()
    if upper in {"GBX", "GBXP", "GBPX"}:
        return "GBX"
    return upper


def _normalise_snapshot_native_price(
    *,
    native_price: float,
    native_currency: str,
    holding_price_gbp: Any,
) -> tuple[float, str]:
    """Normalise legacy snapshot currency/price combinations.

    Snapshot writers now emit GBP-normalised prices, but older snapshots may
    still contain ``price_currency="GBX"``. Use the enriched holding price as a
    guard: only apply a /100 conversion when the snapshot value is clearly
    pence-denominated relative to the holding GBP price.
    """

    if native_currency != "GBX":
        return native_price, native_currency

    holding_px = _safe_num(holding_price_gbp, default=float("nan"))
    if math.isfinite(holding_px) and holding_px > 0:
        ratio = native_price / holding_px
        if ratio > 20:
            native_price *= 0.01
    else:
        native_price *= 0.01

    return native_price, "GBP"


# ──────────────────────────────────────────────────────────────
# Snapshot loader (last_price / deltas)
# ──────────────────────────────────────────────────────────────
_PRICES_PATH = Path(config.prices_json) if config.prices_json else None
PRICES_S3_KEY = "prices/latest_prices.json"


def _load_snapshot() -> tuple[Dict[str, Dict], datetime | None]:
    s3_failed = False
    s3_not_found = False  # True when the key is absent (expected on first deploy)
    if config.app_env == "aws":
        bucket = os.getenv(DATA_BUCKET_ENV)
        if not bucket:
            logger.error(
                "Missing %s env var for AWS price snapshot; falling back to local file",
                DATA_BUCKET_ENV,
            )
            s3_failed = True
        else:
            try:
                import boto3  # type: ignore
                from botocore.exceptions import BotoCoreError, ClientError

                s3 = boto3.client("s3")
                obj = s3.get_object(Bucket=bucket, Key=PRICES_S3_KEY)
                body = obj.get("Body")
                if body:
                    data = json.loads(body.read().decode(encoding="utf-8", errors="replace"))
                    ts = obj.get("LastModified")
                    return data, ts if isinstance(ts, datetime) else None
                logger.error(
                    "Empty S3 object body for price snapshot %s from bucket %s; falling back to local file",
                    PRICES_S3_KEY,
                    bucket,
                )
                s3_failed = True
            except ClientError as exc:
                error_code = getattr(exc, "response", {}).get("Error", {}).get("Code", "")
                if error_code == "NoSuchKey":
                    # Key absent — normal on a fresh deployment before the first
                    # scheduled price-refresh run. Log at WARNING, not ERROR.
                    logger.warning(
                        "Price snapshot %s not yet present in S3 bucket %s"
                        " (expected on first deploy; run the price refresh job to populate it)",
                        PRICES_S3_KEY,
                        bucket,
                    )
                    s3_not_found = True
                else:
                    logger.error(
                        "Failed to fetch price snapshot %s from bucket %s: %s; falling back to local file",
                        PRICES_S3_KEY,
                        bucket,
                        sanitise_log_value(exc),
                    )
                s3_failed = True
            except (BotoCoreError, json.JSONDecodeError) as exc:
                logger.error(
                    "Failed to fetch price snapshot %s from bucket %s: %s; falling back to local file",
                    PRICES_S3_KEY,
                    bucket,
                    sanitise_log_value(exc),
                )
                s3_failed = True
            except ImportError as exc:
                logger.warning(
                    "boto3 not available for S3 price snapshot: %s; falling back to local file",
                    sanitise_log_value(exc),
                )
                s3_failed = True

    if config.prices_json is None:
        if s3_not_found:
            logger.warning("Price snapshot not yet seeded; portfolio prices unavailable until first refresh")
        elif s3_failed:
            logger.error(
                "No price data available: S3 snapshot unavailable and no local fallback configured. "
                "Portfolio prices will be unavailable for this request."
            )
        else:
            logger.info("Price snapshot path not configured; skipping load")
        return {}, None

    if not _PRICES_PATH or not _PRICES_PATH.exists():
        if s3_not_found:
            logger.warning(
                "Price snapshot not yet seeded and local fallback %s not found;"
                " portfolio prices unavailable until first refresh",
                _PRICES_PATH,
            )
        elif s3_failed:
            logger.error(
                "No price data available: S3 snapshot unavailable and local fallback %s not found. "
                "Portfolio prices will be unavailable for this request.",
                _PRICES_PATH,
            )
        else:
            logger.warning("Price snapshot not found: %s", _PRICES_PATH)
        return {}, None
    try:
        data = json.loads(_PRICES_PATH.read_text())
        ts = datetime.fromtimestamp(_PRICES_PATH.stat().st_mtime)
        return data, ts
    except (OSError, json.JSONDecodeError) as exc:
        logger.error("Failed to parse snapshot %s: %s", _PRICES_PATH, sanitise_log_value(exc))
        return {}, None


# Initialise empty; AppLifecycleService._warm_snapshot() populates these inside
# the ASGI lifespan so no S3 call is made at module-import time (see #2975).
_PRICE_SNAPSHOT: Dict[str, Dict] = {}
_PRICE_SNAPSHOT_TS: datetime | None = None


def refresh_snapshot_in_memory(
    new_snapshot: Dict[str, Dict] | None = None,
    timestamp: datetime | None = None,
) -> None:
    """Call this from /prices/refresh when you write a new JSON snapshot."""
    global _PRICE_SNAPSHOT, _PRICE_SNAPSHOT_TS
    if new_snapshot is None:
        new_snapshot, timestamp = _load_snapshot()
    elif timestamp is None:
        timestamp = datetime.now(UTC)
    _PRICE_SNAPSHOT = new_snapshot
    _PRICE_SNAPSHOT_TS = timestamp
    logger.debug("In-memory price snapshot refreshed, %d tickers", len(_PRICE_SNAPSHOT))


# ──────────────────────────────────────────────────────────────
# Securities universe
# ──────────────────────────────────────────────────────────────

# Cache paths for which we've already logged missing metadata warnings to avoid
# spamming the logs when the same lookup fails repeatedly.
_MISSING_META: set[str] = set()

# Shortcut metadata for well-known symbols that don't need a filesystem/S3
# lookup. ``CASH.GBP`` is the canonical form; legacy ``<ccy>.CASH`` tickers are
# normalised to this format for backward compatibility.
_DEFAULT_META: Dict[str, Dict[str, str | None]] = {
    "CASH.GBP": {
        "name": "GBP Cash",
        "sector": None,
        "region": None,
        "currency": "GBP",
        "asset_class": "cash",
        "industry": None,
    },
    "AAA.L": {
        "name": "AAA.L",
        "sector": "Technology",
        "region": None,
        "currency": "GBP",
        "asset_class": None,
        "industry": None,
    },
    "BBB.L": {
        "name": "BBB.L",
        "sector": None,
        "region": None,
        "currency": "USD",
        "asset_class": None,
        "industry": None,
    },
    "CCC.L": {
        "name": "CCC.L",
        "sector": None,
        "region": "Europe",
        "currency": None,
        "asset_class": None,
        "industry": None,
    },
    "DDD.L": {
        "name": "DDD.L",
        "sector": None,
        "region": None,
        "currency": None,
        "asset_class": None,
        "industry": None,
    },
}


def _canonicalise_cash_ticker(ticker: str) -> str:
    """Return ``ticker`` upper-cased with any legacy ``<ccy>.CASH`` form normalised."""

    t = ticker.upper()
    parts = t.split(".")
    if len(parts) == 2 and parts[1] == "CASH":
        return f"CASH.{parts[0]}"
    return t


def _meta_from_file(ticker: str) -> Dict[str, str] | None:
    """Best-effort lookup of instrument metadata from data files or S3."""

    t = _canonicalise_cash_ticker(ticker)
    if t in _DEFAULT_META:
        return _DEFAULT_META[t]

    # Resolve bare watchlist/movers symbols (e.g. "PFE") to their canonical
    # exchange-qualified metadata record (e.g. "PFE.N") before lookup, same
    # as backend/common/prices.py's _resolve_instrument_type. CASH tickers
    # short-circuit inside resolve_instrument_ticker (returns None for a
    # bare "CASH" symbol), so this is a no-op for the CASH special case
    # handled above.
    resolved_ticker = resolve_instrument_ticker(t, create_missing=False) or t
    data = get_instrument_meta(resolved_ticker)
    if not data:
        sym, exch = (t.split(".", 1) + ["Unknown"])[:2]
        path = instrument_meta_path(sym, exch or "Unknown")
        path_str = str(path)
        if path_str not in _MISSING_META:
            _MISSING_META.add(path_str)
            logger.warning("Instrument metadata %s not found or invalid", sanitise_log_value(path_str))
        return None

    return {
        "name": data.get("name", t),
        # A fund's exposure, not its issuer's sector, even before backfill (#9196).
        "sector": exposure_sector(data),
        "region": data.get("region"),
        "currency": data.get("currency"),
        # Canonical casing, so legacy "Equity" and new "equity" agree (#9196).
        "asset_class": canonical_asset_class(data.get("asset_class")),
        "industry": data.get("industry"),
        # Canonical instrument_type, with the same camelCase and
        # asset-class fallbacks used elsewhere (see
        # backend/common/holding_utils.py's canonical enrichment) --
        # raw holding documents rarely carry this field. See allotmint#6876.
        "instrument_type": resolve_instrument_type(data),
    }


def _currency_from_file(ticker: str) -> str | None:
    meta = _meta_from_file(ticker)
    return meta.get("currency") if meta else None


def _build_securities_from_portfolios() -> Dict[str, Dict]:
    securities: Dict[str, Dict] = {}
    portfolios = list_portfolios() + [vp.as_portfolio_dict() for vp in list_virtual_portfolios()]
    for pf in portfolios:
        for acct in pf.get("accounts", []):
            for h in acct.get("holdings", []):
                tkr = (h.get("ticker") or "").upper()
                if not tkr:
                    continue
                file_meta = _meta_from_file(tkr) or {}
                # The raw holding's own "name" (from account-holdings JSON) wins
                # over the instrument-file name below, and can itself be sourced
                # from an HTML export/scrape -- exactly the #7216 scenario. Decode
                # it here too so a bad holding name doesn't reach top_movers/
                # /opportunities untouched just because it has no instrument-file
                # override.
                holding_name = decode_html_entities(h.get("name"))
                securities[tkr] = {
                    "ticker": tkr,
                    "name": holding_name or file_meta.get("name", tkr),
                    "exchange": h.get("exchange"),
                    "isin": h.get("isin"),
                    "sector": exposure_sector({**file_meta, "sector": h.get("sector") or file_meta.get("sector")}),
                    "region": h.get("region") or file_meta.get("region"),
                    "currency": h.get("currency") or file_meta.get("currency"),
                    "asset_class": canonical_asset_class(h.get("asset_class") or file_meta.get("asset_class")),
                    "industry": h.get("industry") or file_meta.get("industry"),
                    # Canonical instrument metadata wins over the raw holding
                    # value (which is usually absent for CSV-import and
                    # transaction-rebuild paths); fall back to the holding
                    # only if canonical metadata has nothing. See #6876.
                    # (file_meta's value is already resolved/canonical.)
                    "instrument_type": file_meta.get("instrument_type")
                    or normalise_instrument_type(h.get("instrument_type")),
                }
    return securities


# Not built eagerly at import time: doing so triggers a get_instrument_meta
# (S3 GetObject) call per unique ticker across every portfolio during Lambda
# cold start, which blocks the ASGI app import itself (see backend/lambda_api/
# handler.py, which defers app creation to the first invocation precisely to
# avoid this class of blocking work). Building it lazily on first use keeps
# that cost off requests that never need security metadata, matching the
# _PRICE_SNAPSHOT precedent below (issue #5082, cf. issue #2975).
_SECURITIES: Dict[str, Dict] | None = None
# RLock (not Lock): _build_securities_from_portfolios() calls into
# list_portfolios()/list_virtual_portfolios(), and a future change to either
# could end up calling get_security_meta() again before _SECURITIES is set.
# A plain Lock would deadlock that case; RLock lets the same thread re-enter.
_SECURITIES_LOCK = threading.RLock()


def get_security_meta(ticker: str) -> Dict | None:
    """Return {'ticker', 'name', …} for *ticker*.

    Falls back to instrument files if the ticker isn't present in portfolios.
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
    file_meta = _meta_from_file(t)
    if file_meta:
        return {"ticker": t, **file_meta}
    return None


# ----------------------------------------------------------------------
# list_all_unique_tickers
# ----------------------------------------------------------------------
ACCOUNTS_DIR = config.accounts_root or Path(__file__).resolve().parents[2] / "data" / "accounts"


def list_all_unique_tickers() -> List[str]:
    portfolios = list_portfolios() + [vp.as_portfolio_dict() for vp in list_virtual_portfolios()]
    tickers: set[str] = set()
    total_accounts = 0
    total_holdings = 0
    null_ticker_count = 0

    for pf_idx, pf in enumerate(portfolios):
        accounts = pf.get("accounts", [])
        total_accounts += len(accounts)
        logger.debug("Portfolio %d has %d accounts", pf_idx + 1, len(accounts))

        for acct_idx, acct in enumerate(accounts):
            owner = pf.get("owner", f"pf{pf_idx+1}")
            account_type = acct.get("account_type", "unknown").lower()
            # The file stem names the real file; account_type (e.g. "Stocks
            # ISA") need not match it.  Virtual portfolios carry no stem.
            file_stem = acct.get(ACCOUNT_STEM_KEY) or account_type
            json_path = ACCOUNTS_DIR / owner / f"{file_stem}.json"

            holdings = acct.get("holdings", [])
            total_holdings += len(holdings)

            for h_idx, h in enumerate(holdings):
                ticker = h.get("ticker")
                if ticker:
                    # One key per instrument: "BP." and "BP.L" are the same
                    # LSE listing and must not be refreshed twice (#8600).
                    tickers.add(canonical_ticker(ticker))
                else:
                    null_ticker_count += 1
                    logger.warning(
                        "Missing ticker in holding %d of %s -> %s",
                        h_idx + 1,
                        sanitise_log_value(account_type),
                        sanitise_log_value(json_path),
                    )

    logger.info(
        "list_all_unique_tickers: %d portfolios, %d accounts, %d holdings, %d unique tickers, %d null tickers",
        len(portfolios),
        total_accounts,
        total_holdings,
        len(tickers),
        null_ticker_count,
    )
    return sorted(tickers)


# ──────────────────────────────────────────────────────────────
# Core aggregation
# ──────────────────────────────────────────────────────────────
def _holding_ticker_parts(h: dict, tkr: str) -> tuple[str, str, str]:
    """``(full ticker, symbol, exchange)`` for holding ``h`` with upper-cased ticker ``tkr``.

    Resolves the exchange from the price snapshot, then the ticker's own
    suffix, then the holding's ``exchange``, defaulting to London (``L``).
    """
    from backend.common import instrument_api

    resolved = instrument_api._resolve_full_ticker(tkr, _PRICE_SNAPSHOT)
    if resolved:
        sym, inferred = resolved
    else:
        sym, inferred = (tkr.split(".", 1) + [None])[:2]
        if not h.get("exchange"):
            logger.debug("Could not resolve exchange for %s; defaulting to L", sanitise_log_value(tkr))

    sym = (sym or "").upper()
    base_sym, _, resolved_exch = sym.partition(".")
    if resolved_exch:
        return sym, base_sym, resolved_exch.upper()
    exch = (h.get("exchange") or inferred or "L").upper()
    return f"{base_sym}.{exch}", base_sym, exch


def _aggregate_ticker_rows(portfolio: dict | VirtualPortfolio, base_currency: str = "GBP") -> List[dict]:
    """Implementation of :func:`aggregate_by_ticker`.

    Each row additionally carries ``_unreliable_cost_split``: the
    ``(cost, gain, market_value)`` share of the row contributed by
    unreliable-cost holdings (#8488), consumed by :func:`_aggregate_by_field`
    and stripped by :func:`aggregate_by_ticker`.
    """
    base_currency = base_currency.upper()
    fx_cache: Dict[str, float | None] = {}
    if isinstance(portfolio, VirtualPortfolio):
        portfolio = portfolio.as_portfolio_dict()
    from backend.common import instrument_api

    rows: Dict[str, dict] = {}
    _GROUPING_FALLBACK_SOURCES = {
        "holding_sector",
        "instrument_meta_sector",
        "security_meta_sector",
        "row_sector",
        "holding_region",
        "instrument_meta_region",
        "security_meta_region",
        "row_region",
        "row_currency",
        "security_meta_currency",
        "instrument_meta_currency",
    }

    FIELD_SOURCE_PRIORITY = {"holding": 3, "security_meta": 2, "instrument_meta": 1}

    def _update_row_field(row: dict, field: str, value: Any, source: str) -> None:
        if not isinstance(value, str):
            return
        candidate = value.strip()
        if not candidate:
            return
        current_source = row.get(f"_{field}_source") or ""
        current_priority = FIELD_SOURCE_PRIORITY.get(current_source, 0)
        priority = FIELD_SOURCE_PRIORITY.get(source, 0)
        if priority >= current_priority:
            row[field] = candidate
            row[f"_{field}_source"] = source

    for account in portfolio.get("accounts", []):
        for h in account.get("holdings", []):
            tkr = (h.get("ticker") or "").upper()
            if not tkr:
                continue

            full_tkr, base_sym, exch = _holding_ticker_parts(h, tkr)

            instrument_meta = get_instrument_meta(full_tkr) or _DEFAULT_META.get(full_tkr, {})

            initial_grouping, grouping_source = _first_nonempty_str_with_source(
                ("holding_grouping", h.get("grouping")),
                ("instrument_meta_grouping", instrument_meta.get("grouping")),
                ("holding_sector", h.get("sector")),
                ("instrument_meta_sector", instrument_meta.get("sector")),
                ("holding_region", h.get("region")),
                ("instrument_meta_region", instrument_meta.get("region")),
            )

            row = rows.setdefault(
                full_tkr,
                {
                    "ticker": full_tkr,
                    "exchange": exch,
                    "name": instrument_meta.get("name") or h.get("name", full_tkr),
                    "currency": None,
                    "sector": None,
                    "region": None,
                    "grouping": initial_grouping,
                    "grouping_id": _first_nonempty_str(
                        h.get("grouping_id"),
                        instrument_meta.get("grouping_id"),
                    ),
                    "units": 0.0,
                    "market_value_gbp": 0.0,
                    "gain_gbp": 0.0,
                    "cost_gbp": 0.0,
                    "last_price_gbp": None,
                    "last_price_currency": base_currency,
                    "last_price_date": None,
                    "last_price_time": None,
                    "is_stale": None,
                    **{key: None for key in PRICE_CHANGE_WINDOWS},
                    "instrument_type": explicit_instrument_type(instrument_meta),
                    "cost_currency": base_currency,
                    "market_value_currency": base_currency,
                    "gain_currency": base_currency,
                    "_grouping_from_fallback": bool(initial_grouping) and grouping_source in _GROUPING_FALLBACK_SOURCES,
                },
            )
            row["exchange"] = exch
            # Kept for the read-time fund sector/region corrections below (#9196, #9296).
            row.setdefault("_instrument_meta", instrument_meta)
            row.setdefault("_grouping_from_fallback", False)
            row.setdefault("_currency_source", None)
            row.setdefault("_sector_source", None)
            row.setdefault("_region_source", None)

            row["units"] += _safe_num(h.get("units"))
            if h.get("fx_rate_source") == FX_RATE_SOURCE_MISSING:
                # No FX rate at all (#9664): enrichment left it unpriced; aggregate_by_currency flags it.
                row["_fx_rate_missing"] = True

            _update_row_field(row, "currency", h.get("currency"), "holding")
            _update_row_field(row, "sector", h.get("sector"), "holding")
            _update_row_field(row, "region", h.get("region"), "holding")
            if _first_nonempty_str(h.get("domicile_region")):
                # An enriched holding's region is already its exposure (#9296).
                row.setdefault("domicile_region", h["domicile_region"])
            _update_row_field(row, "currency", instrument_meta.get("currency"), "instrument_meta")
            _update_row_field(row, "sector", instrument_meta.get("sector"), "instrument_meta")
            _update_row_field(row, "region", instrument_meta.get("region"), "instrument_meta")

            security_meta: Dict[str, Any] | None = None
            if row.get("currency") is None or row.get("sector") is None or row.get("region") is None:
                security_meta = get_security_meta(full_tkr) or {}
                _update_row_field(row, "currency", security_meta.get("currency"), "security_meta")
                _update_row_field(row, "sector", security_meta.get("sector"), "security_meta")
                _update_row_field(row, "region", security_meta.get("region"), "security_meta")
                if security_meta:
                    grouping_pairs: List[tuple[str, Any]] = []
                    if not row.get("_grouping_from_fallback", False):
                        grouping_pairs.append(("current", row.get("grouping")))
                    grouping_pairs.extend(
                        [
                            ("holding_grouping", h.get("grouping")),
                            ("security_meta_grouping", security_meta.get("grouping")),
                            ("instrument_meta_grouping", instrument_meta.get("grouping")),
                            ("row_sector", row.get("sector")),
                            ("holding_sector", h.get("sector")),
                            ("security_meta_sector", security_meta.get("sector")),
                            ("instrument_meta_sector", instrument_meta.get("sector")),
                            ("row_region", row.get("region")),
                            ("holding_region", h.get("region")),
                            ("security_meta_region", security_meta.get("region")),
                            ("instrument_meta_region", instrument_meta.get("region")),
                            ("row_currency", row.get("currency")),
                            ("security_meta_currency", security_meta.get("currency")),
                            ("instrument_meta_currency", instrument_meta.get("currency")),
                        ]
                    )
                    grouping_value, grouping_label = _first_nonempty_str_with_source(*grouping_pairs)
                    if grouping_value:
                        row["grouping"] = grouping_value
                        row["_grouping_from_fallback"] = grouping_label in _GROUPING_FALLBACK_SOURCES

                    grouping_id_value, _ = _first_nonempty_str_with_source(
                        ("holding_grouping_id", h.get("grouping_id")),
                        ("security_meta_grouping_id", security_meta.get("grouping_id")),
                        ("instrument_meta_grouping_id", instrument_meta.get("grouping_id")),
                    )
                    if grouping_id_value and not _first_nonempty_str(row.get("grouping_id")):
                        row["grouping_id"] = grouping_id_value

            cost_value = h.get("effective_cost_basis_gbp")
            if cost_value is None:
                cost_value = h.get("cost_basis_gbp")
            if cost_value is None:
                cost_value = h.get("cost_gbp")
            cost = _safe_num(cost_value)
            source = h.get("cost_basis_source")
            # A guessed cost (already == market value, #7785) or an implausible
            # booked cost (#8472) is not a fact: flag the row so callers/UI render
            # its gain as N/A. A suspect holding is kept out of cost_gbp and
            # gain_gbp entirely (no fabricated cost); its units are tracked in
            # _suspect_units so the row-level market - cost recomputations below
            # use only the market value that cost_gbp actually covers.
            suspect = source == BOOK_COST_SUSPECT_SOURCE
            if suspect:
                row["_cost_suspect"] = True
                row["_suspect_units"] = row.get("_suspect_units", 0.0) + _safe_num(h.get("units"))
            elif is_cost_basis_unreliable(source):
                row["_cost_unknown"] = True
            row["cost_gbp"] += 0.0 if suspect else cost

            row["market_value_gbp"] += _safe_num(h.get("market_value_gbp"))
            row["gain_gbp"] += 0.0 if suspect else _safe_num(h.get("gain_gbp"))
            if is_cost_basis_unreliable(source):
                _track_unreliable_lot(row, h, cost, suspect)

            snap = _PRICE_SNAPSHOT.get(full_tkr) or _PRICE_SNAPSHOT.get(base_sym)
            # Normalise the ticker before comparison to guard against casing or
            # whitespace variations (e.g. "cash.gbp", " CASH.GBP ").
            if is_cash_instrument(full_tkr, h.get("instrument_type")):
                # Cash gets an explicit sector so every sector view shows it as
                # "Cash" rather than "Unknown sector"/"Other" (#8530). The
                # "holding" source matters: _aggregate_by_field buckets rows
                # whose sector source ranks below security_meta as "Unknown".
                row["sector"] = CASH_SECTOR_LABEL
                row["_sector_source"] = "holding"
            if full_tkr.strip().upper() == "CASH.GBP":
                # Cash is always £1/unit; never derive price from the snapshot.
                row["last_price_gbp"] = 1.0
                row["last_price_currency"] = "GBP"
                row["market_value_gbp"] = round(row["units"], 2)
                # Use is-not-None so that a zero cost basis (legitimately £0)
                # still triggers a gain recalculation instead of being skipped.
                if row.get("cost_gbp") is not None:
                    row["gain_gbp"] = round(row["market_value_gbp"] - row["cost_gbp"], 2)
            else:
                price = snap.get("last_price") if isinstance(snap, dict) else None
                if price is not None and price == price:  # allow zero, reject None/NaN
                    price_value = _safe_num(price, default=float("nan"))
                    if price_value == price_value:  # still not NaN after coercion
                        raw_snapshot_currency = snap.get("price_currency") if isinstance(snap, dict) else None
                        if raw_snapshot_currency:
                            native_currency = _normalize_currency_code(raw_snapshot_currency)
                        else:
                            logger.debug(
                                "snap for %s missing price_currency; defaulting snapshot currency to GBP",
                                sanitise_log_value(full_tkr),
                            )
                            native_currency = "GBP"

                        native_price, native_currency = _normalise_snapshot_native_price(
                            native_price=price_value,
                            native_currency=native_currency,
                            holding_price_gbp=h.get("current_price_gbp"),
                        )

                        fx_rate = _fx_to_base(native_currency, "GBP", fx_cache)
                        if fx_rate is None:
                            # No FX rate (#9664): keep the row's enriched values
                            # rather than value the native price at a made-up rate.
                            logger.warning(
                                "No %s->GBP rate; snapshot price for %s not applied",
                                sanitise_log_value(native_currency),
                                sanitise_log_value(full_tkr),
                            )
                        else:
                            gbp_price = native_price * fx_rate

                            if native_price == 0:
                                logger.debug("Using zero snapshot price for %s", sanitise_log_value(full_tkr))

                            row["last_price_gbp"] = gbp_price
                            row["last_price_date"] = snap.get("last_price_date")
                            row["last_price_time"] = snap.get("last_price_time")
                            row["is_stale"] = snap.get("is_stale")
                            row["market_value_gbp"] = round(row["units"] * gbp_price, 2)
                            row["gain_gbp"] = (
                                round(_costed_market_value(row, gbp_price) - row["cost_gbp"], 2)
                                if row["cost_gbp"]
                                else row["gain_gbp"]
                            )
                            row["_snapshot_native_price"] = native_price
                            row["_snapshot_native_currency"] = native_currency

            for change_key, change_days in PRICE_CHANGE_WINDOWS.items():
                if row.get(change_key) is not None:
                    continue
                change = snap.get(change_key) if isinstance(snap, dict) else None
                if change is None:
                    try:
                        change = instrument_api.price_change_pct(full_tkr, change_days)
                    except Exception:
                        change = None
                row[change_key] = change

            for k in ("asset_class", "industry", "region", "owner", "sector"):
                if k not in row and h.get(k) is not None:
                    row[k] = h[k]

            grouping_name, grouping_id = instrument_api._resolve_grouping_details(
                instrument_meta,
                security_meta,
                h,
                row,
                current=row.get("grouping"),
            )
            if grouping_id:
                row["grouping_id"] = grouping_id
            if grouping_name:
                row["grouping"] = grouping_name
                fallback_candidates = {
                    _first_nonempty_str(row.get("sector")),
                    _first_nonempty_str(h.get("sector")),
                    _first_nonempty_str(row.get("region")),
                    _first_nonempty_str(h.get("region")),
                    _first_nonempty_str(row.get("currency")),
                }
                row["_grouping_from_fallback"] = grouping_name in fallback_candidates

    if os.environ.get("TESTING"):
        for ticker, row in rows.items():
            meta = _DEFAULT_META.get(ticker)
            if not meta:
                continue
            if not _first_nonempty_str(row.get("name")) and meta.get("name"):
                row["name"] = meta["name"]
            if not _first_nonempty_str(row.get("currency")) and meta.get("currency"):
                row["currency"] = meta["currency"]
            if not _first_nonempty_str(row.get("sector")) and meta.get("sector"):
                row["sector"] = meta["sector"]
            if not _first_nonempty_str(row.get("region")) and meta.get("region"):
                row["region"] = meta["region"]
            if not _first_nonempty_str(row.get("grouping")):
                grouping_value = _first_nonempty_str(
                    meta.get("grouping"),
                    meta.get("sector"),
                    meta.get("currency"),
                    meta.get("region"),
                )
                if grouping_value:
                    row["grouping"] = grouping_value
                    row["_grouping_from_fallback"] = True

    for r in rows.values():
        if (
            r.get("last_price_gbp") is None
            and r.get("market_value_gbp") is not None
            and _safe_num(r.get("market_value_gbp")) != 0
            and _safe_num(r.get("units"))
        ):
            r["last_price_gbp"] = _safe_num(r.get("market_value_gbp")) / _safe_num(r.get("units"))

    rate = _fx_to_base("GBP", base_currency, fx_cache)
    if rate is None:
        # No GBP->base rate (#9664): report in GBP, labelled as such, rather
        # than relabel GBP amounts as base_currency at a made-up 1.0.
        logger.warning("No GBP->%s rate; reporting holdings in GBP", sanitise_log_value(base_currency))
        base_currency = "GBP"
        rate = 1.0
    for r in rows.values():
        snapshot_native_price = r.get("_snapshot_native_price")
        snapshot_native_currency = r.get("_snapshot_native_currency")

        if rate and rate != 1:
            r["cost_gbp"] = round(_safe_num(r["cost_gbp"]) * rate, 2)
            r["market_value_gbp"] = round(_safe_num(r["market_value_gbp"]) * rate, 2)
            r["gain_gbp"] = round(_safe_num(r["gain_gbp"]) * rate, 2)
            if r.get("last_price_gbp") is not None:
                r["last_price_gbp"] = round(_safe_num(r["last_price_gbp"]) * rate, 4)
            if r.get("day_change_gbp") is not None:
                r["day_change_gbp"] = round(_safe_num(r["day_change_gbp"]) * rate, 2)

        if snapshot_native_price is not None and snapshot_native_currency:
            fx_to_base_rate = _fx_to_base(snapshot_native_currency, base_currency, fx_cache)
            last_price_base = round(_safe_num(snapshot_native_price) * fx_to_base_rate, 4)
            r["last_price_gbp"] = last_price_base
            r["market_value_gbp"] = round(_safe_num(r.get("units")) * last_price_base, 2)
            r["gain_gbp"] = round(_costed_market_value(r, last_price_base) - _safe_num(r["cost_gbp"]), 2)

        cost = r["cost_gbp"]
        r["gain_pct"] = (r["gain_gbp"] / cost * 100.0) if cost else None
        price_based = snapshot_native_price is not None or r["ticker"].strip().upper() == "CASH.GBP"
        r["_unreliable_cost_split"] = _unreliable_cost_split(r, price_based, rate or 1.0)
        r["cost_currency"] = base_currency
        r["market_value_currency"] = base_currency
        r["gain_currency"] = base_currency
        if r.get("last_price_gbp") is not None:
            r["last_price_currency"] = base_currency
        if r.get("day_change_gbp") is not None:
            r["day_change_currency"] = base_currency
        # One canonical label per sector/region on every row, so the holdings
        # table, /allocation and the sector/region aggregates agree (#8530).
        # A fund filed under its issuer's sector in un-backfilled metadata
        # shows its exposure sector instead (#9196).
        classification_meta = r.pop("_instrument_meta", None) or {}
        r["sector"] = normalise_optional_sector(
            exposure_sector(
                {
                    **classification_meta,
                    "name": classification_meta.get("name") or r.get("name"),
                    "sector": r.get("sector"),
                }
            )
        )
        # Region aggregates count a fund under the region it invests in, not
        # its domicile; the domicile stays on the row (#9296).
        r["domicile_region"] = normalise_optional_region(
            _first_nonempty_str(r.get("domicile_region"), classification_meta.get("region"), r.get("region"))
        )
        r["region"] = normalise_optional_region(
            exposure_region(
                {
                    **classification_meta,
                    "name": classification_meta.get("name") or r.get("name"),
                    "region": r.get("region"),
                }
            )
        )
        if not _first_nonempty_str(r.get("grouping")):
            fallback = _first_nonempty_str(
                r.get("sector"),
                r.get("currency"),
                r.get("region"),
            )
            r["grouping"] = fallback or "Unknown"
            r["grouping_id"] = None
            r["_grouping_from_fallback"] = True
        cost_suspect = r.pop("_cost_suspect", False)
        cost_unknown = r.pop("_cost_unknown", False)
        r.pop("_suspect_units", None)
        if cost_suspect:
            r["cost_basis_source"] = BOOK_COST_SUSPECT_SOURCE
        elif cost_unknown:
            r["cost_basis_source"] = "unknown"
        else:
            r["cost_basis_source"] = None
        r.pop("_grouping_from_fallback", None)
        r.pop("_snapshot_native_price", None)
        r.pop("_snapshot_native_currency", None)

    return list(rows.values())


def aggregate_by_ticker(portfolio: dict | VirtualPortfolio, base_currency: str = "GBP") -> List[dict]:
    """Collapse a nested portfolio tree into one row per ticker,
    enriched with latest-price snapshot.

    Values are converted to ``base_currency`` using recent FX rates.

    ``cost_basis_source`` on a row is ``"book_suspect"`` if any contributing
    holding has an implausible booked cost (#8472), else ``"unknown"`` if any
    has a guessed cost (#7785), else ``None``. Book-suspect holdings are
    excluded from ``cost_gbp``/``gain_gbp``/``gain_pct`` (those cover only the
    remaining holdings) but still count in ``units``/``market_value_gbp``.
    """
    rows = _aggregate_ticker_rows(portfolio, base_currency)
    for r in rows:
        r.pop("_unreliable_cost_split", None)
        r.pop("_fx_rate_missing", None)
    return rows


def _track_unreliable_lot(row: dict, holding: dict, cost: float, suspect: bool) -> None:
    """Accumulate an unreliable-cost holding's figures on ``row`` (#8488).

    Lets sector/region aggregates drop exactly that holding's share of the
    row's ``cost_gbp``/``gain_gbp`` while keeping the reliable holdings' share.
    Book-suspect holdings are already kept out of the row's cost and gain, so
    only their units and market value are tracked.
    """
    lots = row.setdefault(
        "_unreliable_lots",
        {"units": 0.0, "unknown_units": 0.0, "cost": 0.0, "market_value": 0.0, "gain": 0.0},
    )
    units = _safe_num(holding.get("units"))
    lots["units"] += units
    lots["market_value"] += _safe_num(holding.get("market_value_gbp"))
    if not suspect:
        lots["unknown_units"] += units
        lots["cost"] += cost
        lots["gain"] += _safe_num(holding.get("gain_gbp"))


def _unreliable_cost_split(row: dict, price_based: bool, rate: float) -> tuple[float, float, float]:
    """Return ``(cost, gain, market_value)`` in base currency contributed to
    ``row`` by its unreliable-cost holdings, popping the tracking state.

    ``price_based`` mirrors how the row's own figures were finalised: when its
    market value and gain were recomputed from ``last_price_gbp`` (snapshot or
    cash) the unreliable share is recomputed the same way, otherwise it is the
    sum of the holdings' own figures scaled by the FX ``rate``.
    """
    lots = row.pop("_unreliable_lots", None)
    if not lots:
        return 0.0, 0.0, 0.0
    cost = round(lots["cost"] * rate, 2)
    if price_based:
        price = _safe_num(row.get("last_price_gbp"))
        market_value = round(lots["units"] * price, 2)
        gain = round(lots["unknown_units"] * price - cost, 2)
    else:
        market_value = round(lots["market_value"] * rate, 2)
        gain = round(lots["gain"] * rate, 2)
    return cost, gain, market_value


def _costed_market_value(row: dict, price: float) -> float:
    """Market value of the row's units that ``cost_gbp`` covers, i.e. excluding
    units of book-suspect holdings (#8472), at ``price``."""
    units = _safe_num(row.get("units")) - _safe_num(row.get("_suspect_units"))
    return round(units * price, 2)


# Kept as module attributes for existing callers; the tables live in
# backend.common.sector_labels so holding enrichment can share them (#8530).
_REGION_ALIASES: Dict[str, str] = REGION_ALIASES
_SECTOR_ALIASES: Dict[str, str] = SECTOR_ALIASES
_normalise_region_label = normalise_region_label
_normalise_sector_label = normalise_sector_label


_FIELD_SOURCE_PRIORITY = {"holding": 3, "security_meta": 2, "instrument_meta": 1}


def _field_group_key(row: dict, field: str) -> str:
    """Group label for ``row`` by sector/region, or ``"Unknown"`` when the value
    is missing or only backed by low-priority instrument metadata."""
    key_value = row.get(field)
    key = key_value.strip() if isinstance(key_value, str) else None
    priority = _FIELD_SOURCE_PRIORITY.get(row.get(f"_{field}_source") or "", 0)
    if not key or priority < 2:
        return "Unknown"
    if field == "region":
        return _normalise_region_label(key)
    if field == "sector":
        return _normalise_sector_label(key)
    return key


def _aggregate_by_field(
    portfolio: dict | VirtualPortfolio,
    field: str,
    base_currency: str = "GBP",
    key_fn: Callable[[dict], str] | None = None,
) -> List[dict]:
    """Helper to aggregate ticker rows by ``field`` (e.g. sector/region).

    ``key_fn`` overrides how a row's group label is derived; by default it is
    :func:`_field_group_key`.

    Holdings with an unreliable cost basis (``is_cost_basis_unreliable``:
    guessed or book-suspect) are left out of ``cost_gbp``/``gain_gbp`` -- and so
    of ``gain_pct`` and the ``contribution_pct`` denominator -- but still count
    in ``market_value_gbp``/``weight_pct``. Their market value is reported per
    group as ``unknown_cost_market_value_gbp`` (#8488).
    """
    rows = _aggregate_ticker_rows(portfolio, base_currency)
    groups: Dict[str, dict] = {}
    for r in rows:
        key = key_fn(r) if key_fn is not None else _field_group_key(r, field)
        g = groups.setdefault(
            key,
            {
                field: key,
                "market_value_gbp": 0.0,
                "gain_gbp": 0.0,
                "cost_gbp": 0.0,
                "unknown_cost_market_value_gbp": 0.0,
                "currency": base_currency,
            },
        )
        excluded_cost, excluded_gain, excluded_value = r.pop("_unreliable_cost_split", None) or (0.0, 0.0, 0.0)
        g["market_value_gbp"] += _safe_num(r.get("market_value_gbp"))
        g["gain_gbp"] += _safe_num(r.get("gain_gbp")) - excluded_gain
        g["cost_gbp"] += _safe_num(r.get("cost_gbp")) - excluded_cost
        g["unknown_cost_market_value_gbp"] += excluded_value

    total_cost = sum(g["cost_gbp"] for g in groups.values())
    # Portfolio weight is share of market value, not of cost: cost-based shares
    # drift from what the holding is actually worth today, which is the number
    # callers mean by "weight". Deliberately a different denominator from
    # contribution_pct below, which is a gain contribution measured against cost.
    total_market_value = sum(g["market_value_gbp"] for g in groups.values())
    for g in groups.values():
        cost = g["cost_gbp"]
        g["gain_pct"] = (g["gain_gbp"] / cost * 100.0) if cost else None
        # Percentage points, not a fraction: the *100.0 above is the contract
        # every consumer (frontend charts, /allocation, tests) relies on, so
        # e.g. a 12% contribution is stored as 12.0, never 0.12 (#10030).
        g["contribution_pct"] = (g["gain_gbp"] / total_cost * 100.0) if total_cost else None
        g["weight_pct"] = (g["market_value_gbp"] / total_market_value * 100.0) if total_market_value else None
    return list(groups.values())


def aggregate_by_sector(portfolio: dict | VirtualPortfolio, base_currency: str = "GBP") -> List[dict]:
    """Return aggregated holdings grouped by sector with return contribution."""
    return _aggregate_by_field(portfolio, "sector", base_currency)


def aggregate_by_region(portfolio: dict | VirtualPortfolio, base_currency: str = "GBP") -> List[dict]:
    """Return aggregated holdings grouped by region with return contribution."""
    return _aggregate_by_field(portfolio, "region", base_currency)


UNKNOWN_CURRENCY_LABEL = "Unknown"


def _cash_currency(ticker: str) -> str | None:
    """``USD`` for ``CASH.USD`` or legacy ``USD.CASH`` tickers, else None."""
    return cash_ticker_currency(ticker)


def _quote_currency_key(row: dict) -> str:
    """The currency ``row``'s instrument is quoted in, with pence folded into GBP.

    Uses the row's own ``currency`` (holding, then instrument/security
    metadata), then a cash ticker's currency, then the listing exchange's
    currency (``EXCHANGE_TO_CCY``). Anything still unresolved is bucketed as
    ``"Unknown"`` rather than silently assumed to be GBP.
    """
    ticker = str(row.get("ticker") or "")
    raw = _first_nonempty_str(row.get("currency"))
    if not raw and is_cash_instrument(ticker, row.get("instrument_type")):
        raw = _cash_currency(ticker)
    if not raw:
        raw = EXCHANGE_TO_CCY.get(str(row.get("exchange") or "").strip().upper())
    if not raw:
        return UNKNOWN_CURRENCY_LABEL
    return CurrencyNormaliser.from_raw(raw).display_code


def holding_quote_currency(holding: dict) -> str:
    """The quote currency of one holding, as :func:`aggregate_by_currency` buckets it.

    Builds the same ticker, exchange and currency (holding, then security,
    then instrument metadata) the aggregate rows use and applies
    ``_quote_currency_key``, so GBX folds into GBP and an unresolvable
    holding is ``UNKNOWN_CURRENCY_LABEL`` (#9725).
    """
    tkr = (holding.get("ticker") or "").upper()
    if not tkr:
        return UNKNOWN_CURRENCY_LABEL
    full_tkr, _, exch = _holding_ticker_parts(holding, tkr)
    instrument_meta = get_instrument_meta(full_tkr) or _DEFAULT_META.get(full_tkr, {})
    currency = _first_nonempty_str(holding.get("currency"))
    if currency is None:
        security_meta = get_security_meta(full_tkr) or {}
        currency = _first_nonempty_str(security_meta.get("currency"), instrument_meta.get("currency"))
    row = {
        "ticker": full_tkr,
        "exchange": exch,
        "currency": currency,
        "instrument_type": explicit_instrument_type(instrument_meta),
    }
    return _quote_currency_key(row)


def _missing_fx_holdings(quote_currency: str, rows: List[dict]) -> List[dict]:
    """``unconverted_holdings`` entries for ``rows`` not valued at a stored GBP rate.

    A row is flagged when any of its holdings reports ``fx_rate_source ==
    "missing"`` (#9664: no rate at all, so it is left unpriced), or when its
    quote currency has no stored GBP rate -- read from the FX cache only,
    never Yahoo (#8028) -- so it is at best valued at an approximate
    fallback constant.
    """
    no_stored_rate = quote_currency not in ("GBP", UNKNOWN_CURRENCY_LABEL) and (
        cached_fx_rate_to_gbp(quote_currency) is None
    )
    return [
        {"ticker": str(r.get("ticker") or ""), "currency": quote_currency, "reason": FX_MISSING_ALL_DATES}
        for r in rows
        if no_stored_rate or r.get("_fx_rate_missing")
    ]


def aggregate_by_currency(portfolio: dict | VirtualPortfolio, base_currency: str = "GBP") -> List[dict]:
    """Return aggregated holdings grouped by quote currency (#9686).

    Each group's label is in ``quote_currency`` (``currency`` stays the
    reporting currency, as on the sector/region aggregates). This is the
    currency an instrument is *listed* in, not its underlying economic
    exposure: a GBP-quoted global tracker counts as GBP. GBX/GBp pence
    listings are folded into GBP.

    Each group also lists, under ``UNCONVERTED_HOLDINGS_KEY``, its holdings
    whose quote currency has no stored GBP rate (the #9671 convention).
    """
    rows_by_key: Dict[str, List[dict]] = defaultdict(list)

    def _key(row: dict) -> str:
        key = _quote_currency_key(row)
        rows_by_key[key].append(row)
        return key

    groups = _aggregate_by_field(portfolio, "quote_currency", base_currency, key_fn=_key)
    for g in groups:
        g[UNCONVERTED_HOLDINGS_KEY] = _missing_fx_holdings(g["quote_currency"], rows_by_key[g["quote_currency"]])
    return groups


# ──────────────────────────────────────────────────────────────
# Performance helpers
# ──────────────────────────────────────────────────────────────
def _effective_days(
    days: int,
    *,
    requested_pricing_date: date | None,
    reporting_date: date | None,
) -> int:
    if requested_pricing_date is None:
        return days
    anchor = reporting_date or requested_pricing_date
    delta = (date.today() - anchor).days
    return days + max(0, delta)


def _performance_portfolio(name: str, *, group: bool, reporting_date: date) -> Dict[str, Any]:
    """``name``'s portfolio (a group's with ``group``) at ``reporting_date``.

    Every performance metric starts from this build, so it is shared across
    the parallel ``/performance`` requests (see
    :func:`portfolio_cache.memoised`, #10755).
    """

    def build() -> Dict[str, Any]:
        if group:
            return group_portfolio.build_group_portfolio(name, pricing_date=reporting_date)
        return portfolio_mod.build_owner_portfolio(name, pricing_date=reporting_date)

    return portfolio_cache.memoised(("portfolio", name, group, reporting_date), build)


def compute_owner_performance(
    owner: str,
    days: int = 365,
    include_flagged: bool = False,
    include_cash: bool = True,
    *,
    pricing_date: date | None = None,
    group: bool = False,
    ledger_cumulative_return: bool = False,
) -> Dict[str, Any]:
    """Daily values and returns for ``owner``; see :func:`_current_holdings_performance`.

    By default ``history[].cumulative_return`` is the price-only return of
    today's holdings. With ``ledger_cumulative_return`` (the ``/performance``
    routes set it, #10128) it is the ledger total return instead, and the
    price-only figure is kept as ``price_return``; see
    :func:`with_ledger_cumulative_return`. Values and drawdown never change.
    """
    result = _current_holdings_performance(
        owner,
        days,
        include_flagged,
        include_cash,
        pricing_date=pricing_date,
        group=group,
    )
    if not ledger_cumulative_return:
        return result
    return with_ledger_cumulative_return(
        result, owner, group=group, pricing_date=pricing_date, include_cash=include_cash
    )


def _current_holdings_performance(
    owner: str,
    days: int = 365,
    include_flagged: bool = False,
    include_cash: bool = True,
    *,
    pricing_date: date | None = None,
    group: bool = False,
) -> Dict[str, Any]:
    """Return daily portfolio values and returns for an ``owner``.

    The calculation uses current holdings and fetches closing prices from the
    meta timeseries cache for the requested rolling window. Instruments flagged
    in the price snapshot are skipped unless ``include_flagged`` is ``True``.
    The result is returned as ``{"history": [...], "max_drawdown": float}`` where
    ``history`` is a list of records::

        {
            "date": "2024-01-01",
            "value": 1234.56,
            "daily_return": 0.0012,
            "weekly_return": 0.0345,
            "cumulative_return": 0.0567,
            "running_max": 1500.0,
            "drawdown": -0.18,
        }

    Returns ``{"history": [], "max_drawdown": None}`` if the owner or
    timeseries data is missing.

    Set ``group=True`` to treat ``owner`` as a group slug (see
    ``backend.common.group_portfolio``) and aggregate holdings across every
    member of that group instead of a single owner's holdings.

    Holdings are valued in GBP through :func:`_gbp_holding_values`, the path
    the max-drawdown series uses, so ``history[].value`` matches its
    ``series[].portfolio_value``. Holdings missing FX rates on some or all dates are listed
    under ``unconverted_holdings``.
    """

    calc = PricingDateCalculator(reporting_date=pricing_date)
    pf = _performance_portfolio(owner, group=group, reporting_date=calc.reporting_date)

    from backend.common import instrument_api

    flagged = {k.upper() for k, v in _PRICE_SNAPSHOT.items() if v.get("flagged")}

    holdings: List[tuple[str, str, float]] = []
    for acct in pf.get("accounts", []):
        for h in acct.get("holdings", []):
            tkr = (h.get("ticker") or "").upper()
            if not tkr:
                continue
            if not include_cash and is_cash_ticker(tkr):
                continue
            units = _safe_num(h.get("units"))
            if not units:
                continue

            resolved = instrument_api._resolve_full_ticker(tkr, _PRICE_SNAPSHOT)
            if resolved:
                sym, inferred = resolved
            else:
                sym, inferred = (tkr.split(".", 1) + [None])[:2]
                if not h.get("exchange"):
                    logger.debug("Could not resolve exchange for %s; defaulting to L", sanitise_log_value(tkr))
            exch = (h.get("exchange") or inferred or "L").upper()
            sym, exch = cash_price_key(tkr, sym, exch)
            full = f"{sym}.{exch}".upper()
            if not include_flagged and full in flagged:
                logger.debug("Skipping flagged instrument %s", sanitise_log_value(full))
                continue
            holdings.append((sym, exch, units))

    if not holdings:
        return {
            "history": [],
            "max_drawdown": None,
            "reporting_date": calc.reporting_date.isoformat(),
            "previous_date": calc.previous_pricing_date.isoformat(),
            "data_quality_issues": [],
        }

    effective_days = _effective_days(
        days,
        requested_pricing_date=pricing_date,
        reporting_date=calc.reporting_date,
    )
    # Holdings are valued in GBP by the same path as the max-drawdown series
    # (#9678): pence scaled, other currencies at the stored FX rate per date,
    # and summed on the same carried-forward date grid (#9696, see
    # :func:`_aligned_holding_frame`).
    window = _series_window(days, effective_days, calc.reporting_date)
    per_holding, unconverted, _unpriced = _gbp_holding_values(holdings, effective_days, window, total_return=False)
    total = _aligned_holding_frame([values for values, _basis in per_holding]).sum(axis=1, min_count=1)
    total.index.name = "Date"

    if total.empty:
        return {
            "history": [],
            "max_drawdown": None,
            "reporting_date": calc.reporting_date.isoformat(),
            "previous_date": calc.previous_pricing_date.isoformat(),
            "data_quality_issues": [],
            UNCONVERTED_HOLDINGS_KEY: unconverted,
        }

    total = total.sort_index()
    total = total[total.index <= calc.reporting_date]
    if days:
        total = total.tail(days)
    if _detect_single_day_flash_crash is not None:
        total, data_quality_issues = _detect_single_day_flash_crash(total)
    else:
        data_quality_issues = []
    perf = total.sort_index().to_frame(name="value")
    perf = perf.loc[[idx.weekday() < 5 for idx in perf.index]]

    if perf.empty:
        return {
            "history": [],
            "max_drawdown": None,
            "reporting_date": calc.reporting_date.isoformat(),
            "previous_date": calc.previous_pricing_date.isoformat(),
            "data_quality_issues": data_quality_issues,
            UNCONVERTED_HOLDINGS_KEY: unconverted,
        }

    perf["daily_return"] = perf["value"].pct_change()
    perf["weekly_return"] = perf["value"].pct_change(5)
    start_val = perf["value"].iloc[0]
    perf["cumulative_return"] = perf["value"] / start_val - 1
    perf["running_max"] = perf["value"].cummax()
    perf["drawdown"] = perf["value"] / perf["running_max"] - 1
    max_drawdown = float(perf["drawdown"].min())

    perf = perf.reset_index().rename(columns={"index": "date"})

    out: List[Dict] = []
    for row in perf.itertuples(index=False):
        raw_date = row.Date
        if isinstance(raw_date, datetime):
            raw_date = raw_date.date()
        out.append(
            {
                "date": raw_date.isoformat(),
                "value": round(float(row.value), 2),
                "daily_return": (float(row.daily_return) if pd.notna(row.daily_return) else None),
                "weekly_return": (float(row.weekly_return) if pd.notna(row.weekly_return) else None),
                "cumulative_return": (float(row.cumulative_return) if pd.notna(row.cumulative_return) else None),
                "running_max": round(float(row.running_max), 2),
                "drawdown": (float(row.drawdown) if pd.notna(row.drawdown) else None),
            }
        )

    reporting_date_iso = out[-1]["date"] if out else calc.reporting_date.isoformat()
    previous_date_iso = out[-2]["date"] if len(out) >= 2 else calc.previous_pricing_date.isoformat()

    return {
        "history": out,
        "max_drawdown": max_drawdown,
        "reporting_date": reporting_date_iso,
        "previous_date": previous_date_iso,
        "data_quality_issues": data_quality_issues,
        UNCONVERTED_HOLDINGS_KEY: unconverted,
    }


def portfolio_value_breakdown(owner: str, date: str) -> List[Dict[str, Any]]:
    """Return each holding's units, price and value for ``date``."""

    try:
        target = datetime.fromisoformat(date).date()
    except ValueError as exc:
        raise ValueError(f"Invalid date: {date}") from exc

    pf = portfolio_mod.build_owner_portfolio(owner)

    from backend.common import instrument_api

    holdings: Dict[str, Dict[str, Any]] = {}
    for acct in pf.get("accounts", []):
        for h in acct.get("holdings", []):
            tkr = (h.get("ticker") or "").upper()
            if not tkr:
                continue
            units = _safe_num(h.get("units"))
            if not units:
                continue
            resolved = instrument_api._resolve_full_ticker(tkr, _PRICE_SNAPSHOT)
            if resolved:
                sym, inferred = resolved
            else:
                sym, inferred = (tkr.split(".", 1) + [None])[:2]
                if not h.get("exchange"):
                    logger.debug("Could not resolve exchange for %s; defaulting to L", sanitise_log_value(tkr))
            exch = (h.get("exchange") or inferred or "L").upper()
            sym, exch = cash_price_key(tkr, sym, exch)
            key = f"{sym}.{exch}"
            row = holdings.setdefault(
                key,
                {"ticker": sym, "exchange": exch, "units": 0.0},
            )
            row["units"] += units

    result: List[Dict[str, Any]] = []
    for row in holdings.values():
        price, _src = _get_price_for_date_scaled(row["ticker"], row["exchange"], target)
        if price is not None:
            row["price"] = round(price, 4)
            row["value"] = round(row["units"] * price, 2)
        else:
            row["price"] = None
            row["value"] = None
        result.append(row)

    return result


def _series_holdings(name: str, *, group: bool, reporting_date: date) -> List[tuple[str, str, float]]:
    """``(symbol, exchange, units)`` of the current holdings that the value series prices."""
    pf = _performance_portfolio(name, group=group, reporting_date=reporting_date)

    from backend.common import instrument_api

    flagged = {k.upper() for k, v in _PRICE_SNAPSHOT.items() if v.get("flagged")}
    holdings: List[tuple[str, str, float]] = []
    for acct in pf.get("accounts", []):
        for h in acct.get("holdings", []):
            tkr = (h.get("ticker") or "").upper()
            if not tkr:
                continue
            units = _safe_num(h.get("units"))
            if not units:
                continue
            resolved = instrument_api._resolve_full_ticker(tkr, _PRICE_SNAPSHOT)
            if resolved:
                sym, inferred = resolved
            else:
                sym, inferred = (tkr.split(".", 1) + [None])[:2]
                if not h.get("exchange"):
                    logger.debug("Could not resolve exchange for %s; defaulting to L", sanitise_log_value(tkr))
            exch = (h.get("exchange") or inferred or "L").upper()
            sym, exch = cash_price_key(tkr, sym, exch)
            full = f"{sym}.{exch}".upper()
            if full in flagged:
                logger.debug("Skipping flagged instrument %s", sanitise_log_value(full))
                continue
            holdings.append((sym, exch, units))
    return holdings


def _holding_closes(ticker: str, exchange: str, effective_days: int) -> pd.Series | None:
    """Numeric traded closes of one holding indexed by date, or ``None`` when there are none."""
    df = load_meta_timeseries(ticker, exchange, effective_days)
    if df.empty or "Date" not in df.columns or "Close" not in df.columns:
        return None
    df = df[["Date", "Close"]].copy()
    df["Date"] = pd.to_datetime(df["Date"]).dt.date
    closes = pd.to_numeric(df.set_index("Date")["Close"], errors="coerce")
    valid_closes = closes.dropna()
    if valid_closes.empty:
        return None
    if valid_closes.shape[0] != closes.shape[0]:
        logger.warning(
            "Discarding %d non-numeric closes for %s.%s while rebuilding portfolio series",
            closes.shape[0] - valid_closes.shape[0],
            sanitise_log_value(ticker),
            sanitise_log_value(exchange),
        )
    return valid_closes


def _aligned_holding_frame(value_series: list[pd.Series]) -> pd.DataFrame:
    """Each holding's values as a column on the union of their dates, missing prices carried forward.

    A holding only has rows for the dates it has a close -- an LSE line has
    none on a UK bank holiday a NYSE line trades through, a suspended line
    none until it resumes. Counting a missing date as £0 would be a fake
    crash that reverses when the price returns, so the last known value is
    carried forward with no limit: the holding is still owned however stale
    its price. Dates before a holding's first close stay NaN, which a sum
    skips. Both valuation paths -- :func:`compute_owner_performance` and the
    max-drawdown series via :func:`_sum_holding_values` -- sum this frame, so
    they agree to the penny (#9696). FX gaps are a separate, bounded rule
    (see :func:`_gbp_rates`).
    """
    if not value_series:
        return pd.DataFrame(dtype=float)
    # A duplicated date (shouldn't happen) would break the column alignment.
    deduped = [values[~values.index.duplicated(keep="last")] for values in value_series]
    return pd.concat(deduped, axis=1).sort_index().ffill()


def _sum_holding_values(value_series: list[pd.Series], days: int, reporting_date: date) -> pd.Series:
    """Daily portfolio value: the holdings' values summed (gaps carried), last ``days`` rows."""
    if not value_series:
        return pd.Series(dtype=float)

    total = _aligned_holding_frame(value_series).sum(axis=1, min_count=1)

    total = total.sort_index()
    total = total[total.index <= reporting_date]
    if days:
        total = total.tail(days)
    if _detect_single_day_flash_crash is not None:
        total, _issues = _detect_single_day_flash_crash(
            total,
            rebound_drop_pct_threshold=1.0,
            rebound_jump_pct_threshold=1.0,
        )
        if _issues:
            logger.info("Repaired %d near-zero portfolio value anomalies in series path", len(_issues))
    return total


# Breakdown key listing the holdings whose closes could not be converted to
# GBP on some dates (those dates count as missing prices) or on any date (the
# holding is left out of the value series).
UNCONVERTED_HOLDINGS_KEY = "unconverted_holdings"
# ``attrs`` key on the value series listing the non-cash holdings left out of
# it for want of closes, each with the return basis it would have had (#9606).
UNPRICED_HOLDINGS_KEY = "unpriced_holdings"


def _holding_currency(ticker: str, exchange: str) -> CurrencyNormaliser:
    """The currency a holding's closes are quoted in.

    ``CASH.<ccy>`` (or legacy ``<ccy>.CASH``) is in ``<ccy>``. Anything else
    takes :func:`backend.timeseries.cache.instrument_currency` -- the metadata
    currency, else the exchange's -- which the timeseries loader's own FX step
    uses. An instrument with neither (no metadata currency, an exchange
    missing from ``EXCHANGE_TO_CCY``) counts as GBP there, and so here, so this
    series and ``ledger_performance.load_gbp_closes`` value it the same way.
    """
    if is_cash_listing(ticker, exchange):
        return CurrencyNormaliser.from_raw(exchange if ticker.upper() == CASH_SYMBOL else ticker)
    return CurrencyNormaliser.from_raw(instrument_currency(ticker, exchange))


def _gbp_rates(currency: str, index: pd.Index) -> pd.Series:
    """GBP per unit of ``currency`` on each date of ``index``, from the stored FX history.

    Reads ``timeseries/fx/<ccy>.parquet`` through
    :func:`backend.timeseries.cache.load_fx_history` (never fetches) and
    aligns it with :func:`backend.timeseries.cache.align_fx_rates`, the gap
    rule the timeseries loader's ``Close_gbp`` uses too (#9759): each date
    takes the latest rate at most :data:`_MAX_FX_GAP_FILL_DAYS` before it; a
    date without one is NaN, as is every date when nothing is stored. Past
    the window the holding is left out of the value series rather than
    summed in its own currency (#7786).
    """
    if currency == "GBP":
        return pd.Series(1.0, index=index)
    days = pd.DatetimeIndex(pd.to_datetime(index))
    if days.empty:
        return pd.Series(float("nan"), index=index)
    fx = load_fx_history(currency, (days.min() - pd.Timedelta(days=_MAX_FX_GAP_FILL_DAYS)).date(), days.max().date())
    return align_fx_rates(fx, index)


def _closes_in_gbp(closes: pd.Series, ticker: str, exchange: str) -> tuple[pd.Series, str, pd.Index]:
    """``(closes in GBP, currency, dates with no usable FX rate)``.

    The conversion the dashboard and ``ledger_performance.load_gbp_closes``
    apply: the instrument's scaling override (``scaling_overrides.json``, else
    pence metadata) via :func:`get_scaling_override`, then for a non-sterling
    currency the stored FX rate of each date (as ``instrument_proxy._to_gbp``
    does, but with a bounded fill). Cash is 1.0 per unit of its currency and
    is only converted. ``closes`` must be sorted by date.

    Conversion is per date: a date with no rate within the fill window is
    dropped from the returned closes (and listed as missing), so callers treat
    it like a missing price. With no usable rate on any date the closes come
    back empty: the holding cannot be valued in GBP at all.
    """
    norm = _holding_currency(ticker, exchange)
    currency = "GBP" if norm.is_pence else norm.canonical
    if _is_cash_holding(ticker, exchange):
        scale = norm.pence_factor
    else:
        scale = get_scaling_override(ticker, exchange, None) or 1.0
    rates = _gbp_rates(currency, closes.index)
    missing = closes.index[rates.isna().to_numpy()]
    converted = (closes * scale * rates).dropna()
    return converted, currency, missing


def _cash_closes(window_start: date, reporting_date: date) -> pd.Series:
    """1.0 per unit on each business day of the window, for cash with no stored series."""
    days = pd.bdate_range(window_start, reporting_date)
    return pd.Series(1.0, index=[day.date() for day in days])


def _window_closes(
    ticker: str,
    exchange: str,
    effective_days: int,
    window: tuple[date, date],
    *,
    total_return: bool,
) -> tuple[pd.Series, str | None] | None:
    """A holding's native closes up to the end of ``window`` with their return basis; ``None`` if unpriced.

    With ``total_return`` the closes go through :func:`total_return_closes`
    (dividends reinvested, in the closes' own currency, so before any
    conversion). Cash with no stored series is 1.0 on each business day of
    ``window`` (start, reporting date). Its basis is ``None``: it has no
    income on either basis.
    """
    window_start, reporting_date = window
    closes = _holding_closes(ticker, exchange, effective_days)
    is_cash = _is_cash_holding(ticker, exchange)
    if closes is None and is_cash:
        closes = _cash_closes(window_start, reporting_date)
    if closes is None:
        return None
    basis: str | None = None if is_cash else PRICE_RETURN_BASIS  # cash has no dividends to reinvest or miss
    if is_cash:
        closes = pd.Series(1.0, index=closes.index)  # a unit of cash is worth one unit of its currency
    elif total_return:
        closes, basis = total_return_closes(closes, ticker, exchange)
    closes = closes.sort_index()
    closes = closes[closes.index <= reporting_date]
    if closes.empty:
        return None
    return closes, basis


# ``reason`` of an ``unconverted_holdings`` entry.
FX_MISSING_ALL_DATES = "no stored FX rate"  # left out of the series entirely
FX_MISSING_SOME_DATES = "no stored FX rate on some dates"  # those dates treated as missing prices


def _report_unconverted(
    ticker: str,
    exchange: str,
    currency: str,
    missing: pd.Index,
    *,
    excluded: bool,
) -> dict[str, Any]:
    """Log and describe a holding with dates that have no usable FX rate.

    ``excluded`` when no date had a rate, so the holding is left out of the
    series; otherwise only the ``missing`` dates lack a value.
    """
    first, last = min(missing), max(missing)
    message = (
        "Leaving out %s.%s: no stored %s->GBP rate on any of its %s dates (%s to %s)"
        if excluded
        else "Partly valuing %s.%s: no stored %s->GBP rate on %s dates (%s to %s)"
    )
    logger.warning(
        message,
        sanitise_log_value(ticker),
        sanitise_log_value(exchange),
        sanitise_log_value(currency),
        sanitise_log_value(len(missing)),
        sanitise_log_value(first),
        sanitise_log_value(last),
    )
    return {
        "ticker": f"{ticker}.{exchange}",
        "currency": currency,
        "reason": FX_MISSING_ALL_DATES if excluded else FX_MISSING_SOME_DATES,
        "missing_fx_days": len(missing),
        "first": pd.Timestamp(first).date().isoformat(),
        "last": pd.Timestamp(last).date().isoformat(),
    }


def _series_window(days: int, effective_days: int, reporting_date: date) -> tuple[date, date]:
    """``(start, reporting_date)`` of a ``days`` window, for cash with no stored series."""
    return reporting_date - timedelta(days=days or effective_days), reporting_date


def _gbp_holding_values(
    holdings: List[tuple[str, str, float]],
    effective_days: int,
    window: tuple[date, date],
    *,
    total_return: bool,
) -> tuple[list[tuple[pd.Series, str | None]], list[dict[str, Any]], list[dict[str, Any]]]:
    """:func:`_price_gbp_holding_values`, shared across the parallel ``/performance`` requests (#10755).

    Alpha and tracking error price the same holdings on a total-return basis,
    and max drawdown and the value history on a price basis, so each pair
    shares one pricing pass (see :func:`portfolio_cache.memoised`).
    """
    # Order-sensitive: the callers share a pass only because ``_series_holdings``
    # and ``compute_owner_performance`` list holdings in the portfolio's stored
    # order with the same filters. test_performance_inputs_cache pins that.
    key = ("gbp_holding_values", tuple(holdings), effective_days, window, total_return)
    return portfolio_cache.memoised(
        key, lambda: _price_gbp_holding_values(holdings, effective_days, window, total_return=total_return)
    )


def _price_gbp_holding_values(
    holdings: List[tuple[str, str, float]],
    effective_days: int,
    window: tuple[date, date],
    *,
    total_return: bool,
) -> tuple[list[tuple[pd.Series, str | None]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Each holding's GBP value series with its return basis, the holdings missing FX rates, and the unpriced.

    The one GBP valuation path (#7786, #9678): the value series behind max
    drawdown, alpha and tracking error and ``compute_owner_performance`` all
    price holdings here. Closes come from :func:`_window_closes` and are
    converted by :func:`_closes_in_gbp`. Dates with no usable FX rate are
    absent from a holding's values, so each caller's gap handling for missing
    prices applies to them; the holding is listed (with those dates) in the
    second list, and left out entirely only when no date could be converted.
    The third list holds the non-cash holdings with no closes in the window
    (see :func:`_unpriced_holding`) and those that priced but could not be
    converted on any date, the latter with the basis their closes were
    priced on.
    """
    per_holding: list[tuple[pd.Series, str | None]] = []
    unconverted: list[dict[str, Any]] = []
    unpriced: list[dict[str, Any]] = []
    for ticker, exchange, units in holdings:
        priced = _window_closes(ticker, exchange, effective_days, window, total_return=total_return)
        if priced is None:
            if not _is_cash_holding(ticker, exchange):
                unpriced.append(_unpriced_holding(ticker, exchange, window[0], total_return=total_return))
            continue
        closes, basis = priced
        gbp_closes, currency, missing = _closes_in_gbp(closes, ticker, exchange)
        if not missing.empty:
            unconverted.append(_report_unconverted(ticker, exchange, currency, missing, excluded=gbp_closes.empty))
        if gbp_closes.empty:
            # Priced successfully but no date could be converted to GBP: the
            # holding has a *known* basis (``basis`` from the priced path), so
            # surface it under ``unpriced`` rather than dropping it silently --
            # it must still seed ``bases`` in ``_portfolio_return_basis``
            # (#9606, #10338). Cash (basis ``None``) is excluded, matching the
            # no-closes path above.
            if basis is not None:
                unpriced.append(_unpriced_entry(ticker, exchange, basis))
            continue
        per_holding.append((gbp_closes * units, basis))
    return per_holding, unconverted, unpriced


def _unpriced_holding(ticker: str, exchange: str, window_start: date, *, total_return: bool) -> dict[str, Any]:
    """An ``unpriced_holdings`` entry: a holding left out for want of closes, with its intended basis (#9606).

    The basis is the one it would have had if priced: on the total-return
    path, :func:`stored_return_basis` with the window start standing in for
    the first close (``"total"`` when corporate actions are stored for it and,
    if they hold no dividends, confirmed from the window start), else
    ``"price"``.
    """
    basis = stored_return_basis(ticker, exchange, first_close=window_start) if total_return else PRICE_RETURN_BASIS
    return _unpriced_entry(ticker, exchange, basis)


def _unpriced_entry(ticker: str, exchange: str, basis: str) -> dict[str, Any]:
    """The shape of an ``unpriced_holdings`` entry."""
    return {"ticker": f"{ticker}.{exchange}", "return_basis": basis}


def _holding_value_series(
    name: str,
    days: int,
    *,
    group: bool,
    pricing_date: date | None,
    total_return: bool,
) -> tuple[pd.Series, list[tuple[pd.Series, str | None]]]:
    """The summed GBP portfolio value series plus each holding's ``(values, return_basis)``.

    Every holding is valued in pounds sterling (#7786): pence lines are
    scaled and other currencies converted at the stored FX rate of each date
    (:func:`_closes_in_gbp`), so the series agrees with the dashboard. Dates
    with no usable FX rate count as missing prices; a holding with no usable
    rate at all is left out. Either way it is listed under
    ``total.attrs[UNCONVERTED_HOLDINGS_KEY]``. Non-cash holdings with no
    closes at all are listed under ``total.attrs[UNPRICED_HOLDINGS_KEY]``. With
    ``total_return`` the closes are first put on a total-return basis.
    """
    calc = PricingDateCalculator(reporting_date=pricing_date)
    holdings = _series_holdings(name, group=group, reporting_date=calc.reporting_date)
    effective_days = _effective_days(
        days,
        requested_pricing_date=pricing_date,
        reporting_date=calc.reporting_date,
    )
    window = _series_window(days, effective_days, calc.reporting_date)
    per_holding, unconverted, unpriced = _gbp_holding_values(
        holdings, effective_days, window, total_return=total_return
    )
    total = _sum_holding_values([values for values, _basis in per_holding], days, calc.reporting_date)
    total.attrs[UNCONVERTED_HOLDINGS_KEY] = unconverted
    total.attrs[UNPRICED_HOLDINGS_KEY] = unpriced
    return total, per_holding


def _unconverted_holdings(total: pd.Series) -> list[dict[str, Any]]:
    """The holdings :func:`_holding_value_series` left out of ``total`` for want of FX rates."""
    return list(total.attrs.get(UNCONVERTED_HOLDINGS_KEY, []))


def _portfolio_value_series(
    name: str,
    days: int = 365,
    *,
    group: bool = False,
    pricing_date: date | None = None,
) -> pd.Series:
    """Daily GBP value of the current holdings at their traded closes (price, no income).

    Max drawdown and the TWR / XIRR / CAGR fallbacks read this; it stays on
    traded prices. Alpha and tracking error use :func:`_portfolio_return_series`.
    Holdings missing FX rates on some or all dates are in :func:`_unconverted_holdings`.
    """
    total, _per_holding = _holding_value_series(name, days, group=group, pricing_date=pricing_date, total_return=False)
    return total


def _is_cash_holding(ticker: str, exchange: str) -> bool:
    """True for a ``CASH.<ccy>`` (or legacy ``<ccy>.CASH``) holding."""
    return is_cash_listing(ticker, exchange)


def _portfolio_return_basis(
    per_holding: list[tuple[pd.Series, str | None]],
    unpriced: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """``portfolio_return_basis`` and the share of value on price, from each holding's latest value.

    ``"total"`` when every non-cash holding has stored corporate actions,
    ``"price"`` when none has, ``"mixed"`` otherwise. Cash (basis ``None``)
    is left out of both.

    Unpriced holdings (``unpriced``, see :func:`_unpriced_holding`) count
    toward the label with the basis they would have had, so a price-only
    holding dropped for want of closes beside total-return holdings makes
    the label ``"mixed"``, not ``"total"`` (#9606). Having no value they
    cannot be weighted, so ``portfolio_price_basis_share`` stays the fraction
    of the priced non-cash holdings' latest value whose returns are price only
    (``None`` when no non-cash holding was priced); the unpriced holdings are
    returned under ``portfolio_unpriced_holdings`` so the gap is visible.
    """
    unpriced = list(unpriced or [])
    total_value = 0.0
    price_value = 0.0
    bases: set[str] = {entry["return_basis"] for entry in unpriced}
    for values, basis in per_holding:
        latest = values.dropna()
        if basis is None or latest.empty:
            continue
        bases.add(basis)
        value = abs(float(latest.iloc[-1]))
        total_value += value
        if basis == PRICE_RETURN_BASIS:
            price_value += value
    fields: dict[str, Any] = {"portfolio_unpriced_holdings": unpriced}
    if not bases:
        return {"portfolio_return_basis": PRICE_RETURN_BASIS, "portfolio_price_basis_share": None, **fields}
    basis = bases.pop() if len(bases) == 1 else MIXED_RETURN_BASIS
    share = price_value / total_value if total_value else None
    return {"portfolio_return_basis": basis, "portfolio_price_basis_share": share, **fields}


def _portfolio_return_series(
    name: str,
    days: int = 365,
    *,
    group: bool = False,
    pricing_date: date | None = None,
) -> tuple[pd.Series, dict[str, Any]]:
    """The current holdings' value with dividends reinvested, for alpha and tracking error (#9571).

    Same holdings, units and closes as :func:`_portfolio_value_series`, but
    each holding's closes are put on a total-return basis, like the benchmark.
    No dividend is counted twice: the series values today's units at
    historical closes and never includes cash balances or ledger income
    (``DIVIDEND`` transactions only reach ``ledger_performance``), so the
    reinvested stored dividends are the only income in it. Dividends are
    reinvested in each holding's own currency, then the closes are converted
    to GBP like the price series (#7786). Returns the series and its
    ``portfolio_return_basis`` fields (including the unpriced holdings), plus
    the holdings missing FX rates under ``UNCONVERTED_HOLDINGS_KEY``.
    """
    total, per_holding = _holding_value_series(name, days, group=group, pricing_date=pricing_date, total_return=True)
    unpriced = list(total.attrs.get(UNPRICED_HOLDINGS_KEY, []))
    return total, {
        **_portfolio_return_basis(per_holding, unpriced),
        UNCONVERTED_HOLDINGS_KEY: _unconverted_holdings(total),
    }


def _benchmark_daily_returns(benchmark: str, effective_days: int, reporting_date: date) -> tuple[pd.Series | None, str]:
    """Daily total returns of ``benchmark`` up to ``reporting_date``, with their basis (#9370).

    ``(None, "price")`` when the benchmark has no usable closes. Price returns
    (basis ``"price"``) when it has no stored corporate actions.
    """
    bench_tkr, bench_exch = (benchmark.split(".", 1) + ["L"])[:2]
    df = load_meta_timeseries(bench_tkr, bench_exch, effective_days)
    if df.empty or "Close" not in df.columns or "Date" not in df.columns:
        return None, PRICE_RETURN_BASIS
    df, basis = total_return_frame(df[["Date", "Close"]], bench_tkr, bench_exch)
    df = df.copy()
    df["Date"] = pd.to_datetime(df["Date"]).dt.date
    df = df[df["Date"] <= reporting_date]
    return df.set_index("Date")["Close"].pct_change().dropna(), basis


def _return_bases(portfolio_basis: dict[str, Any], benchmark_basis: str) -> dict[str, Any]:
    """The ``return_basis`` fields of an alpha / tracking-error breakdown.

    Both sides are total return where corporate actions are stored: the
    portfolio side from :func:`_portfolio_return_series` (#9571), the benchmark
    from :func:`_benchmark_daily_returns` (#9370).
    """
    return {**portfolio_basis, "benchmark_return_basis": benchmark_basis}


def _alpha_vs_benchmark(
    name: str,
    benchmark: str,
    days: int = 365,
    *,
    group: bool = False,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> tuple[float | None, dict[str, Any]]:
    calc = PricingDateCalculator(reporting_date=pricing_date)
    total, portfolio_basis = _portfolio_return_series(name, days, group=group, pricing_date=pricing_date)
    if total.empty:
        return None, {
            "series": [],
            "portfolio_cumulative_return": None,
            "benchmark_cumulative_return": None,
        }
    port_ret = total.pct_change().dropna()

    effective_days = _effective_days(
        days,
        requested_pricing_date=pricing_date,
        reporting_date=calc.reporting_date,
    )
    bench_ret, bench_basis = _benchmark_daily_returns(benchmark, effective_days, calc.reporting_date)
    if bench_ret is None:
        return None, {
            "series": [],
            "portfolio_cumulative_return": None,
            "benchmark_cumulative_return": None,
        }

    port_ret, bench_ret = port_ret.align(bench_ret, join="inner")
    if port_ret.empty:
        return None, {
            "series": [],
            "portfolio_cumulative_return": None,
            "benchmark_cumulative_return": None,
        }

    aligned = pd.DataFrame({"portfolio": port_ret, "benchmark": bench_ret})
    aligned = aligned.replace([np.inf, -np.inf], np.nan).dropna()

    max_reasonable_return = 10.0
    aligned = aligned[(aligned.abs() <= max_reasonable_return).all(axis=1)]
    if aligned.empty:
        return None, {
            "series": [],
            "portfolio_cumulative_return": None,
            "benchmark_cumulative_return": None,
        }

    port_cum_series = (1 + aligned["portfolio"]).cumprod() - 1
    bench_cum_series = (1 + aligned["benchmark"]).cumprod() - 1
    value = float(port_cum_series.iloc[-1] - bench_cum_series.iloc[-1])

    if not include_breakdown:
        return value, {}

    breakdown_series: list[dict[str, Any]] = []
    for idx, _row in aligned.iterrows():
        breakdown_series.append(
            {
                "date": idx.isoformat() if hasattr(idx, "isoformat") else str(idx),
                "portfolio_cumulative_return": float(port_cum_series.loc[idx]),
                "benchmark_cumulative_return": float(bench_cum_series.loc[idx]),
                "excess_cumulative_return": float(port_cum_series.loc[idx] - bench_cum_series.loc[idx]),
            }
        )

    breakdown = {
        "series": breakdown_series,
        "portfolio_cumulative_return": float(port_cum_series.iloc[-1]),
        "benchmark_cumulative_return": float(bench_cum_series.iloc[-1]),
        **_return_bases(portfolio_basis, bench_basis),
    }
    return value, breakdown


def _tracking_error(
    name: str,
    benchmark: str,
    days: int = 365,
    *,
    group: bool = False,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> tuple[float | None, dict[str, Any]]:
    calc = PricingDateCalculator(reporting_date=pricing_date)
    total, portfolio_basis = _portfolio_return_series(name, days, group=group, pricing_date=pricing_date)
    if total.empty:
        return None, {"active_returns": [], "daily_active_standard_deviation": None}
    port_ret = total.pct_change().dropna()

    effective_days = _effective_days(
        days,
        requested_pricing_date=pricing_date,
        reporting_date=calc.reporting_date,
    )
    bench_ret, bench_basis = _benchmark_daily_returns(benchmark, effective_days, calc.reporting_date)
    if bench_ret is None:
        return None, {"active_returns": [], "daily_active_standard_deviation": None}

    port_ret, bench_ret = port_ret.align(bench_ret, join="inner")
    if port_ret.empty:
        return None, {"active_returns": [], "daily_active_standard_deviation": None}
    aligned = pd.DataFrame({"portfolio": port_ret, "benchmark": bench_ret})
    aligned = aligned.replace([np.inf, -np.inf], np.nan).dropna()
    aligned["active"] = aligned["portfolio"] - aligned["benchmark"]
    if aligned["active"].count() < 2:
        return None, {"active_returns": [], "daily_active_standard_deviation": None}
    std = aligned["active"].std()
    if not math.isfinite(std):
        return None, {"active_returns": [], "daily_active_standard_deviation": None}
    annualised = float(std * math.sqrt(252))

    if not include_breakdown:
        return annualised, {}

    active_rows: list[dict[str, Any]] = []
    for idx, row in aligned.iterrows():
        active_rows.append(
            {
                "date": idx.isoformat() if hasattr(idx, "isoformat") else str(idx),
                "portfolio_return": float(row["portfolio"]),
                "benchmark_return": float(row["benchmark"]),
                "active_return": float(row["active"]),
            }
        )

    breakdown = {
        "active_returns": active_rows,
        "daily_active_standard_deviation": float(std),
        **_return_bases(portfolio_basis, bench_basis),
    }
    return annualised, breakdown


def _max_drawdown(
    name: str,
    days: int = 365,
    *,
    group: bool = False,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> tuple[float | None, dict[str, Any]]:
    total = _portfolio_value_series(name, days, group=group, pricing_date=pricing_date)
    unconverted = {UNCONVERTED_HOLDINGS_KEY: _unconverted_holdings(total)}
    if total.empty:
        return None, {"series": [], "peak": None, "trough": None, **unconverted}
    running_max = total.cummax()
    drawdown = total / running_max - 1
    min_drawdown = drawdown.min()
    value = float(min_drawdown) if math.isfinite(min_drawdown) else None

    if not include_breakdown:
        return value, {}

    series: list[dict[str, Any]] = []
    for idx, val in total.items():
        series.append(
            {
                "date": idx.isoformat() if hasattr(idx, "isoformat") else str(idx),
                "portfolio_value": float(val),
                "running_max": float(running_max.loc[idx]),
                "drawdown": float(drawdown.loc[idx]),
            }
        )

    peak_info: dict[str, Any] | None = None
    trough_info: dict[str, Any] | None = None
    if value is not None:
        trough_date = drawdown.idxmin()
        if trough_date is not None:
            trough_val = float(total.loc[trough_date])
            trough_info = {
                "date": (trough_date.isoformat() if hasattr(trough_date, "isoformat") else str(trough_date)),
                "value": trough_val,
                "drawdown": float(drawdown.loc[trough_date]),
            }
            peak_series = running_max.loc[:trough_date]
            if not peak_series.empty:
                peak_value = float(peak_series.max())
                peak_date_candidates = peak_series[peak_series == peak_value]
                if not peak_date_candidates.empty:
                    peak_date = peak_date_candidates.index[0]
                    peak_info = {
                        "date": (peak_date.isoformat() if hasattr(peak_date, "isoformat") else str(peak_date)),
                        "value": peak_value,
                    }

    breakdown = {"series": series, "peak": peak_info, "trough": trough_info, **unconverted}
    return value, breakdown


def compute_alpha_vs_benchmark(
    owner: str,
    benchmark: str,
    days: int = 365,
    *,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> float | None | tuple[float | None, dict[str, Any]]:
    value, breakdown = _alpha_vs_benchmark(
        owner,
        benchmark,
        days,
        include_breakdown=include_breakdown,
        pricing_date=pricing_date,
    )
    if include_breakdown:
        return value, breakdown
    return value


def compute_group_alpha_vs_benchmark(
    slug: str,
    benchmark: str,
    days: int = 365,
    *,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> float | None | tuple[float | None, dict[str, Any]]:
    value, breakdown = _alpha_vs_benchmark(
        slug, benchmark, days, group=True, include_breakdown=include_breakdown, pricing_date=pricing_date
    )
    if include_breakdown:
        return value, breakdown
    return value


def compute_tracking_error(
    owner: str,
    benchmark: str,
    days: int = 365,
    *,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> float | None | tuple[float | None, dict[str, Any]]:
    value, breakdown = _tracking_error(
        owner,
        benchmark,
        days,
        include_breakdown=include_breakdown,
        pricing_date=pricing_date,
    )
    if include_breakdown:
        return value, breakdown
    return value


def compute_group_tracking_error(
    slug: str,
    benchmark: str,
    days: int = 365,
    *,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> float | None | tuple[float | None, dict[str, Any]]:
    value, breakdown = _tracking_error(
        slug, benchmark, days, group=True, include_breakdown=include_breakdown, pricing_date=pricing_date
    )
    if include_breakdown:
        return value, breakdown
    return value


def compute_max_drawdown(
    owner: str,
    days: int = 365,
    *,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> float | None | tuple[float | None, dict[str, Any]]:
    value, breakdown = _max_drawdown(owner, days, include_breakdown=include_breakdown, pricing_date=pricing_date)
    if include_breakdown:
        return value, breakdown
    return value


def compute_group_max_drawdown(
    slug: str,
    days: int = 365,
    *,
    include_breakdown: bool = False,
    pricing_date: date | None = None,
) -> float | None | tuple[float | None, dict[str, Any]]:
    value, breakdown = _max_drawdown(
        slug, days, group=True, include_breakdown=include_breakdown, pricing_date=pricing_date
    )
    if include_breakdown:
        return value, breakdown
    return value


# ──────────────────────────────────────────────────────────────
# Return metrics
# ──────────────────────────────────────────────────────────────
def _parse_date(val: Any) -> date | None:
    if not val:
        return None
    try:
        return datetime.fromisoformat(str(val)).date()
    except Exception:
        return None


_CASH_FLOW_SIGNS = {
    "DEPOSIT": 1,
    "WITHDRAWAL": -1,
    "DIVIDEND": 1,
    "DIVIDENDS": 1,
    "INTEREST": 1,
}


def _group_transactions(slug: str) -> tuple[List[Dict[str, Any]], List[str]]:
    """Merge transactions across every member of group ``slug``.

    Returns ``(transactions, missing_members)``. A member whose account
    directory does not exist yet is skipped rather than treated as a hard
    error -- but unlike holdings (where a missing owner simply contributes
    nothing to the merged portfolio), skipping a member's cash flows here
    while their holdings still flow into the combined value series via
    ``group_portfolio.build_group_portfolio`` would inflate TWR/XIRR: the
    terminal value would include assets the caller can't explain by any
    recorded contribution. Callers MUST surface ``missing_members`` to the
    user (see the ``/performance-group`` routes) rather than silently
    returning a number that looks precise but isn't (#7228 review).
    """
    merged: List[Dict[str, Any]] = []
    missing: List[str] = []
    for member in group_portfolio.group_members(slug):
        try:
            merged.extend(load_transactions(member))
        except FileNotFoundError:
            missing.append(member)
            logger.warning(
                "Group %s: no transaction ledger for member %s -- their holdings "
                "still count toward the combined value series, so TWR/XIRR for "
                "this group is understated in contributions and will read high.",
                sanitise_log_value(slug),
                sanitise_log_value(member),
            )
    return merged, missing


def _with_missing(
    value: float | None, missing_members: List[str], include_missing_members: bool
) -> float | None | tuple[float | None, List[str]]:
    return (value, missing_members) if include_missing_members else value


def _owner_ledger_performance(owner: str, pricing_date: date | None) -> ledger_performance.LedgerPerformance | None:
    """Daily values and returns for ``owner`` rebuilt from their ledger (#8461).

    Unlike ``_portfolio_value_series`` this follows what was actually held
    each day, so deposits and income are not mistaken for gains or losses.
    ``build_owner_portfolio`` raises ``FileNotFoundError`` for an unknown
    owner (the routes map it to 404); its holdings only supply the name
    aliases that join ticker-less trades to the right instrument.

    Returns whatever ``build_ledger_performance`` does: ``None`` when no
    ledger has a dated transaction on or before the reporting date. Callers
    should go through ``_ledger_performance_for``, which also treats an
    empty rebuild as no rebuild (#8467).
    """
    end = PricingDateCalculator(reporting_date=pricing_date).reporting_date
    pf = _performance_portfolio(owner, group=False, reporting_date=end)
    ledgers = ledger_performance.load_owner_ledgers(owner)
    return ledger_performance.build_ledger_performance(ledgers, end, holdings=_portfolio_holdings(pf))


def _portfolio_holdings(pf: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [h for acct in pf.get("accounts", []) for h in acct.get("holdings", []) if isinstance(h, dict)]


def _ledger_performance_for(owner: str, pricing_date: date | None) -> ledger_performance.LedgerPerformance | None:
    """Single-owner ledger rebuild; ``None`` when there is nothing to replay.

    An empty ``values`` series is treated like no rebuild at all, so callers
    fall back to the current-holdings series instead of indexing into it
    (#8467).
    """
    perf = _owner_ledger_performance(owner, pricing_date)
    if perf is None or perf.values.empty:
        return None
    return perf


def _group_ledger_performance(
    slug: str, pricing_date: date | None
) -> tuple[ledger_performance.LedgerPerformance | None, List[str]]:
    """Group ``slug`` rebuilt from its members' pooled ledgers (#9169).

    Every member's account ledgers are replayed together, exactly as one
    owner's accounts are, so deposits are neutral, income counts as return
    and a transfer from one member to another (a ``TRANSFER_OUT`` in one
    ledger and the matching ``TRANSFER_IN`` in the other, on the same day)
    nets to zero in the pooled flows.

    Returns ``(perf, missing_members)``. A member with no ledger is left out
    of the rebuild entirely -- neither their holdings nor their flows count
    -- so the figure is the exact return of the members that do have one,
    rather than one that mixes unexplained holdings into the value (which
    read high, #7228). ``missing_members`` lists them so callers can flag the
    figure as partial. ``perf`` is ``None`` when no member has dated ledger
    history; callers then fall back to the current-holdings series.
    ``group_members`` raises ``ValueError`` for an unknown slug.
    """
    ledgers: list[ledger_performance.AccountLedger] = []
    missing: List[str] = []
    for member in group_portfolio.group_members(slug):
        member_ledgers = ledger_performance.load_owner_ledgers(member)
        if member_ledgers:
            ledgers.extend(member_ledgers)
            continue
        missing.append(member)
        logger.warning(
            "Group %s: no transaction ledger for member %s -- they are left out of the group's TWR/XIRR.",
            sanitise_log_value(slug),
            sanitise_log_value(member),
        )
    if not ledgers:
        return None, missing
    end = PricingDateCalculator(reporting_date=pricing_date).reporting_date
    pf = _performance_portfolio(slug, group=True, reporting_date=end)
    perf = ledger_performance.build_ledger_performance(ledgers, end, holdings=_portfolio_holdings(pf))
    if perf is None or perf.values.empty:
        return None, missing
    return perf, missing


def _rebuilt_performance(
    owner: str, *, group: bool, pricing_date: date | None
) -> tuple[ledger_performance.LedgerPerformance | None, List[str]]:
    """Ledger rebuild for an owner or a group, plus the group's missing members.

    TWR and XIRR both replay the same ledger, whatever their window, so the
    rebuild is shared across the parallel ``/performance`` requests (see
    :func:`portfolio_cache.memoised`, #10755).
    """
    end = PricingDateCalculator(reporting_date=pricing_date).reporting_date

    def build() -> tuple[ledger_performance.LedgerPerformance | None, List[str]]:
        if group:
            return _group_ledger_performance(owner, pricing_date)
        return _ledger_performance_for(owner, pricing_date), []

    return portfolio_cache.memoised(("rebuilt_performance", owner, group, end), build)


def _ledger_window_start(perf: ledger_performance.LedgerPerformance, days: int) -> date | None:
    """Exclusive start of a ``days`` calendar-day window ending at ``perf.end`` (``None``: since inception)."""
    return perf.end - timedelta(days=days) if days else None


def compute_fx_attribution(owner: str, days: int = 365, *, pricing_date: date | None = None) -> Dict[str, Any] | None:
    """Local / FX / income / other split of ``owner``'s ledger P&L over ``days`` (#9804).

    Decomposes the per-instrument P&L of the ledger rebuild over the window
    ``compute_time_weighted_return`` chains (see
    :func:`ledger_performance.fx_attribution`), plus ``coverage``: how much
    of the portfolio's value the rebuilt ledger accounts for, since holdings
    without a transaction history are not attributed (and nothing is
    extrapolated to them). Everything is read cache-only (#8028). ``None``
    when the owner has no ledger history to rebuild.
    """
    with cache_only():
        end = PricingDateCalculator(reporting_date=pricing_date).reporting_date
        pf = portfolio_mod.build_owner_portfolio(owner, pricing_date=end)
        holdings = _portfolio_holdings(pf)
        ledgers = ledger_performance.load_owner_ledgers(owner)
        perf = ledger_performance.build_ledger_performance(ledgers, end, holdings=holdings)
        if perf is None or perf.values.empty:
            return None
        result = ledger_performance.fx_attribution(perf, _ledger_window_start(perf, days), perf.end)
    portfolio_value = float(pf.get("total_value_estimate_gbp") or 0.0)
    ledger_value = float(perf.values.iloc[-1])
    result["coverage"] = {
        "ledger_value_gbp": ledger_value,
        "portfolio_value_gbp": portfolio_value,
        "share": ledger_value / portfolio_value if portfolio_value > 0 else None,
        "unreconciled_holdings": list(ledger_performance.unreconciled_instruments(ledgers, holdings)),
    }
    return result


def _after(series: pd.Series, after: date | None) -> pd.Series:
    """Rows of a day-indexed ``series`` dated strictly after ``after`` (all rows when ``None``)."""
    return series if after is None else series[series.index > pd.Timestamp(after)]


def compute_time_weighted_return(
    owner: str,
    days: int = 365,
    *,
    pricing_date: date | None = None,
    group: bool = False,
    include_missing_members: bool = False,
) -> float | None | tuple[float | None, List[str]]:
    """Compute time-weighted return for ``owner`` over ``days``.

    For a single owner the return is chained from the ledger rebuild in
    :mod:`backend.common.ledger_performance` over the ``days`` calendar days
    to the reporting date (daily returns dated in ``(end - days, end]``):
    deposits/withdrawals are neutral and dividends count as return (#8461).
    An owner without dated transactions falls back to the current-holdings
    value series, which is exact when nothing was traded.

    Set ``group=True`` to treat ``owner`` as a group slug and compute the
    combined time-weighted return from the members' pooled ledgers (see
    ``_group_ledger_performance``, #9169). Set ``include_missing_members=True``
    to get back ``(value, missing_members)`` -- the group members without a
    transaction ledger. They are left out of the rebuilt figure entirely, so
    a non-empty list means it covers only part of the group; callers must
    surface this rather than present the figure as the whole group's
    (#7228). When no member has ledger history the group falls back to the
    current-holdings series, where a missing member's holdings still count
    but their flows do not (so that figure reads high).
    """
    perf, missing_members = _rebuilt_performance(owner, group=group, pricing_date=pricing_date)
    if perf is not None:
        value = ledger_performance.chained_return(perf.returns, _ledger_window_start(perf, days), perf.end)
        return _with_missing(value, missing_members, include_missing_members)
    value, missing_members = _series_time_weighted_return(owner, days, group=group, pricing_date=pricing_date)
    return _with_missing(value, missing_members, include_missing_members)


def compute_total_return(owner: str, days: int = 365, *, pricing_date: date | None = None) -> Dict[str, Any] | None:
    """Total return for ``owner`` over ``days``: price moves plus income, net of deposits (#10763).

    Read cache-only from the ledger rebuild (#8028), so the owner table never
    triggers a price fetch. ``total_return_pct`` is the chained time-weighted
    return ``compute_time_weighted_return`` reports for the same window, and
    ``total_return_gbp`` is what that window earned in pounds (see
    :func:`ledger_total_return_gbp`). ``None`` when the owner has no ledger
    history to rebuild: the current-holdings fallback series carries no
    income, so it can't give a total return.
    """
    with cache_only():
        perf, _ = _rebuilt_performance(owner, group=False, pricing_date=pricing_date)
    if perf is None:
        return None
    after = _ledger_window_start(perf, days)
    return {
        "total_return_gbp": ledger_total_return_gbp(perf, after),
        "total_return_pct": ledger_performance.chained_return(perf.returns, after, perf.end),
    }


# ``period_gain_unavailable_reason``: why ``compute_period_gain`` gives no figure (#11953).
PERIOD_GAIN_NO_LEDGER = "no_ledger"
PERIOD_GAIN_MISSING_MEMBERS = "missing_members"
PERIOD_GAIN_PARTIAL_HISTORY = "partial_history"
# How far the rebuilt closing value may sit from the portfolio's value, as a
# share of the latter, before the ledgers are taken not to describe it.
_PERIOD_GAIN_VALUE_TOLERANCE = 0.05


def compute_period_gain(
    owner: str, days: int = 365, *, pricing_date: date | None = None, group: bool = False
) -> Dict[str, Any]:
    """Pounds gained over ``days``, only where the ledgers support it (#11953).

    ``period_gain_gbp`` is :func:`ledger_total_return_gbp` over the same rebuild
    and window as :func:`compute_time_weighted_return`, so money paid in or
    withdrawn is not counted as gain. It is ``None``, with
    ``period_gain_unavailable_reason``, when there is no ledger, a group member
    lacks one, or the rebuilt value does not match the portfolio's (accounts or
    holdings with no transaction history). ``period_gain_since`` is the first
    ledger day when the history is shorter than the window, otherwise ``None``.
    """
    perf, missing_members = _rebuilt_performance(owner, group=group, pricing_date=pricing_date)
    result: Dict[str, Any] = {
        "period_gain_gbp": None,
        "period_gain_unavailable_reason": None,
        "period_gain_since": None,
    }
    if perf is None:
        result["period_gain_unavailable_reason"] = PERIOD_GAIN_NO_LEDGER
    elif missing_members:
        result["period_gain_unavailable_reason"] = PERIOD_GAIN_MISSING_MEMBERS
    elif not _ledger_covers_portfolio(perf, owner, group=group):
        result["period_gain_unavailable_reason"] = PERIOD_GAIN_PARTIAL_HISTORY
    else:
        after = _ledger_window_start(perf, days)
        result["period_gain_gbp"] = ledger_total_return_gbp(perf, after)
        if after is not None and perf.inception > after:
            result["period_gain_since"] = perf.inception.isoformat()
    return result


def _ledger_covers_portfolio(perf: ledger_performance.LedgerPerformance, owner: str, *, group: bool) -> bool:
    """Whether the rebuild's closing value matches the portfolio's on the same day."""
    portfolio = _performance_portfolio(owner, group=group, reporting_date=perf.end)
    value = float(portfolio.get("total_value_estimate_gbp") or 0.0)
    if value <= 0:
        return False
    return abs(float(perf.values.iloc[-1]) - value) <= value * _PERIOD_GAIN_VALUE_TOLERANCE


def compute_account_total_returns(
    owner: str, days: int = 365, *, pricing_date: date | None = None
) -> List[Dict[str, Any]]:
    """:func:`compute_total_return` for each of ``owner``'s accounts that has a ledger (#11663).

    Each account is rebuilt from its own ledger, so money moved between two of
    the owner's accounts is a flow for both. ``total_return_pct`` is ``None``
    for an account that never had capital in the window: a ledger without
    cash tracking or securities has income but nothing to measure it against.
    """
    with cache_only():
        rebuilt = _account_ledger_performances(owner, pricing_date)
    results: List[Dict[str, Any]] = []
    for account_type, perf in rebuilt:
        after = _ledger_window_start(perf, days)
        pct = ledger_performance.chained_return(perf.returns, after, perf.end)
        results.append(
            {
                "account_type": account_type,
                "total_return_gbp": ledger_total_return_gbp(perf, after),
                "total_return_pct": pct if ledger_performance.has_capital(perf, after) else None,
            }
        )
    return results


def _account_ledger_performances(
    owner: str, pricing_date: date | None
) -> List[tuple[str, ledger_performance.LedgerPerformance]]:
    """``(account_type, rebuild)`` for each of ``owner``'s accounts with dated ledger history."""
    end = PricingDateCalculator(reporting_date=pricing_date).reporting_date

    def build() -> List[tuple[str, ledger_performance.LedgerPerformance]]:
        holdings = _portfolio_holdings(_performance_portfolio(owner, group=False, reporting_date=end))
        rebuilt = []
        for ledger in ledger_performance.load_owner_ledgers(owner):
            perf = ledger_performance.build_ledger_performance([ledger], end, holdings=holdings)
            if perf is not None and not perf.values.empty:
                rebuilt.append((ledger_performance.ledger_account_type(owner, ledger), perf))
        return rebuilt

    return portfolio_cache.memoised(("account_performances", owner, end), build)


# ``cumulative_return_basis`` values on /performance/{owner} and
# /performance-group/{slug} (#10128).
CUMULATIVE_RETURN_BASIS_LEDGER = "ledger_total_return"
CUMULATIVE_RETURN_BASIS_UNAVAILABLE = "unavailable"
# ``drawdown_basis``: drawdown stays on the current-holdings value series, the
# one /performance/{owner}/max-drawdown also uses (#7786).
DRAWDOWN_BASIS_CURRENT_HOLDINGS = "current_holdings"
# Why ``cumulative_return`` is unavailable.
CUMULATIVE_RETURN_NO_LEDGER = "no_ledger"
CUMULATIVE_RETURN_EXCLUDE_CASH = "exclude_cash"


def ledger_cumulative_returns(perf: ledger_performance.LedgerPerformance, dates: Sequence[str]) -> List[float]:
    """Ledger total return from ``dates[0]`` to each of ``dates`` (#10128).

    For each date ``d`` this is ``chained_return(perf.returns, dates[0], d)``:
    the daily returns dated in ``(dates[0], d]`` chained, so the first date
    is 0. A date between business days takes the last business day before
    it; one before the ledger's inception has seen no return yet.
    """
    if not dates:
        return []
    wealth = (1.0 + perf.returns).cumprod()
    stamps = pd.DatetimeIndex(pd.to_datetime(list(dates)))
    on_or_before = wealth.reindex(wealth.index.union(stamps)).ffill().reindex(stamps).fillna(1.0)
    base = float(on_or_before.iloc[0])
    return [float(w) / base - 1.0 for w in on_or_before]


def with_ledger_cumulative_return(
    result: Dict[str, Any],
    owner: str,
    *,
    group: bool,
    pricing_date: date | None,
    include_cash: bool,
) -> Dict[str, Any]:
    """Put ``result``'s cumulative return on the ledger total-return basis (#10128).

    ``history[].cumulative_return`` becomes the ledger return from the first
    history day: price moves plus dividends and interest, net of deposits and
    withdrawals. That is the basis of ``/twr`` and ``/total-return``
    (:func:`compute_time_weighted_return`, :func:`compute_total_return`) and
    of the summary and periodic reports (``reports._ledger_return_and_drawdown``),
    so the dashboard and the reports agree. The current-holdings figure, which
    prices today's units backwards and so leaves income out, is kept as
    ``history[].price_return``.

    ``value``, ``drawdown`` and ``max_drawdown`` stay on the current-holdings
    series (``drawdown_basis``), so the value chart still ends at the
    portfolio total and ``max_drawdown`` still matches ``/max-drawdown`` (#7786).

    With no ledger, or with ``exclude_cash`` (income lands in cash, so a
    ledger return without cash would drop it again), ``cumulative_return`` is
    ``None`` with ``cumulative_return_basis: "unavailable"`` and a reason,
    never the price-only figure. A group whose members lack a ledger is
    flagged ``cumulative_return_partial`` with ``missing_members``.
    """
    # New rows: ``result`` may be shared (memoised), so it is never mutated.
    history = [
        {**row, "price_return": row.get("cumulative_return"), "cumulative_return": None}
        for row in result.get("history") or []
    ]
    meta: Dict[str, Any] = {
        "history": history,
        "cumulative_return_basis": CUMULATIVE_RETURN_BASIS_UNAVAILABLE,
        "cumulative_return_unavailable_reason": None,
        "cumulative_return_partial": False,
        "missing_members": [],
        "drawdown_basis": DRAWDOWN_BASIS_CURRENT_HOLDINGS,
    }
    if not include_cash:
        meta["cumulative_return_unavailable_reason"] = CUMULATIVE_RETURN_EXCLUDE_CASH
        return {**result, **meta}
    perf, missing_members = _rebuilt_performance(owner, group=group, pricing_date=pricing_date)
    if perf is None:
        meta["cumulative_return_unavailable_reason"] = CUMULATIVE_RETURN_NO_LEDGER
        return {**result, **meta}
    returns = ledger_cumulative_returns(perf, [row["date"] for row in history])
    for row, value in zip(history, returns):
        row["cumulative_return"] = value
    meta.update(
        {
            "cumulative_return_basis": CUMULATIVE_RETURN_BASIS_LEDGER,
            "cumulative_return_partial": bool(missing_members),
            "missing_members": list(missing_members),
        }
    )
    return {**result, **meta}


def ledger_total_return_gbp(perf: ledger_performance.LedgerPerformance, after: date | None) -> float:
    """GBP earned over the window ``(after, perf.end]`` of a ledger rebuild (#10763).

    The closing value less the opening value and the external money paid in
    (net of withdrawals), plus income paid out of accounts whose cash is not
    tracked. Dividends and interest kept in a tracked cash balance are already
    inside the closing value, so nothing is counted twice. The opening value
    is the close of the last business day on or before ``after``, the same
    one ``chained_return`` divides by (see ``_ledger_xirr_flows``); a window
    that starts before inception opens at zero.
    """
    opening = 0.0
    if after is not None:
        held = perf.values[perf.values.index <= pd.Timestamp(after)]
        if not held.empty:
            opening = float(held.iloc[-1])
    deposits = float(_after(perf.flows, after).sum())
    income = float(_after(perf.income, after).sum())
    return round(float(perf.values.iloc[-1]) - opening - deposits + income, 2)


def _series_time_weighted_return(
    owner: str, days: int, *, group: bool, pricing_date: date | None
) -> tuple[float | None, List[str]]:
    """TWR over the current-holdings value series, adjusted by ledger cash flows.

    The fallback for owners, and groups (#7228, #9169), without dated ledger
    transactions. The series never received the flows it is adjusted by, so
    it is only exact when nothing was traded, deposited or paid out in the
    window (#8461).
    """
    missing_members: List[str] = []
    total = _portfolio_value_series(owner, days, group=group, pricing_date=pricing_date)
    if total.empty or len(total) < 2:
        return None, missing_members

    start = total.index.min()
    end = total.index.max()

    if group:
        txs, missing_members = _group_transactions(owner)
    else:
        txs = load_transactions(owner)
    flows: defaultdict[date, float] = defaultdict(float)
    for t in txs:
        d = _parse_date(t.get("date"))
        if not d or d < start or d > end:
            continue
        typ = (t.get("type") or t.get("kind") or "").upper()
        if typ in _CASH_FLOW_SIGNS and not is_attribution_only(t):
            try:
                amt = float(t.get("amount_minor") or 0.0) / 100.0
            except (TypeError, ValueError):
                continue
            flows[d] += amt * _CASH_FLOW_SIGNS[typ]

    twr = 1.0
    prev_val = float(total.iloc[0])
    for d, val in total.iloc[1:].items():
        cf = flows.get(d, 0.0)
        if prev_val:
            r = (val - cf) / prev_val - 1.0
            twr *= 1.0 + r
        prev_val = val

    return float(twr - 1.0), missing_members


# ``xirr_unavailable_reason``: why ``compute_xirr_result`` found no XIRR (#7214).
# Too few dated flows to solve for (no opening value or deposit before the
# closing value), or flows the solver found no rate for.
XIRR_INSUFFICIENT_CASH_FLOWS = "insufficient_cash_flows"
XIRR_NO_SOLUTION = "no_solution"


def compute_xirr_result(
    owner: str,
    days: int = 365,
    *,
    pricing_date: date | None = None,
    group: bool = False,
) -> Dict[str, Any]:
    """XIRR for ``owner`` over ``days``, with why it is missing when it is (#7214).

    Returns ``{"xirr", "xirr_unavailable_reason", "missing_members"}``.
    ``xirr`` is the figure :func:`compute_xirr` returns. When it is ``None``,
    ``xirr_unavailable_reason`` is :data:`XIRR_INSUFFICIENT_CASH_FLOWS` (fewer
    than two dated flows in the window, e.g. no history before the reporting
    date) or :data:`XIRR_NO_SOLUTION` (the solver found no rate, e.g. flows all
    of one sign); otherwise it is ``None``. ``missing_members`` is as for
    :func:`compute_time_weighted_return` (#7228).
    """
    perf, missing_members = _rebuilt_performance(owner, group=group, pricing_date=pricing_date)
    if perf is not None:
        flows = _ledger_xirr_flows(perf, days)
    else:
        flows, missing_members = _series_xirr_flows(owner, days, group=group, pricing_date=pricing_date)
    value = _solve_xirr(flows)
    reason: str | None = None
    if value is None:
        reason = XIRR_INSUFFICIENT_CASH_FLOWS if len(flows) < 2 else XIRR_NO_SOLUTION
    return {"xirr": value, "xirr_unavailable_reason": reason, "missing_members": list(missing_members)}


def compute_xirr(
    owner: str,
    days: int = 365,
    *,
    pricing_date: date | None = None,
    group: bool = False,
    include_missing_members: bool = False,
) -> float | None | tuple[float | None, List[str]]:
    """Compute XIRR for ``owner`` over ``days`` using cash flows.

    For a single owner the flows come from the ledger rebuild (see
    ``_ledger_xirr_flows``, #8461), with the same fallback as
    ``compute_time_weighted_return``. Set ``group=True`` to treat ``owner``
    as a group slug and compute the combined XIRR from the members' pooled
    ledgers (#9169). Set ``include_missing_members=True`` to get back
    ``(value, missing_members)`` -- see ``compute_time_weighted_return`` for
    what a non-empty list means (#7228). :func:`compute_xirr_result` also
    says why the figure is missing.
    """
    result = compute_xirr_result(owner, days, pricing_date=pricing_date, group=group)
    return _with_missing(result["xirr"], result["missing_members"], include_missing_members)


def _ledger_xirr_flows(perf: ledger_performance.LedgerPerformance, days: int) -> list[tuple[date, float]]:
    """Investor-side cash flows over the window for XIRR (#8461).

    The value held at the window start is an opening outflow, external money
    in/out is an outflow/inflow on its day, income paid out of accounts whose
    cash is not tracked is an inflow, and the value at ``perf.end`` closes.
    Dividends kept in a tracked cash balance stay inside the closing value.

    Window convention, shared with ``compute_time_weighted_return`` (#8466,
    #8468): with ``after = end - days``, ``chained_return`` chains the daily
    returns dated strictly after ``after``. The first of those divides by
    the close of the last business day on or before ``after``, so that close
    is the opening value here, and the flows/income included are likewise
    those dated strictly after ``after`` (weekend ledger dates are rolled
    forward to Monday by the rebuild).

    The opening outflow is dated on the business day whose close it is, not
    on ``after`` itself. The two differ when ``after`` is a weekend: the
    chained returns then cover Friday's close to ``end``, and dating the
    Friday value on Saturday/Sunday would shorten the XIRR holding period by
    one or two days relative to that, overstating a positive XIRR (and
    understating a negative one). ``end`` is always a business day (the
    reporting date), so on a window with no flows XIRR is the chained TWR
    annualised over the calendar days from that opening close to ``end``.

    The closing inflow is likewise dated on its close,
    ``perf.values.index[-1]``. The rebuild's index is
    ``bdate_range(first_ledger_day, end)``, so that is ``perf.end`` whenever
    ``end`` is a business day (always, via ``_owner_ledger_performance``)
    and the preceding Friday if a caller passes a weekend ``end``.

    ``perf`` must have a non-empty ``values`` series, which
    ``_ledger_performance_for`` guarantees (#8467).
    """
    after = _ledger_window_start(perf, days)
    flows: list[tuple[date, float]] = []
    if after is not None:
        held = perf.values[perf.values.index <= pd.Timestamp(after)]
        # Empty when the window starts before inception: the opening deposits
        # are then flows inside the window, and there is no opening value.
        # A zero close (everything sold and withdrawn before the window) is
        # skipped too: a zero flow adds nothing to the NPV, so XIRR is the
        # same either way, and the first real flow in the window (the next
        # deposit) is then the investor's opening outlay.
        if not held.empty and held.iloc[-1]:
            flows.append((held.index[-1].date(), -float(held.iloc[-1])))
    for day, amount in _after(perf.flows, after).items():
        if amount:
            flows.append((day.date(), -float(amount)))
    for day, amount in _after(perf.income, after).items():
        if amount:
            flows.append((day.date(), float(amount)))
    flows.append((perf.values.index[-1].date(), float(perf.values.iloc[-1])))
    return flows


def _series_xirr_flows(
    owner: str, days: int, *, group: bool, pricing_date: date | None
) -> tuple[list[tuple[date, float]], List[str]]:
    """XIRR flows from the current-holdings value series plus ledger cash flows.

    The owner and group fallback; see ``_series_time_weighted_return``
    for why this is only exact when nothing moved in the window (#8461).
    """
    missing_members: List[str] = []
    total = _portfolio_value_series(owner, days, group=group, pricing_date=pricing_date)
    if total.empty:
        return [], missing_members

    start = total.index.min()
    end = total.index.max()

    if group:
        txs, missing_members = _group_transactions(owner)
    else:
        txs = load_transactions(owner)
    flows: list[tuple[date, float]] = []
    for t in txs:
        d = _parse_date(t.get("date"))
        if not d or d < start or d > end:
            continue
        typ = (t.get("type") or t.get("kind") or "").upper()
        if typ in _CASH_FLOW_SIGNS and not is_attribution_only(t):
            try:
                amt = float(t.get("amount_minor") or 0.0) / 100.0
            except (TypeError, ValueError):
                continue
            sign = 1 if _CASH_FLOW_SIGNS[typ] < 0 else -1
            flows.append((d, amt * sign))

    flows.append((end, float(total.iloc[-1])))
    return flows, missing_members


def _solve_xirr(flows: list[tuple[date, float]]) -> float | None:
    """Newton-solve the annual rate at which ``flows`` have zero NPV (``None`` if it fails)."""
    if len(flows) < 2:
        return None

    flows = sorted(flows, key=lambda x: x[0])
    start = flows[0][0]

    def xnpv(rate: float) -> float:
        return sum(amt / (1.0 + rate) ** ((d - start).days / 365.0) for d, amt in flows)

    rate = 0.1
    converged = False
    for _ in range(100):
        try:
            f = float(xnpv(rate))
        except (OverflowError, ValueError, TypeError):
            return None
        if abs(f) < 1e-6:
            converged = True
            break
        try:
            df = float(
                sum(
                    -((d - start).days / 365.0) * amt / (1.0 + rate) ** ((d - start).days / 365.0 + 1)
                    for d, amt in flows
                )
            )
        except (OverflowError, ValueError, TypeError):
            return None
        if df == 0 or not math.isfinite(df):
            return None
        rate_new = rate - f / df
        if not math.isfinite(rate_new) or rate_new <= -1:
            return None
        if abs(rate_new - rate) < 1e-7:
            rate = rate_new
            converged = True
            break
        rate = rate_new

    if not converged or not math.isfinite(rate):
        return None
    return float(rate)


def compute_cagr(owner: str, days: int = 365) -> float | None:
    """Compute the portfolio CAGR for ``owner`` over ``days``."""

    total = _portfolio_value_series(owner, days)
    if total.empty or len(total) < 2:
        return None

    start_val = float(total.iloc[0])
    end_val = float(total.iloc[-1])
    years = (total.index[-1] - total.index[0]).days / 365.0
    if start_val <= 0 or years <= 0:
        return None
    return float((end_val / start_val) ** (1 / years) - 1)


def _cash_value_series(owner: str, days: int = 365) -> pd.Series:
    """Helper to compute daily cash values for an owner."""

    pf = portfolio_mod.build_owner_portfolio(owner)
    from backend.common import instrument_api

    holdings: list[tuple[str, str, float]] = []
    for acct in pf.get("accounts", []):
        for h in acct.get("holdings", []):
            tkr = (h.get("ticker") or "").upper()
            if not is_cash_ticker(tkr):
                continue
            units = _safe_num(h.get("units"))
            if not units:
                continue
            resolved = instrument_api._resolve_full_ticker(tkr, _PRICE_SNAPSHOT)
            if resolved:
                sym, inferred = resolved
            else:
                sym, inferred = (tkr.split(".", 1) + [None])[:2]
            exch = (h.get("exchange") or inferred or "GBP").upper()
            sym, exch = cash_price_key(tkr, sym, exch)
            holdings.append((sym, exch, units))

    total = pd.Series(dtype=float)
    for ticker, exchange, units in holdings:
        df = load_meta_timeseries(ticker, exchange, days)
        if df.empty or "Date" not in df.columns or "Close" not in df.columns:
            continue
        df = df[["Date", "Close"]].copy()
        df["Date"] = pd.to_datetime(df["Date"]).dt.date
        values = df.set_index("Date")["Close"] * units
        total = total.add(values, fill_value=0)

    return total.sort_index()


def compute_cash_apy(owner: str, days: int = 365) -> float | None:
    """Compute the APY of cash holdings for ``owner`` over ``days``."""

    total = _cash_value_series(owner, days)
    if total.empty or len(total) < 2:
        return None

    start_val = float(total.iloc[0])
    end_val = float(total.iloc[-1])
    years = (total.index[-1] - total.index[0]).days / 365.0
    if start_val <= 0 or years <= 0:
        return None
    return float((end_val / start_val) ** (1 / years) - 1)


# ──────────────────────────────────────────────────────────────
# Snapshot refresher (used by /prices/refresh)
# ──────────────────────────────────────────────────────────────
def _snapshot_close_column(df: pd.DataFrame, ticker: str) -> tuple[str, str] | None:
    """Return ``(close column, its currency)`` for a snapshot row, or ``None``.

    ``close_gbp`` is already GBP. The native ``close``/``adj close`` fallback is
    in the instrument's own currency, so it is tagged with that: labelling a
    USD close "GBP" made readers apply it with no FX conversion (#7788 item 10).
    A native close whose currency is unknown is skipped rather than guessed.
    """
    name_map = {c.lower(): c for c in df.columns}
    if "close_gbp" in name_map:
        return name_map["close_gbp"], "GBP"
    native_col = name_map.get("close") or name_map.get("adj close") or name_map.get("adj_close")
    if not native_col:
        return None
    currency = (get_instrument_meta(ticker) or {}).get("currency")
    if not isinstance(currency, str) or not currency.strip():
        logger.warning(
            "Skipping %s: timeseries has no close_gbp and the instrument currency is unknown",
            sanitise_log_value(ticker),
        )
        return None
    return native_col, _normalize_currency_code(currency)


def _snapshot_entry_age_key(entry: Any) -> tuple[str, str]:
    """``(last_price_date, last_price_time)`` of a snapshot entry, ``""`` when absent.

    Both fields are ISO strings (``YYYY-MM-DD`` and ``YYYY-MM-DDTHH:MM:SSZ``),
    so they order correctly as strings.
    """
    if not isinstance(entry, dict):
        return "", ""
    return str(entry.get("last_price_date") or ""), str(entry.get("last_price_time") or "")


def _merge_snapshot_keep_newer(existing: Dict[str, Any], rebuilt: Dict[str, Dict]) -> Dict[str, Any]:
    """Merge cache-rebuilt entries into ``existing``, never replacing a newer entry (#10960).

    A rebuilt entry fills a ticker that has no priced entry yet (#5192) and
    replaces one with an older ``last_price_date``. On the same date the
    existing entry is kept when it carries a ``last_price_time``: that is a
    price-refresh quote for the session, at least as fresh as the cache's
    daily close, and its staleness flags (#8595, #10929) stay intact.
    """
    merged = dict(existing)
    for ticker, entry in rebuilt.items():
        current_date, current_time = _snapshot_entry_age_key(merged.get(ticker))
        rebuilt_date, rebuilt_time = _snapshot_entry_age_key(entry)
        if current_date > rebuilt_date or (current_date == rebuilt_date and current_time > rebuilt_time):
            continue
        merged[ticker] = entry
    return merged


def refresh_snapshot_in_memory_from_timeseries(days: int = 365) -> None:
    """
    Pull a closing-price snapshot from the meta timeseries cache
    and write it to *data/prices/latest_prices.json* in the canonical
    shape used by the rest of the backend.
    """
    tickers = list_all_unique_tickers()
    snapshot: Dict[str, Dict[str, str | float]] = {}
    from backend.common import instrument_api

    for t in tickers:
        try:
            today = datetime.today().date()
            cutoff = today - timedelta(days=days)
            resolved = instrument_api._resolve_full_ticker(t, _PRICE_SNAPSHOT)
            if resolved:
                ticker_only, exchange = resolved
            else:
                ticker_only = t.split(".", 1)[0]
                exchange = "L"
                logger.debug("Could not resolve exchange for %s; defaulting to L", sanitise_log_value(t))

            df = load_meta_timeseries_range(
                ticker=ticker_only,
                exchange=exchange,
                start_date=cutoff,
                end_date=today,
            )

            if df is not None and not df.empty:
                scale = get_scaling_override(ticker_only, exchange, None)
                df = apply_scaling(df, scale)
                # Metadata lives under the resolved exchange (``N/BAR.json``);
                # a bare holding ticker ``t`` would miss it and drop the price.
                close = _snapshot_close_column(df, f"{ticker_only}.{exchange}")
                if close:
                    close_col, close_currency = close
                    if close_currency == "GBX":
                        # get_scaling_override returns the factor that turns a
                        # cached sterling close into pounds, and apply_scaling
                        # has applied it, so the stored value is GBP (#10960).
                        # That holds for a factor of 1 too: for a GBX instrument
                        # the metadata fallback is always 0.01, so 1 only comes
                        # from an explicit scaling_overrides.json entry saying
                        # the source already quotes pounds. Overrides are
                        # validated to 0.01, 1 or 100 (is_valid_override_factor).
                        close_currency = "GBP"
                    # Prefer the most recent row with a finite close over the
                    # literal last row: the current day's row can be an
                    # incomplete placeholder (NaN OHLC) before intraday data
                    # arrives, and using it verbatim would drop a ticker with
                    # a perfectly good prior close (issue #5192).
                    valid_rows = df[pd.notna(df[close_col])]
                    if valid_rows.empty:
                        logger.warning("Skipping %s: no non-NaN close price found", sanitise_log_value(t))
                    else:
                        latest_row = valid_rows.iloc[-1]
                        price = float(latest_row[close_col])
                        if price > 0:
                            snapshot[t] = {
                                "last_price": price,
                                "price_currency": close_currency,
                                "last_price_date": pd.to_datetime(latest_row["Date"]).strftime("%Y-%m-%d"),
                            }
        except (OSError, ValueError, KeyError, IndexError, TypeError) as e:
            logger.warning("Could not get timeseries for %s: %s", sanitise_log_value(t), sanitise_log_value(e))

    _apply_rebuilt_snapshot(snapshot)
    logger.info("Refreshed %d price entries", len(snapshot))


def _read_prices_file() -> Dict[str, Any]:
    """The persisted price snapshot, or ``{}`` when it is unset, missing or unreadable."""
    if not _PRICES_PATH or not _PRICES_PATH.exists():
        return {}
    try:
        loaded = json.loads(_PRICES_PATH.read_text())
    except (json.JSONDecodeError, OSError) as exc:
        logger.warning("Could not read %s: %s", sanitise_log_value(_PRICES_PATH), sanitise_log_value(exc))
        return {}
    return loaded if isinstance(loaded, dict) else {}


def _apply_rebuilt_snapshot(rebuilt: Dict[str, Dict]) -> None:
    """Merge cache-rebuilt entries into the in-memory and persisted snapshot (#10960).

    One base is used for both: the persisted file and the in-memory snapshot
    combined newest-first, so a price refresh entry is never lost or
    downgraded whichever copy holds it when this runs. The in-memory snapshot
    is replaced (``refresh_snapshot_in_memory``), so passing only ``rebuilt``
    would also drop every ticker the rebuild does not cover.
    """
    on_disk = _read_prices_file()
    base = _merge_snapshot_keep_newer(on_disk, dict(_PRICE_SNAPSHOT))
    merged = _merge_snapshot_keep_newer(base, rebuilt)
    refresh_snapshot_in_memory(merged, datetime.now(UTC))
    # Empty in-memory placeholders let _resolve_full_ticker map a bare ticker to
    # its exchange; they carry no price, so don't add them to the file.
    to_write = {ticker: entry for ticker, entry in merged.items() if entry or ticker in on_disk}

    if not _PRICES_PATH:
        logger.info("Price snapshot path not configured; skipping write (expected when config.prices_json is unset)")
        return
    if not rebuilt:
        logger.info("Skipping price snapshot write — no timeseries data found")
        return
    if to_write == on_disk:
        # Every rebuilt entry lost to a fresher one: nothing to persist.
        logger.info("Price snapshot unchanged; skipping write")
        return
    try:
        _PRICES_PATH.parent.mkdir(parents=True, exist_ok=True)
        _PRICES_PATH.write_text(json.dumps(to_write, indent=2))
        logger.info("Wrote %d prices to %s", len(to_write), sanitise_log_value(_PRICES_PATH))
    except OSError as e:
        logger.warning("Failed to write latest_prices.json: %s", sanitise_log_value(e))


def refresh_snapshot_async(days: int = 365) -> asyncio.Task:
    """Run :func:`refresh_snapshot_in_memory_from_timeseries` in the background."""

    async def _runner() -> None:
        try:
            await asyncio.to_thread(refresh_snapshot_in_memory_from_timeseries, days=days)
        except asyncio.CancelledError:  # pragma: no cover - defensive
            logger.info("refresh_snapshot_async cancelled")
            raise

    return asyncio.create_task(_runner())


# ──────────────────────────────────────────────────────────────
# Alert helpers
# ──────────────────────────────────────────────────────────────
def check_price_alerts(threshold_pct: float = 0.1) -> List[Dict]:
    """Check holdings against cost basis and emit alerts."""
    from backend.common.alerts import publish_alert

    alerts: List[Dict] = []
    for pf in list_portfolios():
        for row in aggregate_by_ticker(pf):
            cost = _safe_num(row.get("cost_gbp"))
            mv = _safe_num(row.get("market_value_gbp"))
            if cost <= 0 or mv <= 0:
                continue
            change_pct = (mv - cost) / cost
            if abs(change_pct) >= threshold_pct:
                ticker = row["ticker"]
                alert = {
                    "ticker": ticker,
                    "change_pct": round(change_pct, 4),
                    "message": f"{ticker} change {change_pct*100:.1f}% vs cost basis",
                }
                owner = pf.get("owner")
                if isinstance(owner, str) and owner:
                    # Owner-specific: GET /alerts/ only shows it to callers who may see this owner (#11359).
                    alert["owner"] = owner
                publish_alert(alert)
                alerts.append(alert)
    return alerts
