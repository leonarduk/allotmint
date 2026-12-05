"""A year's platform fee on today's holdings under each platform's tariff of today.

Past platform fees are not replayed: that needs each month's holding values,
which this report does not reconstruct. A holding whose value or wrapper is
unknown makes the fee unknown rather than smaller.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from backend.common.sector_labels import is_cash_instrument
from backend.trading_costs.tariffs import EXCHANGE_TRADED, FUND, Tariff, TariffBook, banded_charge
from backend.trading_costs.trades import Account, MetaLookup, describe_instrument, number


@dataclass
class AccountValue:
    account: Account
    values: Dict[str, float] = field(default_factory=lambda: {FUND: 0.0, EXCHANGE_TRADED: 0.0})
    cash_gbp: float = 0.0
    unknown: List[str] = field(default_factory=list)


def account_value(account: Account, holdings: Iterable[Mapping[str, Any]], lookup: MetaLookup) -> AccountValue:
    result = AccountValue(account)
    for holding in holdings:
        ticker = str(holding.get("ticker") or "")
        value = number(holding.get("market_value_gbp"))
        if is_cash_instrument(ticker, holding.get("instrument_type")):
            result.cash_gbp += value or 0.0
            continue
        if value == 0 and not number(holding.get("units")):
            continue
        kind = describe_instrument(ticker, lookup).instrument_class
        if kind is None or value is None or value <= 0:
            result.unknown.append(ticker or "unnamed holding")
            continue
        result.values[kind] += value
    return result


def portfolio_value(accounts: Sequence[AccountValue]) -> Optional[float]:
    """Holdings plus cash, or ``None`` when any holding is unpriced or there is nothing."""
    if not accounts or any(a.unknown for a in accounts):
        return None
    return sum(sum(a.values.values()) + a.cash_gbp for a in accounts)


def _per_account_fee(tariff: Tariff, holdings: AccountValue) -> float:
    rules = tariff.raw["platform_fee"]
    exchange = rules["exchange_traded"]
    shares = holdings.values[EXCHANGE_TRADED] * exchange["rate_pct"] / 100.0
    cap = exchange.get("annual_cap_gbp")
    if cap is not None:
        shares = min(shares, cap)
    return banded_charge(rules["fund_bands"], holdings.values[FUND]) + shares


def _total_value_fee(rules: Mapping[str, Any], accounts: Sequence[AccountValue]) -> Optional[float]:
    """One rate chosen by total investments and applied to all of them (not tiered)."""
    total = sum(sum(a.values.values()) for a in accounts)
    free = set(rules.get("exchange_traded_free_account_types") or [])
    funds = sum(a.values[FUND] for a in accounts)
    shares = sum(a.values[EXCHANGE_TRADED] for a in accounts if a.account.account_type not in free)
    if total < rules["flat_below_gbp"]:
        # Whether the flat fee applies when nothing held bears a fee is not stated.
        return float(rules["flat_annual_gbp"]) if funds + shares > 0 or total == 0 else None
    rate = next(b["rate_pct"] for b in rules["bands"] if b["up_to_gbp"] is None or total < b["up_to_gbp"]) / 100.0
    share_of_total = min(1.0, rules["charged_value_cap_gbp"] / total)
    share_fee = min(shares * rate * share_of_total, rules["exchange_traded_annual_cap_gbp"])
    return funds * rate * share_of_total + share_fee


def _tariffs_today(
    book: TariffBook, platform_id: str, accounts: Sequence[AccountValue], value: Optional[float], today: date
) -> Tuple[List[Tariff], Optional[str]]:
    found = []
    for item in accounts:
        tariff = book.find(platform_id, str(item.account.account_type), today, value)
        if tariff is None:
            return [], "no_tariff_for_date"
        if not tariff.raw.get("platform_fee"):
            return [], "platform_fee_not_sourced"
        found.append(tariff)
    return found, None


def _unknown_fee(reason: str, tickers: Sequence[str] = ()) -> Dict[str, Any]:
    return {"annual_gbp": None, "reason": reason, "unknown_holdings": sorted(set(tickers)), "tariff_ids": []}


def annual_platform_fee(
    book: TariffBook, platform_id: str, accounts: Sequence[AccountValue], today: date
) -> Dict[str, Any]:
    if not accounts:
        return _unknown_fee("no_holdings")
    unknown = [ticker for item in accounts for ticker in item.unknown]
    if unknown:
        return _unknown_fee("holdings_unknown", unknown)
    if any(item.account.account_type is None for item in accounts):
        return _unknown_fee("account_type_unsupported")
    tariffs, reason = _tariffs_today(book, platform_id, accounts, portfolio_value(accounts), today)
    if reason:
        return _unknown_fee(reason)
    rules = tariffs[0].raw["platform_fee"]
    if rules["basis"] == "per_account":
        fee: Optional[float] = sum(_per_account_fee(t, a) for t, a in zip(tariffs, accounts))
    elif rules["basis"] == "owner_flat":
        fee = float(rules["annual_gbp"])
    elif rules["basis"] == "owner_total_value":
        fee = _total_value_fee(rules, accounts)
    else:
        return _unknown_fee("platform_fee_not_sourced")
    if fee is None:
        return _unknown_fee("fee_basis_unclear")
    ids = sorted({t.id for t in tariffs})
    return {"annual_gbp": round(fee, 2), "reason": None, "unknown_holdings": [], "tariff_ids": ids}
