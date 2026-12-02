"""Total return per held position: capital gain plus income received (#9038).

A holding's ``gain_gbp`` is capital only (market value vs. cost basis).  This
module adds, per position, from the account's transactions:

* ``income_gbp`` -- cash received from ``DIVIDEND``/``DIVIDENDS``/``INTEREST``
  rows for that instrument.  Income is counted as cash received; a dividend
  that was reinvested shows up as a separate ``BUY`` and is part of the cost
  basis, so it is not double counted.  Interest with no instrument (cash
  interest) belongs to no position and is ignored here.
  When no row names the instrument (Hargreaves Lansdown sweeps all income
  into one untagged monthly row), income is estimated from the stored
  dividend history instead and ``income_estimated`` is set (#10351, see
  :mod:`backend.common.estimated_income`).
* ``realised_gain_gbp`` -- the Section 104 gain on units of the instrument
  already sold, so a partly sold position's return includes what was banked.
* ``total_return_gbp`` -- ``gain_gbp + realised_gain_gbp + income_gbp``.
* ``total_return_pct`` -- ``total_return_gbp`` over all the cost ever put into
  the position (the cost still held plus the cost of the units sold).
* ``yield_pct`` -- trailing income yield (#7019): income received in the
  :data:`TRAILING_YIELD_DAYS` days up to today (estimated as above when no
  row names the instrument) over the current market value.
  ``None`` when nothing was received in that window -- an accumulating fund
  or a holding with no recorded payouts has no known yield, not a 0% one.

* ``trailing_income_unknown`` -- True when income in that window can't be
  established (#11513): no income row names the instrument, and the stored
  dividend history can neither estimate any nor show that nothing was paid.
  ``income_gbp`` and ``total_return_gbp`` then count none for it; that is not
  a claim that none was received.

``amount_minor`` is treated as GBP pence, as everywhere else that replays
transactions (see :mod:`backend.common.holdings_rebuild`).  When the account
has no transactions file every field is ``None``; when the capital gain or any
disposal's gain is unknown the total is ``None`` rather than a partial figure.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

from backend.common.cash_tickers import is_cash_ticker
from backend.common.dividend_attribution import is_estimated_dividend
from backend.common.estimated_income import DividendLoader, UnitChanges, assess_income, unit_changes
from backend.common.holdings_rebuild import (
    CASH_TICKER,
    Disposal,
    _instrument_key,
    name_aliases,
    replay_transactions,
)

_INCOME_TYPES = {"DIVIDEND", "DIVIDENDS", "INTEREST"}
_EPS = 1e-9

TOTAL_RETURN_FIELDS = (
    "income_gbp",
    "income_estimated",
    "realised_gain_gbp",
    "total_return_gbp",
    "total_return_pct",
    "yield_pct",
    "trailing_income_unknown",
)
TRAILING_YIELD_DAYS = 365


@dataclass
class PositionReturn:
    """Income and realised figures for one instrument pool."""

    income_gbp: float = 0.0
    income_rows: int = 0
    income_estimated: bool = False
    trailing_income_gbp: float = 0.0
    trailing_income_unknown: bool = False
    # Dividend refresh estimates (#11086): kept apart from recorded income and
    # used only when no full-history estimate can be made.
    bot_income_gbp: float = 0.0
    bot_trailing_income_gbp: float = 0.0
    bot_rows: int = 0
    realised_gain_gbp: float = 0.0
    disposed_cost_gbp: float = 0.0
    realised_known: bool = True


def _amount_gbp(tx: Mapping[str, Any]) -> Optional[float]:
    # Income rows are recorded unsigned or negative depending on the importer;
    # like holdings_rebuild._apply_cash and ledger_performance, take the
    # magnitude so both conventions count as money received.  Interest paid
    # is a separate type (INTEREST_CHARGE) and never reaches this function.
    try:
        value = float(tx.get("amount_minor"))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return None if value != value else abs(value) / 100.0


def _tx_date(tx: Mapping[str, Any]) -> Optional[date]:
    try:
        return datetime.fromisoformat(str(tx.get("date") or "")[:10]).date()
    except ValueError:
        return None


def position_returns(
    transactions: Sequence[Mapping[str, Any]], as_of: Optional[date] = None
) -> Dict[str, PositionReturn]:
    """Return income and realised gains keyed by instrument pool key.

    Keys match :func:`backend.common.holdings_rebuild.transaction_cost_hints`
    (canonical tickers, or ``name:``/``ref:`` keys for unresolved rows).
    Income dated in the :data:`TRAILING_YIELD_DAYS` days up to ``as_of``
    (default today) is also summed into ``trailing_income_gbp``.
    """
    as_of = as_of or date.today()
    window_start = as_of - timedelta(days=TRAILING_YIELD_DAYS)
    rows = [tx for tx in transactions if isinstance(tx, Mapping)]
    aliases = name_aliases(rows)
    results: Dict[str, PositionReturn] = {}

    for tx in rows:
        if str(tx.get("type") or "").upper() not in _INCOME_TYPES:
            continue
        key = _instrument_key(tx, aliases)
        amount = _amount_gbp(tx)
        if key is None or key == CASH_TICKER or amount is None:
            continue
        entry = results.setdefault(key, PositionReturn())
        paid = _tx_date(tx)
        in_window = paid is not None and window_start < paid <= as_of
        if is_estimated_dividend(tx):
            # Refresh-bot estimates cover only the months since it started;
            # counted as recorded income they would suppress the full-history
            # estimate in attach_total_returns, so they are only its fallback
            # (#11086).
            entry.bot_income_gbp += amount
            entry.bot_rows += 1
            if in_window:
                entry.bot_trailing_income_gbp += amount
            continue
        entry.income_gbp += amount
        entry.income_rows += 1
        if in_window:
            entry.trailing_income_gbp += amount

    def record(disposal: Disposal) -> None:
        if disposal.tx_type != "SELL":
            return
        key = _instrument_key(rows[disposal.index], aliases)
        if key is None:
            return
        entry = results.setdefault(key, PositionReturn())
        entry.disposed_cost_gbp += disposal.cost_gbp
        unmatched = disposal.unknown_cost_units + disposal.unmatched_units
        if disposal.proceeds_gbp is None or unmatched > _EPS:
            entry.realised_known = False
        else:
            entry.realised_gain_gbp += disposal.proceeds_gbp - disposal.cost_gbp

    _ = replay_transactions(rows, aliases=aliases, on_disposal=record, warn=False)
    return results


def _float_or_none(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return None if result != result else result


def apply_total_return(holding: Dict[str, Any], entry: Optional[PositionReturn]) -> None:
    """Set the total-return fields on an enriched ``holding`` in place."""
    entry = entry or PositionReturn()
    income = round(entry.income_gbp, 2)
    realised = round(entry.realised_gain_gbp, 2) if entry.realised_known else None
    holding["income_gbp"] = income
    holding["income_estimated"] = entry.income_estimated
    holding["trailing_income_unknown"] = entry.trailing_income_unknown
    holding["realised_gain_gbp"] = realised

    gain = _float_or_none(holding.get("gain_gbp"))
    market = _float_or_none(holding.get("market_value_gbp"))
    if entry.trailing_income_gbp > _EPS and market is not None and market > _EPS:
        holding["yield_pct"] = entry.trailing_income_gbp / market * 100.0
    else:
        holding["yield_pct"] = None
    if gain is None or market is None or realised is None:
        holding["total_return_gbp"] = None
        holding["total_return_pct"] = None
        return
    total = round(gain + realised + income, 2)
    # enrich_holding sets gain_gbp = market_value_gbp - (the cost it used), so
    # market - gain recovers exactly the cost behind the capital gain.
    invested = (market - gain) + entry.disposed_cost_gbp
    holding["total_return_gbp"] = total
    holding["total_return_pct"] = total / invested * 100.0 if invested > _EPS else None


def clear_total_return(holding: Dict[str, Any]) -> None:
    """Mark the total-return fields unknown (no transactions to derive them from)."""
    for key in TOTAL_RETURN_FIELDS:
        holding[key] = None


def _with_estimated_income(
    entry: Optional[PositionReturn],
    ticker: str,
    changes: Optional[UnitChanges],
    load_dividends: Optional[DividendLoader],
    as_of: date,
) -> Optional[PositionReturn]:
    """``entry`` with estimated income when no transaction row names the instrument.

    Uses the same ``as_of`` and trailing window as :func:`position_returns`.
    With neither rows nor an estimate, sets ``trailing_income_unknown`` unless
    the stored history shows nothing was received in the window.
    """
    if entry is not None and entry.income_rows:
        return entry
    since = as_of - timedelta(days=TRAILING_YIELD_DAYS)
    estimate, unknown = assess_income(ticker, changes or [], since=since, load_dividends=load_dividends, today=as_of)
    if estimate is not None and estimate.total_gbp:
        entry = replace(entry) if entry is not None else PositionReturn()
        entry.income_gbp = estimate.total_gbp
        # The trailing yield (#7019) comes from the same estimate, over its window.
        entry.trailing_income_gbp = estimate.trailing_gbp
        entry.income_estimated = True
    elif entry is not None and entry.bot_rows:
        entry = _with_bot_income(entry)
        # Bot rows from before the window say nothing about what it paid.
        unknown = unknown and entry.trailing_income_gbp <= _EPS
    elif not unknown:
        return entry
    else:
        entry = replace(entry) if entry is not None else PositionReturn()
    entry.trailing_income_unknown = unknown
    return entry


def _with_bot_income(entry: PositionReturn) -> PositionReturn:
    """``entry``, which has dividend refresh estimates, with them as its (estimated) income.

    The fallback when no stored dividend history can estimate the position:
    the bot's rows are then the only record of its dividends (#11086).
    """
    entry = replace(entry)
    entry.income_gbp = entry.bot_income_gbp
    entry.trailing_income_gbp = entry.bot_trailing_income_gbp
    entry.income_estimated = True
    return entry


def attach_total_returns(
    holdings: List[Dict[str, Any]],
    transactions: Optional[Sequence[Mapping[str, Any]]],
    match_key: Callable[[str, List[str]], Optional[str]],
    load_dividends: Optional[DividendLoader] = None,
    as_of: Optional[date] = None,
) -> None:
    """Attach total-return fields to every non-cash enriched holding.

    ``match_key(ticker, pool_keys)`` maps a held ticker to its pool key (or
    ``None``); it is injected so callers can reuse their own matching rules.
    ``load_dividends`` overrides the stored dividend history used to estimate
    income for positions no income row names (tests).  ``as_of`` (default
    today) dates both the recorded and the estimated income.
    """
    as_of = as_of or date.today()
    returns = position_returns(transactions, as_of=as_of) if transactions is not None else None
    rows = [tx for tx in transactions or () if isinstance(tx, Mapping)]
    changes = unit_changes(rows, name_aliases(rows))
    pool_keys = [k for k in {*(returns or {}), *changes} if not k.startswith(("name:", "ref:"))]
    for h in holdings:
        if not isinstance(h, dict):
            continue
        ticker = str(h.get("ticker") or "").strip().upper()
        if is_cash_ticker(ticker):
            continue
        # A position with no ticker can't be matched to a pool: unknown, not cash.
        if not ticker or returns is None:
            clear_total_return(h)
            continue
        key = match_key(ticker, pool_keys)
        entry = returns.get(key) if key else None
        estimated = _with_estimated_income(entry, ticker, changes.get(key) if key else None, load_dividends, as_of)
        apply_total_return(h, estimated)
