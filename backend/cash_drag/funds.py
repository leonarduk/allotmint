"""Money market and cash funds held, counted and compared (#11677).

A fund is a holding classed as cash that is not a cash balance. Its yield is
known only when the rate list's ``fund_yields`` holds a fresh, cited figure for
its ticker; otherwise the fund is counted and its comparison is unknown.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date
from typing import Any, Callable, Mapping, Optional, Sequence

from backend.cash_drag.rates import FundYield, staleness
from backend.cash_drag.rules import AccountWrapper, rate_wrapper
from backend.common.cash_tickers import is_cash_ticker
from backend.common.instrument_classification import CASH, normalise_asset_class
from backend.common.sector_labels import is_cash_instrument
from backend.common.ticker_utils import canonical_ticker

_STERLING = frozenset({"GBP", "GBX"})

#: ``(wrapper, provider, pounds, current rate)`` -> ``(candidates, best rate id, yearly difference)``.
Compare = Callable[[AccountWrapper, Optional[str], float, float], tuple[list, Optional[str], Optional[float]]]


@dataclass(frozen=True)
class FundHolding:
    """One cash fund held in one account."""

    account_id: str
    account: str
    wrapper: AccountWrapper
    currency: str
    provider: Optional[str]
    ticker: str
    name: str
    value_gbp: Optional[float]


def is_cash_fund(holding: Mapping[str, Any]) -> bool:
    ticker = str(holding.get("ticker") or "")
    if not ticker or is_cash_ticker(ticker):
        return False
    return (
        is_cash_instrument(ticker, holding.get("instrument_type"))
        or normalise_asset_class(holding.get("asset_class")) == CASH
    )


def holding_value(holding: Mapping[str, Any]) -> Optional[float]:
    """The holding's sterling value; ``None`` when it has none."""
    try:
        value = float(holding["market_value_gbp"])
    except (KeyError, TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _yield_for(
    fund: FundHolding, yields: Mapping[str, FundYield], report_date: date, max_age_days: int
) -> tuple[Optional[float], dict[str, Any]]:
    """The yield to compare with (``None`` unless known and fresh) and what is recorded."""
    unknown = {"yield_status": "unknown", "fund_yield": None}
    entry = yields.get(canonical_ticker(fund.ticker))
    if entry is None:
        return None, unknown
    age, reason = staleness(entry.as_of, report_date, max_age_days)
    if reason == "dated_after_report":  # not yet published on the report date
        return None, unknown
    detail = {**entry.model_dump(mode="json"), "age_days": age}
    return (None if reason else entry.yield_pct), {"yield_status": reason or "known", "fund_yield": detail}


def _status(fund: FundHolding, current: Optional[float]) -> str:
    if fund.currency not in _STERLING:
        return "not_compared_currency"
    if rate_wrapper(fund.wrapper) is None:
        return "not_compared_wrapper"
    if fund.value_gbp is None:
        return "value_unknown"
    if fund.value_gbp <= 0:
        return "nothing_to_compare"
    return "yield_unknown" if current is None else "compared"


def _row(fund: FundHolding, current: Optional[float], recorded: dict[str, Any], compare: Compare) -> dict[str, Any]:
    status = _status(fund, current)
    candidates: list = []
    best_id: Optional[str] = None
    difference: Optional[float] = None
    if status == "compared":
        assert fund.value_gbp is not None and current is not None
        candidates, best_id, difference = compare(fund.wrapper, fund.provider, fund.value_gbp, current)
    return {
        "account_id": fund.account_id,
        "account": fund.account,
        "wrapper": fund.wrapper,
        "provider": fund.provider,
        "ticker": fund.ticker,
        "name": fund.name,
        "value_gbp": None if fund.value_gbp is None else round(fund.value_gbp, 2),
        **recorded,
        "status": status,
        "candidates": candidates,
        "best_rate_id": best_id,
        "difference_gbp": difference,
    }


def _totals(rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    valued = [row["value_gbp"] for row in rows if row["value_gbp"] is not None]
    compared = [row for row in rows if row["difference_gbp"] is not None]
    return {
        "value_gbp": round(sum(valued), 2) if valued else None,
        "funds": len(rows),
        "funds_without_value": len(rows) - len(valued),
        "funds_counted": len(compared),
        "counted_value_gbp": round(sum(row["value_gbp"] for row in compared), 2),
        "difference_gbp": round(sum(row["difference_gbp"] for row in compared), 2) if compared else None,
    }


def fund_section(
    funds: Sequence[FundHolding], yields: Sequence[FundYield], report_date: date, max_age_days: int, compare: Compare
) -> dict[str, Any]:
    """Every held cash fund. The lowest yields are compared first, so they claim capped products first."""
    by_ticker = {canonical_ticker(entry.ticker): entry for entry in yields}
    found = [(fund, *_yield_for(fund, by_ticker, report_date, max_age_days)) for fund in funds]
    found.sort(key=lambda item: (item[1] is None, item[1] or 0.0, item[0].account_id, item[0].ticker))
    rows = [_row(fund, current, recorded, compare) for fund, current, recorded in found]
    rows.sort(key=lambda row: (-(row["value_gbp"] or 0.0), row["account_id"], row["ticker"]))
    return {"totals": _totals(rows), "holdings": rows}
