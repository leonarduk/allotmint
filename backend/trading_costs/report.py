"""The trading-cost report: what was recorded, and the cross-platform replay. Pure.

``fees`` is each trade's total charge, so dealing + stamp duty + FX charge is
``fees`` counted once (:mod:`backend.common.trade_fees`). A trade without
``fees`` costs an unknown amount, never 0. A stamp duty or FX charge that was
not broken out is unknown too: it stays inside the dealing figure.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from backend.trading_costs.platform_fees import AccountValue, account_value, annual_platform_fee, portfolio_value
from backend.trading_costs.replay import DATED, DealHistory, Priced, ReplayContext, price_all, replay_platform
from backend.trading_costs.tariffs import TariffBook
from backend.trading_costs.trades import Account, MetaLookup, Trade, collect_trades, number

NOT_COVERED = (
    "instrument_availability",
    "regular_investing",
    "fund_share_classes",
    "historic_platform_fee",
    "other_charges",
    "levies_in_dealing",
    "plan_by_todays_value",
    "frequency_per_account",
)
_ACCOUNT_CHARGE_SIGNS = {"FEES": 1, "FEES_REFUND": -1}


def _money(value: Optional[float]) -> Optional[float]:
    return None if value is None else round(value, 2)


def _sum(values: Iterable[Optional[float]]) -> Optional[float]:
    """The sum of the known values, or ``None`` when none is known."""
    known = [v for v in values if v is not None]
    return round(sum(known), 2) if known else None


def totals(trades: Sequence[Trade]) -> Dict[str, Any]:
    with_fees = [t for t in trades if t.split is not None]
    priced = [t for t in with_fees if t.consideration_gbp is not None]
    consideration = sum(t.consideration_gbp or 0.0 for t in priced)
    fees_on_priced = sum(t.fees_gbp or 0.0 for t in priced)
    return {
        "trades": len(trades),
        "trades_with_fees": len(with_fees),
        "trades_without_fees": len(trades) - len(with_fees),
        "trades_without_breakdown": sum(1 for t in with_fees if not t.has_breakdown),
        "trades_without_consideration": sum(1 for t in trades if t.consideration_gbp is None),
        "trades_with_unfit_breakdown": sum(1 for t in with_fees if t.split and not t.split.fits),
        "trades_with_stamp_duty_recorded": sum(1 for t in trades if t.stamp_recorded is not None),
        "trades_with_fx_charge_recorded": sum(1 for t in trades if t.fx_recorded is not None),
        "dealing_gbp": _sum(t.split.dealing if t.split else None for t in trades),
        "stamp_duty_gbp": _sum(t.stamp_recorded for t in trades),
        "fx_charge_gbp": _sum(t.fx_recorded for t in trades),
        "total_gbp": _sum(t.fees_gbp for t in trades),
        "consideration_gbp": _money(consideration) if priced else None,
        "cost_pct": round(fees_on_priced / consideration * 100.0, 4) if consideration > 0 else None,
    }


def _grouped(trades: Sequence[Trade], key: Callable[[Trade], str]) -> List[Tuple[str, List[Trade]]]:
    groups: Dict[str, List[Trade]] = {}
    for trade in trades:
        groups.setdefault(key(trade), []).append(trade)
    return sorted(groups.items())


def _account_charges(rows: Iterable[Mapping[str, Any]], accounts: Mapping[str, Account]) -> List[Dict[str, Any]]:
    """``FEES`` less ``FEES_REFUND`` per year, as recorded (platform fees actually paid)."""
    years: Dict[str, float] = {}
    for row in rows:
        sign = _ACCOUNT_CHARGE_SIGNS.get(str(row.get("type") or "").upper())
        amount = number(row.get("amount_minor"))
        account = accounts.get(str(row.get("account") or "").lower())
        if sign is None or amount is None or (account and account.currency != "GBP"):
            continue
        year = str(row.get("date") or "")[:4] or "unknown"
        years[year] = years.get(year, 0.0) + sign * abs(amount) / 100.0
    return [{"year": year, "account_charges_gbp": round(value, 2)} for year, value in sorted(years.items())]


def _account_charges_window(
    rows: Iterable[Mapping[str, Any]], accounts: Mapping[str, Account], today: date
) -> float:
    """Net account charges dated in the 365 days to ``today``, floored at 0 as the Dashboard does (#11690)."""
    start = today - timedelta(days=365)
    net = 0.0
    for row in rows:
        sign = _ACCOUNT_CHARGE_SIGNS.get(str(row.get("type") or "").upper())
        amount = number(row.get("amount_minor"))
        account = accounts.get(str(row.get("account") or "").lower())
        if sign is None or amount is None or (account and account.currency != "GBP"):
            continue
        try:
            day = date.fromisoformat(str(row.get("date") or "")[:10])
        except ValueError:
            continue
        if start <= day <= today:
            net += sign * abs(amount) / 100.0
    return round(max(net, 0.0), 2)


def _own_check(trade: Trade, priced: Optional[Priced]) -> Dict[str, Any]:
    """Recorded dealing plus FX against the account's own platform tariff of the trade date."""
    recorded = trade.comparable_recorded_gbp
    if priced is None:
        return {"tariff_id": None, "expected_gbp": None, "difference_gbp": None, "reason": "platform_unknown"}
    expected = None if priced.reason else (priced.dealing or 0.0) + (priced.fx or 0.0)
    reason = priced.reason or (None if recorded is not None else "recorded_not_comparable")
    difference = recorded - expected if recorded is not None and expected is not None else None
    return {
        "tariff_id": priced.tariff.id if priced.tariff else None,
        "expected_gbp": _money(expected),
        "difference_gbp": _money(difference),
        "reason": reason,
    }


def _own_checks(context: ReplayContext, trades: Sequence[Trade]) -> List[Optional[Priced]]:
    by_platform: Dict[str, List[int]] = {}
    for index, trade in enumerate(trades):
        platform_id = context.book.platform_for_provider(trade.account.provider_name)
        if platform_id:
            by_platform.setdefault(platform_id, []).append(index)
    results: List[Optional[Priced]] = [None] * len(trades)
    for platform_id, indexes in by_platform.items():
        priced = price_all(context, platform_id, [trades[i] for i in indexes], DATED)
        for index, item in zip(indexes, priced):
            results[index] = item
    return results


def _trade_row(trade: Trade, priced: Optional[Priced]) -> Dict[str, Any]:
    fees, consideration = trade.fees_gbp, trade.consideration_gbp
    return {
        "date": trade.day.isoformat() if trade.day else None,
        "account": trade.account.key,
        "account_label": trade.account.label,
        "account_type": trade.account.account_type,
        "type": trade.type,
        "ticker": trade.ticker,
        "name": trade.name,
        "units": trade.units,
        "instrument_class": trade.instrument.instrument_class,
        "market": trade.instrument.market,
        "consideration_gbp": _money(consideration),
        "dealing_gbp": _money(trade.split.dealing) if trade.split else None,
        "stamp_duty_gbp": _money(trade.stamp_recorded),
        "fx_charge_gbp": _money(trade.fx_recorded),
        "total_gbp": _money(fees),
        "cost_pct": round(fees / consideration * 100.0, 4) if fees is not None and consideration else None,
        "breakdown_ignored": bool(trade.split and not trade.split.fits),
        "own_tariff": _own_check(trade, priced),
    }


def _platforms(context: ReplayContext, trades: Sequence[Trade], values: Sequence[AccountValue]) -> List[Dict[str, Any]]:
    return [
        {
            "platform_id": platform_id,
            "platform": name,
            **replay_platform(context, platform_id, trades),
            "platform_fee": annual_platform_fee(context.book, platform_id, values, context.today),
        }
        for platform_id, name in context.book.platforms()
    ]


def _excluded(accounts: Mapping[str, Account]) -> List[Dict[str, str]]:
    return [
        {"account": a.key, "account_label": a.label, "currency": a.currency, "reason": "non_gbp_account"}
        for a in accounts.values()
        if a.currency != "GBP"
    ]


def build_report(
    rows: Sequence[Mapping[str, Any]],
    accounts: Mapping[str, Account],
    holdings: Mapping[str, Sequence[Mapping[str, Any]]],
    book: TariffBook,
    lookup: MetaLookup,
    *,
    today: date,
) -> Dict[str, Any]:
    """One owner's report. ``accounts`` and ``holdings`` are keyed as the rows' ``account``."""
    trades, skipped = collect_trades(rows, accounts, lookup)
    values = [
        account_value(account, holdings.get(key, []), lookup)
        for key, account in accounts.items()
        if account.currency == "GBP" and holdings.get(key)
    ]
    context = ReplayContext(book, DealHistory.of(trades), portfolio_value(values), today)
    checks = _own_checks(context, trades)
    return {
        "today": today.isoformat(),
        "totals": totals(trades),
        "bookkeeping_rows_excluded": skipped,
        "by_year": [
            {"year": year, **totals(group)}
            for year, group in _grouped(trades, lambda t: str(t.day.year) if t.day else "unknown")
        ],
        "by_account": [
            {"account": key, "account_label": group[0].account.label, **totals(group)}
            for key, group in _grouped(trades, lambda t: t.account.key)
        ],
        "account_charges_by_year": _account_charges(rows, accounts),
        "account_charges_last_12_months_gbp": _account_charges_window(rows, accounts, today),
        "trades": [_trade_row(trade, priced) for trade, priced in zip(trades, checks)],
        "excluded_accounts": _excluded(accounts),
        "spread": {"status": "not_measured"},
        "platforms": _platforms(context, trades, values),
        "tariff_origin": book.origin,
        "stale_after_days": book.stale_after_days,
        "not_covered": list(NOT_COVERED),
    }
