"""Interest foregone over time (#11677).

For each past day: the cash held at the end of it, less the owner's reserve,
times (listed rate - recorded rate) / 365, against whichever eligible entry
known for that day gives the largest figure (never below zero). A listed rate is
known for a day only inside a dated ``history`` period, or from the day the
current rate was read until that reading goes stale. A day with no known balance
or no known listed rate adds nothing and is counted as unknown.

The account records one interest rate and one reserve, with no dates, so both
are applied to every day; the report's readers are told so. Gross, before tax
and charges, with AER figures treated as simple annual rates.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Optional, Sequence

from backend.cash_drag.balances import CashHistory
from backend.cash_drag.rates import RateEntry, tier_rate
from backend.cash_drag.rules import AccountWrapper, WrapperRule, rate_wrapper, wrapper_verdict

DEFAULT_WINDOW_DAYS = 365
MAX_WINDOW_DAYS = 1830
_STERLING = frozenset({"GBP", "GBX"})


@dataclass(frozen=True)
class AccountFacts:
    """What is recorded about one account today, and its cash history."""

    account_id: str
    account: str
    wrapper: AccountWrapper
    currency: str
    provider: Optional[str]
    rate_pct: Optional[float]
    reserve_gbp: float
    history: CashHistory


@dataclass(frozen=True)
class Benchmark:
    """What each day is compared against."""

    access: str
    max_age_days: int
    rates: Sequence[RateEntry]
    rules: Sequence[WrapperRule]


@dataclass(frozen=True)
class DayRate:
    """The rate ``entry`` is known to have paid on a day, and where that is recorded."""

    entry: RateEntry
    rate_pct: float
    source_url: str
    read_on: date


@dataclass
class _Tally:
    facts: AccountFacts
    balances: dict[date, Optional[float]]
    covered: int = 0
    foregone: float = 0.0
    #: Each day compared with a listed rate, and that rate.
    used: list[tuple[date, DayRate]] = field(default_factory=list)


def rate_on(entry: RateEntry, day: date, amount: float, max_age_days: int) -> Optional[DayRate]:
    """The rate ``entry`` paid ``amount`` pounds on ``day``; ``None`` when that is not recorded."""
    if entry.bonus_end_date is not None and entry.bonus_end_date < day:
        return None
    if entry.as_of <= day <= entry.as_of + timedelta(days=max_age_days):
        rate = tier_rate(entry.tiers, amount, entry.rate_pct)
        assert rate is not None  # the base rate is required
        return DayRate(entry, rate, entry.source_url, entry.as_of)
    for period in entry.history:
        if period.from_date <= day <= period.to_date:
            return DayRate(entry, period.rate_pct, period.source_url, period.as_of)
    return None


def _best_for_day(
    facts: AccountFacts, amount: float, day: date, bench: Benchmark, used: dict[str, float]
) -> Optional[tuple[float, float, DayRate]]:
    """``(gain, pounds, rate)`` of the entry gaining most on ``day``; ``None`` if none is known.

    ``used`` holds what other accounts have already taken of each product's maximum that day.
    """
    assert facts.rate_pct is not None
    best: Optional[tuple[float, float, DayRate]] = None
    for entry in bench.rates:
        if entry.access != bench.access:
            continue
        verdict = wrapper_verdict(entry, facts.wrapper, facts.provider, bench.rules, day)
        if verdict is None or verdict.category != "headline":
            continue
        pounds = amount
        if entry.max_balance_gbp is not None:
            pounds = min(amount, max(entry.max_balance_gbp - used.get(entry.id, 0.0), 0.0))
        if pounds <= 0 or pounds < entry.min_balance_gbp:
            continue
        known = rate_on(entry, day, pounds, bench.max_age_days)
        if known is None:
            continue
        gain = max(pounds * (known.rate_pct - facts.rate_pct) / 100.0 / 365.0, 0.0)
        if best is None or gain > best[0]:
            best = (gain, pounds, known)
    return best


def _work_day(day: date, tallies: Sequence[_Tally], bench: Benchmark) -> None:
    """Add ``day`` to each account, capped products going where each pound gains most."""
    waiting: list[tuple[_Tally, float]] = []
    for tally in tallies:
        balance = tally.balances[day]
        if balance is None:
            continue
        amount = max(balance - tally.facts.reserve_gbp, 0.0)
        if amount <= 0:
            tally.covered += 1  # nothing to compare: known to have forgone nothing
        else:
            waiting.append((tally, amount))
    used: dict[str, float] = {}
    while waiting:
        found = []
        for index, (tally, amount) in enumerate(waiting):
            best = _best_for_day(tally.facts, amount, day, bench, used)
            if best is not None:
                found.append((best[0] / best[1], -index, best))
        if not found:
            return
        _, negated, (gain, pounds, rate) = max(found, key=lambda item: item[:2])
        tally = waiting.pop(-negated)[0]
        tally.covered += 1
        tally.foregone += gain
        tally.used.append((day, rate))
        used[rate.entry.id] = used.get(rate.entry.id, 0.0) + pounds


def _periods(used: Sequence[tuple[date, DayRate]]) -> list[dict[str, Any]]:
    """The listed rates days were compared with, as dated runs of consecutive days."""
    runs: list[dict[str, Any]] = []
    for day, rate in used:
        key = (rate.entry.id, rate.rate_pct, rate.source_url)
        last = runs[-1] if runs else None
        if (
            last is not None
            and (last["rate_id"], last["rate_pct"], last["source_url"]) == key
            and date.fromisoformat(last["to"]) + timedelta(days=1) == day
        ):
            last["to"] = day.isoformat()
            last["days"] += 1
            continue
        runs.append(
            {
                "rate_id": rate.entry.id,
                "provider": rate.entry.provider,
                "product": rate.entry.product,
                "rate_pct": rate.rate_pct,
                "from": day.isoformat(),
                "to": day.isoformat(),
                "days": 1,
                "source_url": rate.source_url,
                "as_of": rate.read_on.isoformat(),
                "example": rate.entry.example,
            }
        )
    return runs


def _uncompared_status(facts: AccountFacts) -> Optional[str]:
    if facts.currency not in _STERLING:
        return "not_compared_currency"
    return "not_compared_wrapper" if rate_wrapper(facts.wrapper) is None else None


def _row(tally: _Tally, window: int) -> dict[str, Any]:
    facts = tally.facts
    known = [value for value in tally.balances.values() if value is not None]
    status = _uncompared_status(facts)
    if status is None:
        if not known:
            status = "balance_unknown"
        elif facts.rate_pct is None:
            status = "rate_unknown"
        else:
            status = "worked" if tally.covered else "no_listed_rate"
    compared = status in ("worked", "no_listed_rate")
    return {
        "account_id": facts.account_id,
        "account": facts.account,
        "wrapper": facts.wrapper,
        "provider": facts.provider,
        "current_rate_pct": facts.rate_pct,
        "reserve_gbp": round(facts.reserve_gbp, 2),
        "status": status,
        "balance_reason": facts.history.reason,
        "days_balance_known": len(known),
        "days_balance_unknown": window - len(known),
        "days_compared": tally.covered,
        "days_without_listed_rate": len(known) - tally.covered if compared else None,
        "average_balance_gbp": round(sum(known) / len(known), 2) if known else None,
        "foregone_gbp": round(tally.foregone, 2) if status == "worked" else None,
        "compared_with": _periods(tally.used),
    }


def interest_foregone(
    accounts: Sequence[AccountFacts], bench: Benchmark, report_date: date, window_days: int = DEFAULT_WINDOW_DAYS
) -> dict[str, Any]:
    """Interest foregone over the ``window_days`` complete days before ``report_date``."""
    end = report_date - timedelta(days=1)
    start = end - timedelta(days=window_days - 1)
    tallies = [_Tally(facts, facts.history.balances(start, end)) for facts in accounts]
    comparable = [t for t in tallies if _uncompared_status(t.facts) is None and t.facts.rate_pct is not None]
    for offset in range(window_days):
        _work_day(start + timedelta(days=offset), comparable, bench)
    rows = [_row(tally, window_days) for tally in tallies]
    worked = [row for row in rows if row["foregone_gbp"] is not None]
    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "window_days": window_days,
        "totals": {
            "foregone_gbp": round(sum(row["foregone_gbp"] for row in worked), 2) if worked else None,
            "accounts_counted": len(worked),
            "accounts_not_counted": len(rows) - len(worked),
            "accounts_partly_covered": sum(1 for row in worked if row["days_compared"] < window_days),
        },
        "accounts": rows,
    }
