"""Estimate a position's dividend income from stored dividend history (#10351).

Some brokers record dividends without naming the instrument: Hargreaves
Lansdown sweeps each account's income into one monthly ``DIVIDEND`` row
("Transfer from Income Account").  Those rows can't be attributed to a
position, so :mod:`backend.common.position_returns` would report no income
for every holding in the account.

This module estimates the income instead: for every stored ex-date
(:func:`backend.timeseries.corporate_actions.stored_dividends`), the
per-share dividend times the units held the day before, as replayed from the
account's acquisitions and disposals, converted to GBP from the instrument's
quote currency.  It is an estimate: withholding tax, a different payment
date, or a missing ex-date in the stored history all make it differ from the
cash actually received.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

import pandas as pd

from backend.common.currency import CurrencyNormaliser
from backend.common.holdings_rebuild import _ACQUIRE, _DISPOSE, _ISO_DATE_RE, _instrument_key, _quantity
from backend.common.ticker_utils import split_ticker
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

DividendLoader = Callable[[str, str], Optional[pd.Series]]
CurrencyResolver = Callable[[str, str], str]

UnitChanges = List[Tuple[str, float]]


def unit_changes(transactions: Sequence[Mapping[str, Any]], aliases: Mapping[str, str]) -> Dict[str, UnitChanges]:
    """Map pool key -> dated ``(ISO date, signed units)`` changes.

    Undated rows are left out: they can't be placed before or after an ex-date.
    """
    changes: Dict[str, UnitChanges] = {}
    for tx in transactions:
        tx_type = str(tx.get("type") or "").upper()
        if tx_type not in _ACQUIRE and tx_type not in _DISPOSE:
            continue
        day = str(tx.get("date") or "")[:10]
        key = _instrument_key(tx, aliases)
        qty = _quantity(tx)
        if key is None or not qty or not _ISO_DATE_RE.match(day):
            continue
        changes.setdefault(key, []).append((day, qty if tx_type in _ACQUIRE else -qty))
    return changes


def _units_before(changes: UnitChanges, day: str) -> float:
    return max(0.0, sum(qty for tx_day, qty in changes if tx_day < day))


def _default_loader(symbol: str, exchange: str) -> Optional[pd.Series]:
    from backend.timeseries.corporate_actions import stored_dividends

    return stored_dividends(symbol, exchange)


def _default_currency(symbol: str, exchange: str) -> str:
    from backend.timeseries.cache import instrument_currency

    return instrument_currency(symbol, exchange)


@dataclass(frozen=True)
class IncomeEstimate:
    """Estimated GBP dividends: in total, and within the trailing window."""

    total_gbp: float
    trailing_gbp: float


def assess_income(
    ticker: str,
    changes: UnitChanges,
    *,
    since: date,
    load_dividends: Optional[DividendLoader] = None,
    today: Optional[date] = None,
) -> Tuple[Optional[IncomeEstimate], bool]:
    """:func:`estimated_income_gbp`, plus whether income after ``since`` is unknown (#11513).

    It is known when the estimate puts some in that window.  A zero, or no
    estimate, only means nothing was received when the stored history shows
    it (see :func:`_window_is_nil`).
    """
    history = _stored_history(ticker, load_dividends)
    if history is None:
        return None, True
    today = today or date.today()
    estimate = estimated_income_gbp(
        ticker, changes, load_dividends=lambda _s, _e: history, today=today, trailing_since=since
    )
    if estimate is not None and estimate.trailing_gbp:
        return estimate, False
    return estimate, not _window_is_nil(history, estimate, since, today)


def _stored_history(ticker: str, load_dividends: Optional[DividendLoader]) -> Optional[pd.Series]:
    """Stored dividends for ``ticker``; ``None`` when it has no exchange or no history."""
    symbol, exchange = split_ticker(ticker)
    if not symbol or not exchange:
        return None
    try:
        return (load_dividends or _default_loader)(symbol, exchange)
    except ValueError:  # identifier the store refuses as a file name
        return None


def _window_is_nil(history: pd.Series, estimate: Optional[IncomeEstimate], since: date, today: date) -> bool:
    """True when ``history`` shows nothing was received after ``since``.

    A history only confirmed from after the window start (#9567) says nothing
    about the days before that; one with no ``confirmed_from`` is trusted, as
    for total return (:mod:`backend.timeseries.total_return`).  With an
    ``estimate``, any ex-date in the window was on units not held.  Without
    one (units or FX unknown) there must be no ex-date in the window at all.
    """
    from backend.timeseries.corporate_actions import CONFIRMED_FROM
    from backend.timeseries.total_return import CONFIRMED_GRACE

    confirmed = history.attrs.get(CONFIRMED_FROM)
    if confirmed is not None and pd.Timestamp(confirmed) > pd.Timestamp(since) + CONFIRMED_GRACE:
        return False
    if estimate is not None:
        return True
    # Like the other trailing windows: the start date is outside, ``today`` inside.
    start, end = since.isoformat(), today.isoformat()
    return not any(
        start < ex_date.date().isoformat() <= end and per_share and per_share == per_share
        for ex_date, per_share in zip(pd.to_datetime(history.index), history.to_numpy())
    )


def estimated_income_gbp(
    ticker: str,
    changes: UnitChanges,
    *,
    load_dividends: Optional[DividendLoader] = None,
    currency_of: Optional[CurrencyResolver] = None,
    today: Optional[date] = None,
    trailing_since: Optional[date] = None,
) -> Optional[IncomeEstimate]:
    """Estimated GBP dividends received on ``ticker`` given its unit ``changes``.

    Counts ex-dates up to ``today`` (default: today).  ``trailing_gbp`` is the
    part with an ex-date after ``trailing_since`` (the trailing-yield window,
    exclusive of its start like :func:`position_returns`); without it, all.

    ``None`` when it can't be estimated: the ticker has no exchange, no
    dividend history is stored, or the quote currency can't be resolved or
    converted.  Zero when the history shows nothing paid while the units
    were held (callers keep their recorded income then: no estimate is made).
    """
    symbol, exchange = split_ticker(ticker)
    if not symbol or not exchange or not changes:
        return None
    try:
        dividends = (load_dividends or _default_loader)(symbol, exchange)
    except ValueError:  # identifier the store refuses as a file name
        return None
    if dividends is None:
        return None
    cutoff = (today or date.today()).isoformat()
    window_start = trailing_since.isoformat() if trailing_since is not None else ""
    total_native = trailing_native = 0.0
    for ex_date, per_share in zip(pd.to_datetime(dividends.index), dividends.to_numpy()):
        day = ex_date.date().isoformat()
        if day > cutoff or not per_share or per_share != per_share:
            continue
        amount = float(per_share) * _units_before(changes, day)
        total_native += amount
        if day > window_start:
            trailing_native += amount
    if not total_native:
        return IncomeEstimate(0.0, 0.0)
    try:
        currency = (currency_of or _default_currency)(symbol, exchange)
        total_gbp = CurrencyNormaliser.from_raw(currency).to_gbp(total_native)
    except (OSError, ValueError) as exc:  # unreadable metadata, or no FX rate
        logger.warning("Can't estimate dividends for %s: %s", sanitise_log_value(ticker), sanitise_log_value(exc))
        return None
    # One conversion rate for both, so the two figures stay consistent.
    return IncomeEstimate(total_gbp, trailing_native * total_gbp / total_native)
