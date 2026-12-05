"""The same trades repriced under each platform's tariff (dealing and FX only).

Stamp duty and levies are pass-through and never part of a comparison. A trade
a tariff cannot price is counted with a reason; it adds nothing, and the
difference against what was recorded is taken only over trades both sides know.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import date
from typing import Any, Dict, List, Mapping, NamedTuple, Optional, Sequence, Tuple

from backend.trading_costs.tariffs import EXCHANGE_TRADED, Tariff, TariffBook, dealing_fee, fx_fee
from backend.trading_costs.trades import Trade

DATED = "dated"
CURRENT = "current"

Month = Tuple[str, int, int]


class Priced(NamedTuple):
    tariff: Optional[Tariff]
    dealing: Optional[float]
    fx: Optional[float]
    reason: Optional[str]


def _unpriced(reason: str, tariff: Optional[Tariff] = None) -> Priced:
    return Priced(tariff, None, None, reason)


@dataclass(frozen=True)
class DealHistory:
    """Share deals per account and month; unclassified instruments might be share deals."""

    known: Mapping[Month, int]
    possible: Mapping[Month, int]

    @classmethod
    def of(cls, trades: Sequence[Trade]) -> "DealHistory":
        known: Counter = Counter()
        possible: Counter = Counter()
        for trade in trades:
            if trade.day is None or trade.instrument.instrument_class not in (EXCHANGE_TRADED, None):
                continue
            month = (trade.account.key, trade.day.year, trade.day.month)
            possible[month] += 1
            if trade.instrument.instrument_class == EXCHANGE_TRADED:
                known[month] += 1
        return cls(known, possible)

    def prior_month(self, trade: Trade) -> Tuple[int, int]:
        assert trade.day is not None
        year, month = (trade.day.year, trade.day.month - 1) if trade.day.month > 1 else (trade.day.year - 1, 12)
        key = (trade.account.key, year, month)
        return self.known.get(key, 0), self.possible.get(key, 0)


@dataclass(frozen=True)
class ReplayContext:
    book: TariffBook
    history: DealHistory
    portfolio_value: Optional[float]
    today: date


def _tariff_for(context: ReplayContext, platform_id: str, trade: Trade, mode: str) -> Priced:
    account_type = trade.account.account_type
    if account_type is None:
        return _unpriced("account_type_unsupported")
    if trade.day is None:
        return _unpriced("no_date")
    day = trade.day if mode == DATED else context.today
    tariff = context.book.find(platform_id, account_type, day, context.portfolio_value)
    if tariff is not None:
        return Priced(tariff, None, None, None)
    return _unpriced(_missing_reason(context, platform_id, account_type, day))


def _missing_reason(context: ReplayContext, platform_id: str, account_type: str, day: date) -> str:
    offered = [t for t in context.book.tariffs if t.platform_id == platform_id and account_type in t.account_types]
    if not offered:
        return "account_type_not_offered"
    needs_value = context.portfolio_value is None and any(t.covers(day) for t in offered)
    return "plan_needs_portfolio_value" if needs_value else "no_tariff_for_date"


def price_trade(context: ReplayContext, platform_id: str, trade: Trade, mode: str) -> Priced:
    """Dealing and FX for ``trade``: under the tariff of its date, or of today."""
    found = _tariff_for(context, platform_id, trade, mode)
    tariff = found.tariff
    if tariff is None:
        return found
    instrument = trade.instrument
    if instrument.instrument_class is None:
        return _unpriced("instrument_class_unknown", tariff)
    if instrument.fx_applies is None:
        return _unpriced("market_unknown", tariff)
    prior = context.history.prior_month(trade)
    dealing, reason = dealing_fee(tariff, instrument.instrument_class, instrument.market or "uk", prior)
    if reason:
        return _unpriced(reason, tariff)
    fx: Optional[float] = 0.0
    if instrument.fx_applies:
        fx, reason = fx_fee(tariff, trade.consideration_gbp)
        if reason:
            return _unpriced(reason, tariff)
    return Priced(tariff, dealing, fx, None)


def _apply_free_trade(priced: Priced, trade: Trade, used: Counter) -> Priced:
    """A plan's monthly free trades go to the first priced trades of each month."""
    assert priced.tariff is not None and trade.day is not None
    allowance = (priced.tariff.raw.get("dealing") or {}).get("free_trades_per_month", 0)
    month = (trade.day.year, trade.day.month)
    if used[month] >= allowance:
        return priced
    used[month] += 1
    return priced._replace(dealing=0.0)


def price_all(context: ReplayContext, platform_id: str, trades: Sequence[Trade], mode: str) -> List[Priced]:
    used: Counter = Counter()
    results = []
    for trade in trades:
        priced = price_trade(context, platform_id, trade, mode)
        if priced.reason is None:
            priced = _apply_free_trade(priced, trade, used)
        results.append(priced)
    return results


def _money(value: Optional[float]) -> Optional[float]:
    return None if value is None else round(value, 2)


def summarise(trades: Sequence[Trade], priced: Sequence[Priced]) -> Dict[str, Any]:
    done = [(t, p) for t, p in zip(trades, priced) if p.reason is None]
    both = [(t, p) for t, p in done if t.comparable_recorded_gbp is not None]
    dealing = sum(p.dealing or 0.0 for _, p in done)
    fx = sum(p.fx or 0.0 for _, p in done)
    replayed = sum((p.dealing or 0.0) + (p.fx or 0.0) for _, p in both)
    recorded = sum(t.comparable_recorded_gbp or 0.0 for t, _ in both)
    nothing_priced = bool(trades) and not done
    return {
        "trades_total": len(trades),
        "trades_priced": len(done),
        "dealing_gbp": None if nothing_priced else _money(dealing),
        "fx_gbp": None if nothing_priced else _money(fx),
        "total_gbp": None if nothing_priced else _money(dealing + fx),
        "compared_trades": len(both),
        "compared_replay_gbp": _money(replayed) if both else None,
        "compared_recorded_gbp": _money(recorded) if both else None,
        "difference_gbp": _money(replayed - recorded) if both else None,
        "unpriced": dict(sorted(Counter(p.reason for p in priced if p.reason).items())),
        "tariff_ids": sorted({p.tariff.id for _, p in done if p.tariff}),
    }


def describe_tariff(book: TariffBook, tariff: Tariff, today: date) -> Dict[str, Any]:
    return {
        "id": tariff.id,
        "plan": tariff.raw.get("plan"),
        "account_types": list(tariff.account_types),
        "effective_from": tariff.effective_from.isoformat(),
        "effective_to": tariff.effective_to.isoformat() if tariff.effective_to else None,
        "effective_from_basis": tariff.raw.get("effective_from_basis"),
        "source_url": tariff.source_url,
        "supporting_sources": list(tariff.raw.get("supporting_sources") or []),
        "as_of": tariff.as_of.isoformat(),
        "verified_by": tariff.raw.get("verified_by"),
        "stale": book.is_stale(tariff, today),
    }


def replay_platform(context: ReplayContext, platform_id: str, trades: Sequence[Trade]) -> Dict[str, Any]:
    results = {mode: summarise(trades, price_all(context, platform_id, trades, mode)) for mode in (DATED, CURRENT)}
    used = {tariff_id for result in results.values() for tariff_id in result["tariff_ids"]}
    sources = [
        describe_tariff(context.book, t, context.today)
        for t in context.book.tariffs
        if t.platform_id == platform_id and (t.id in used or t.covers(context.today))
    ]
    return {**results, "tariffs": sources}
