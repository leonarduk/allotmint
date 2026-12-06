"""Fall-from-peak alerts (#11471).

For each owner who has set ``peak_drop_alert_pct`` (see
:mod:`backend.common.user_config`), every price refresh compares each held
instrument's latest close with its highest close since the owner first bought
it (looking back at most :data:`MAX_LOOKBACK_DAYS`). A fall of at least the
owner's percentage publishes an alert through :func:`backend.common.alerts.publish_alert`.

The message names the ticker, the threshold and the peak's price and date,
never the current drop, so the alert store's duplicate check (ticker,
message, owner) sends it once per peak; a new high followed by a new fall
alerts again. Closes are in the instrument's own quote currency (pence for a
GBX line, dollars for a US share), so the drop is a ratio and the peak price
is shown in that currency; it never trades or suggests trades.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional

import pandas as pd

from backend.common.sector_labels import is_cash_instrument
from backend.common.ticker_utils import split_ticker
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

#: How far back a peak may be, so a holding owned for decades is judged on recent highs.
MAX_LOOKBACK_DAYS = 3 * 365

CloseLoader = Callable[[str, str, date, date], pd.DataFrame]
CurrencyLookup = Callable[[str], Optional[str]]

_CURRENCY_SYMBOLS = {"GBP": "£", "USD": "$", "EUR": "€"}


def format_price(price: float, currency: Optional[str]) -> str:
    """``price`` in its quote currency: ``5,368p`` (GBX), ``£126.08``, ``$234.79``, ``7.05 CAD``."""
    code = (currency or "").strip().upper()
    if code in ("GBX", "GBP_PENCE", "GBPENCE"):
        return f"{price:,.0f}p" if price >= 100 else f"{price:,.2f}p"
    if code in _CURRENCY_SYMBOLS:
        return f"{_CURRENCY_SYMBOLS[code]}{price:,.2f}"
    return f"{price:,.2f} {code}".rstrip()


def _instrument_currency(ticker: str) -> Optional[str]:
    from backend.common.instruments import get_instrument_meta

    # Deliberately the full ticker (``SGLN.L``), unlike the split symbol/exchange
    # passed to ``load_closes``: ``get_instrument_meta`` locates ``L/SGLN.json``
    # from the full form, and a bare ``SGLN`` would look in ``Unknown/``.
    meta = get_instrument_meta(ticker) or {}
    value = meta.get("currency")
    return value if isinstance(value, str) else None


@dataclass(frozen=True)
class PeakDrop:
    """A holding's highest close in the window and how far its latest close is below it."""

    peak: float
    peak_date: date
    latest: float
    drop_pct: float


def peak_drop(frame: pd.DataFrame) -> Optional[PeakDrop]:
    """Peak and latest close of ``frame`` (``Date``/``Close`` columns), or ``None`` without usable closes."""
    if frame is None or frame.empty or "Close" not in frame or "Date" not in frame:
        return None
    closes = pd.to_numeric(frame["Close"], errors="coerce")
    rows = frame.assign(_close=closes).dropna(subset=["_close"])
    rows = rows[rows["_close"] > 0]
    if rows.empty:
        return None
    # By position, so a series with duplicate index labels can't select several rows.
    rows = rows.sort_values("Date").reset_index(drop=True)
    peak_row = rows.iloc[int(rows["_close"].to_numpy().argmax())]
    peak = float(peak_row["_close"])
    latest = float(rows["_close"].iloc[-1])
    if not (math.isfinite(peak) and math.isfinite(latest)):
        return None
    return PeakDrop(peak, pd.Timestamp(peak_row["Date"]).date(), latest, (peak - latest) / peak * 100.0)


def _first_acquired(portfolio: Mapping[str, Any]) -> Dict[str, Optional[date]]:
    """Held non-cash tickers mapped to their earliest ``acquired_date`` across accounts.

    ``None`` when any lot's date is unknown: that lot may be the oldest, so the
    full look-back is used rather than a later known date that could miss its peak.
    """
    first: Dict[str, Optional[date]] = {}
    for account in portfolio.get("accounts") or []:
        for holding in account.get("holdings") or []:
            ticker = str(holding.get("ticker") or "").strip().upper()
            units = holding.get("units")
            if not ticker or is_cash_instrument(ticker, holding.get("instrument_type")):
                continue
            if not isinstance(units, (int, float)) or units <= 0:
                continue
            acquired = _parse_date(holding.get("acquired_date"))
            if ticker not in first:
                first[ticker] = acquired
                continue
            current = first[ticker]
            if acquired is None or current is None:
                first[ticker] = None  # an undated lot keeps the start unknown
            elif acquired < current:
                first[ticker] = acquired
    return first


def _parse_date(value: object) -> Optional[date]:
    try:
        return date.fromisoformat(str(value)[:10]) if value else None
    except ValueError:
        return None


def _window_start(acquired: Optional[date], today: date) -> date:
    earliest = today - timedelta(days=MAX_LOOKBACK_DAYS)
    return max(acquired, earliest) if acquired else earliest


def _alert(owner: str, ticker: str, threshold: float, found: PeakDrop, currency: Optional[str]) -> Dict[str, Any]:
    peak_price = format_price(found.peak, currency)
    return {
        "ticker": ticker,
        "owner": owner,
        "kind": "peak_drop",
        # Stable per peak (its price and date never change; no current drop), so publish_alert de-duplicates it.
        "message": (
            f"{ticker} has fallen {threshold:g}% or more from its peak of {peak_price} on "
            f"{found.peak_date.isoformat()} (its highest close since you bought it)"
        ),
        "change_pct": round(-found.drop_pct / 100.0, 4),
        "peak_date": found.peak_date.isoformat(),
        "peak_price": round(found.peak, 4),
        "currency": currency,
    }


def owner_peak_drop_alerts(
    portfolio: Mapping[str, Any],
    threshold: float,
    today: date,
    load_closes: CloseLoader,
    currency_of: CurrencyLookup = _instrument_currency,
) -> List[Dict[str, Any]]:
    """Alerts for one owner's holdings at least ``threshold`` percent below their peak since purchase."""
    owner = str(portfolio.get("owner") or "")
    alerts: List[Dict[str, Any]] = []
    for ticker, acquired in sorted(_first_acquired(portfolio).items()):
        symbol, exchange = split_ticker(ticker)
        try:
            frame = load_closes(symbol, exchange or "", _window_start(acquired, today), today)
        except Exception as exc:  # one bad series must not stop the others
            logger.warning("Peak-drop check skipped %s: %s", sanitise_log_value(ticker), sanitise_log_value(exc))
            continue
        found = peak_drop(frame)
        if found is not None and found.drop_pct >= threshold:
            alerts.append(_alert(owner, ticker, threshold, found, currency_of(ticker)))
    return alerts


def _threshold(owner: str) -> Optional[float]:
    """The owner's percentage, or ``None`` when off or outside the range a save allows."""
    from backend.common.user_config import MAX_PEAK_DROP_PCT, load_user_config

    value = load_user_config(owner).peak_drop_alert_pct
    # A hand-edited settings file can hold what save_user_config would reject.
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 < value <= MAX_PEAK_DROP_PCT:
        return None
    return float(value)


def _publish_each(alerts: Iterable[Dict[str, Any]], publish: Callable[[Dict[str, Any]], None]) -> List[Dict[str, Any]]:
    """Publish ``alerts`` one by one, so one that fails does not suppress the rest."""
    published = []
    for alert in alerts:
        try:
            publish(alert)
        except Exception as exc:
            logger.warning(
                "Fall-from-peak alert for %s not published: %s",
                sanitise_log_value(alert.get("ticker")),
                sanitise_log_value(exc),
            )
            continue
        published.append(alert)
    return published


def check_peak_drop_alerts(
    portfolios: Optional[Iterable[Mapping[str, Any]]] = None,
    today: Optional[date] = None,
    load_closes: Optional[CloseLoader] = None,
) -> List[Dict[str, Any]]:
    """Publish fall-from-peak alerts for every owner who has set a threshold; return them."""
    from backend.common.alerts import publish_alert

    if portfolios is None:
        from backend.common.portfolio_loader import list_portfolios

        portfolios = list_portfolios()
    if load_closes is None:
        from backend.timeseries.cache import load_meta_timeseries_range

        load_closes = load_meta_timeseries_range
    today = today or date.today()
    published: List[Dict[str, Any]] = []
    for portfolio in portfolios:
        owner = str(portfolio.get("owner") or "")
        threshold = _threshold(owner) if owner else None
        if threshold is None:
            continue
        published += _publish_each(owner_peak_drop_alerts(portfolio, threshold, today, load_closes), publish_alert)
    return published
