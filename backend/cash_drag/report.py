"""The cash-drag report: idle cash, recorded rate and yearly differences (#11671).

For each account with literal cash (as
:func:`backend.plan_brief.drift.uninvested_cash` defines it) the amount compared
is the cash less any foreign-currency cash, the owner's reserve and what an
active deployment schedule has still to invest. A difference is
``amount x (candidate rate - recorded rate)`` a year, gross. An account with no
recorded rate gets no difference at all: unknown is never read as zero.

All amounts are GBP; all rates are annual percentages.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Mapping, Optional

from pydantic import ValidationError

from backend.cash_deployment.bot import load_account_transactions
from backend.cash_deployment.progress import build_progress
from backend.cash_deployment.schedule import list_schedules
from backend.cash_drag.rates import (
    Access,
    PlatformRate,
    RateDataError,
    RateEntry,
    RateList,
    load_rate_list,
    provider_matches,
    staleness,
    tier_rate,
)
from backend.cash_drag.reserves import load_reserves
from backend.cash_drag.rules import (
    AccountWrapper,
    Verdict,
    WrapperRule,
    classify_wrapper,
    load_rules,
    rate_wrapper,
    rules_for,
    wrapper_verdict,
)
from backend.common import portfolio as portfolio_mod
from backend.common.account_identity import INTEREST_RATE_FIELD
from backend.common.cash_tickers import cash_ticker_currency, is_cash_ticker
from backend.common.investment_plan import PlanNotFoundError, load_plan
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY
from backend.common.rebalance_plan import bucket_holdings
from backend.logging_setup import sanitise_log_value
from backend.plan_brief.drift import load_owner_transactions, uninvested_cash
from backend.timeseries.boe_rates import load_boe_series

logger = logging.getLogger(__name__)

BANK_RATE_CODE = "IUDBEDR"
BANK_RATE_URL = "https://www.bankofengland.co.uk/monetary-policy/the-interest-rate-bank-rate"
DEFAULT_ACCESS: Access = "instant"
_STERLING = frozenset({"GBP", "GBX"})
#: ``account_row``'s arguments before the shared ``Comparison``: cash row, account, provider, amounts.
Pending = tuple[Mapping[str, Any], Mapping[str, Any], Optional[str], dict]
#: Rates closer than this (percentage points) are the same rate.
_SAME_RATE = 0.005


@dataclass
class Comparison:
    """What every account is compared against, plus product capacity already counted."""

    as_of: date
    access: str
    max_age_days: int
    rate_list: RateList
    rules: list[WrapperRule]
    #: Rate id -> pounds already counted in the headline, so a maximum balance applies across accounts.
    used: dict[str, float] = field(default_factory=dict)


def _money(value: float) -> float:
    return round(value + 0.0, 2)


def _recorded_rate(account: Mapping[str, Any]) -> Optional[float]:
    text = account.get(INTEREST_RATE_FIELD)
    if text is None:
        return None
    try:
        rate = float(text)
    except (TypeError, ValueError):
        return None
    return rate if math.isfinite(rate) and rate >= 0 else None


def _foreign_cash(account: Mapping[str, Any]) -> float:
    total = 0.0
    for holding in account.get("holdings") or []:
        currency = cash_ticker_currency(holding.get("ticker"))
        if currency is not None and currency not in _STERLING:
            total += max(float(holding.get("market_value_gbp") or 0.0), 0.0)
    return total


def _scheduled_cash(owner: str, account_id: str, accounts_root: Path, as_of: date) -> float:
    """Pounds the account's active deployment schedules have still to invest."""
    remaining = 0
    for schedule in list_schedules(owner, accounts_root):
        if schedule.status != "active" or schedule.account.lower() != account_id.lower():
            continue
        transactions = load_account_transactions(owner, schedule.account, accounts_root)
        remaining += build_progress(schedule, transactions, as_of)["remaining_minor"]
    return remaining / 100.0


def split_cash(cash: float, foreign: float, reserve: float, scheduled: float) -> dict[str, float]:
    """Cash divided into foreign, reserved, scheduled and what is left to compare."""
    left = max(cash - foreign, 0.0)
    reserved = min(max(reserve, 0.0), left)
    left -= reserved
    covered = min(max(scheduled, 0.0), left)
    return {
        "cash_gbp": _money(cash),
        "foreign_cash_gbp": _money(foreign),
        "reserve_gbp": _money(reserve),
        "reserved_gbp": _money(reserved),
        "scheduled_gbp": _money(covered),
        "comparable_gbp": _money(left - covered),
    }


def yearly_difference(amount: float, candidate_pct: float, current_pct: float) -> float:
    return _money(amount * (candidate_pct - current_pct) / 100.0)


def _candidate(entry: RateEntry, verdict: Verdict, amount: float, current: Optional[float], ctx: Comparison) -> dict:
    """One rate-list entry set against ``amount`` pounds of an account's cash."""
    capacity = amount
    if entry.max_balance_gbp is not None:
        counted = ctx.used.get(entry.id, 0.0) if verdict.category == "headline" else 0.0
        capacity = min(amount, max(entry.max_balance_gbp - counted, 0.0))
    rate = tier_rate(entry.tiers, capacity, entry.rate_pct)
    assert rate is not None  # the base rate is required
    age, age_reason = staleness(entry.as_of, ctx.as_of, ctx.max_age_days)
    reason = age_reason or verdict.reason
    category = "excluded" if age_reason else verdict.category
    if entry.bonus_end_date is not None and entry.bonus_end_date < ctx.as_of:
        category, reason = "excluded", "bonus_ended"
    elif capacity <= 0 or capacity < entry.min_balance_gbp:
        category, reason = "excluded", "below_minimum" if capacity > 0 else "maximum_reached"
    # Excluded entries keep a figure only when age is the sole objection.
    show = category != "excluded" or (reason == age_reason == "stale" and verdict.category != "excluded")
    difference = yearly_difference(capacity, rate, current) if show and current is not None else None
    return {
        **entry.model_dump(mode="json", exclude={"provider_aliases", "tiers", "rate_pct"}),
        "rate_pct": rate,
        "age_days": age,
        "stale": age_reason == "stale",
        "category": category,
        "reason": reason,
        "amount_gbp": _money(capacity),
        "over_maximum_gbp": _money(amount - capacity),
        "difference_gbp": difference,
    }


def _candidates(
    wrapper: AccountWrapper, provider: Optional[str], amount: float, current: Optional[float], ctx: Comparison
) -> list[dict[str, Any]]:
    rows = []
    for entry in ctx.rate_list.rates:
        if entry.access != ctx.access:
            continue
        verdict = wrapper_verdict(entry, wrapper, provider, ctx.rules, ctx.as_of)
        if verdict is not None:
            rows.append(_candidate(entry, verdict, amount, current, ctx))
    order = {"headline": 0, "pension_transfer": 1, "excluded": 2}
    return sorted(rows, key=lambda row: (order[row["category"]], -row["rate_pct"], row["id"]))


def _best(candidates: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """The counted entry with the largest yearly difference, if any could be worked out."""
    eligible = [row for row in candidates if row["category"] == "headline" and row["difference_gbp"] is not None]
    return max(eligible, key=lambda row: row["difference_gbp"]) if eligible else None


def _headline(candidates: list[dict[str, Any]], ctx: Comparison) -> tuple[Optional[str], Optional[float]]:
    """The eligible entry with the largest yearly difference, counting its capacity as used.

    A difference of zero with no entry means nothing eligible pays more than the
    recorded rate; ``None`` means there was nothing to compare with.
    """
    best = _best(candidates)
    if best is None:
        return None, None
    if best["difference_gbp"] <= 0:
        return None, 0.0
    ctx.used[best["id"]] = ctx.used.get(best["id"], 0.0) + best["amount_gbp"]
    return best["id"], best["difference_gbp"]


def _platform_rates(
    wrapper: AccountWrapper, provider: Optional[str], cash: float, current: Optional[float], ctx: Comparison
) -> dict[str, Any]:
    """What the account's own provider publishes for this cash, and whether the recorded rate agrees."""
    rows = []
    for item in ctx.rate_list.platform_rates:
        if item.wrapper != rate_wrapper(wrapper) or not provider_matches(
            provider, item.provider, item.provider_aliases
        ):
            continue
        if item.isa_kinds and wrapper.removeprefix("isa_") not in item.isa_kinds:
            continue
        age, reason = staleness(item.as_of, ctx.as_of, ctx.max_age_days)
        if reason == "dated_after_report":  # not yet published on the report date
            continue
        rows.append(
            {
                **item.model_dump(mode="json", exclude={"provider_aliases", "wrapper", "isa_kinds"}),
                "rate_pct": tier_rate(item.tiers, cash),
                "age_days": age,
                "stale": reason == "stale",
            }
        )
    published = [row["rate_pct"] for row in rows if not row["stale"] and row["rate_pct"] is not None]
    disagrees = None
    if current is not None and published:
        disagrees = all(abs(rate - current) >= _SAME_RATE for rate in published)
    return {"rates": rows, "disagrees": disagrees}


def _status(account_currency: str, wrapper: AccountWrapper, current: Optional[float], comparable: float) -> str:
    if account_currency not in _STERLING:
        return "not_compared_currency"
    if rate_wrapper(wrapper) is None:
        return "not_compared_wrapper"
    if comparable <= 0:
        return "nothing_to_compare"
    return "rate_unknown" if current is None else "compared"


def _comparison(
    cash_row: Mapping[str, Any], account: Mapping[str, Any], provider: Optional[str], amounts: dict, ctx: Comparison
) -> dict[str, Any]:
    """An account's wrapper, status and candidates against the capacity not yet counted."""
    identity = [str(cash_row["account_id"]), str(account.get("account_type") or "")]
    wrapper = classify_wrapper(identity, account.get("isa_kind"), str(account.get("display_name") or ""))
    currency = str(account.get("currency") or "GBP").strip().upper()
    current = _recorded_rate(account)
    status = _status(currency, wrapper, current, amounts["comparable_gbp"])
    candidates: list[dict[str, Any]] = []
    if status in ("compared", "rate_unknown"):
        candidates = _candidates(wrapper, provider, amounts["comparable_gbp"], current, ctx)
    return {"wrapper": wrapper, "currency": currency, "current": current, "status": status, "candidates": candidates}


def account_row(
    cash_row: Mapping[str, Any], account: Mapping[str, Any], provider: Optional[str], amounts: dict, ctx: Comparison
) -> dict[str, Any]:
    """One account's cash, recorded rate, comparisons and rules. Counts the capacity its headline uses."""
    found = _comparison(cash_row, account, provider, amounts, ctx)
    wrapper, currency, current = found["wrapper"], found["currency"], found["current"]
    platform: dict[str, Any] = {"rates": [], "disagrees": None}
    if currency in _STERLING:
        sterling = amounts["cash_gbp"] - amounts["foreign_cash_gbp"]  # platform tiers are on sterling cash
        platform = _platform_rates(wrapper, provider, sterling, current, ctx)
    best_id, difference = _headline(found["candidates"], ctx)
    return {
        "account_id": cash_row["account_id"],
        "account": cash_row["account"],
        "wrapper": wrapper,
        "currency": currency,
        "provider": provider,
        "status": found["status"],
        "uninvested_since": cash_row["uninvested_since"],
        "days_uninvested": cash_row["days_uninvested"],
        "current_rate_pct": current,
        **amounts,
        "candidates": found["candidates"],
        "best_rate_id": best_id,
        "difference_gbp": difference,
        "platform_rates": platform["rates"],
        "platform_disagrees": platform["disagrees"],
        "rules": rules_for(ctx.rules, wrapper, ctx.as_of),
    }


def bank_rate(as_of: date) -> Optional[dict[str, Any]]:
    """The stored Bank of England Bank Rate on ``as_of``: a reference line, not a product."""
    series = load_boe_series(BANK_RATE_CODE, end=as_of)
    if series.empty:
        return None
    latest = series.iloc[-1]
    return {"rate_pct": float(latest["Value"]), "date": latest["Date"].date().isoformat(), "source_url": BANK_RATE_URL}


def plan_cash_target(owner: str, portfolio: Mapping[str, Any], accounts_root: Path) -> dict[str, Any]:
    """The owner's plan cash weight in pounds. It names no account, so no account figure is reduced by it."""
    try:
        weight = load_plan(owner, accounts_root.parent).parent_weights().get("cash")
    except PlanNotFoundError:
        return {"target": None, "error": None}
    except (ValidationError, ValueError) as exc:
        logger.warning("Ignoring invalid plan for %s: %s", sanitise_log_value(owner), sanitise_log_value(exc))
        return {"target": None, "error": "invalid_plan"}
    if weight is None:
        return {"target": None, "error": None}
    holdings = bucket_holdings(portfolio)
    return {
        "target": {
            "target_pct": weight,
            "target_gbp": _money(weight / 100.0 * holdings.total),
            "cash_class_gbp": _money(holdings.class_total("cash")),
        },
        "error": None,
    }


def unvalued_cash(portfolio: Mapping[str, Any], listed: set[str]) -> list[dict[str, str]]:
    """Accounts holding cash with no sterling value (no FX rate), which would otherwise just be missing."""
    found = []
    for account in portfolio.get("accounts") or []:
        account_id = str(account.get(ACCOUNT_STEM_KEY))
        unpriced = any(
            is_cash_ticker(h.get("ticker")) and h.get("market_value_gbp") is None and h.get("units")
            for h in account.get("holdings") or []
        )
        if unpriced and account_id not in listed:
            label = str(account.get("display_name") or account.get("account_type") or account_id)
            found.append({"account_id": account_id, "account": label})
    return found


def _totals(rows: list[dict[str, Any]]) -> dict[str, Any]:
    compared = [row for row in rows if row["difference_gbp"] is not None]
    return {
        "cash_gbp": _money(sum(row["cash_gbp"] for row in rows)),
        "reserved_gbp": _money(sum(row["reserved_gbp"] for row in rows)),
        "scheduled_gbp": _money(sum(row["scheduled_gbp"] for row in rows)),
        "comparable_gbp": _money(sum(row["comparable_gbp"] for row in rows)),
        "difference_gbp": _money(sum(row["difference_gbp"] for row in compared)) if compared else None,
        "counted_gbp": _money(sum(row["comparable_gbp"] for row in compared)),
        "accounts_counted": len(compared),
        "accounts_rate_unknown": sum(1 for row in rows if row["status"] == "rate_unknown"),
        "accounts_not_counted": len(rows) - len(compared),
    }


def _account_rows(
    owner: str, portfolio: Mapping[str, Any], accounts_root: Path, providers: Mapping[str, str], ctx: Comparison
) -> list[dict[str, Any]]:
    by_id = {str(account.get(ACCOUNT_STEM_KEY)): account for account in portfolio.get("accounts") or []}
    transactions = load_owner_transactions(accounts_root, owner)
    reserves = load_reserves(owner, accounts_root)
    cash_rows = uninvested_cash(portfolio, transactions, ctx.as_of)
    pending: list[Pending] = []
    for cash_row in sorted(cash_rows, key=lambda row: (-row["cash_gbp"], row["account_id"])):
        account = by_id[cash_row["account_id"]]
        amounts = split_cash(
            cash_row["cash_gbp"],
            _foreign_cash(account),
            reserves.get(cash_row["account_id"].lower(), 0.0),
            _scheduled_cash(owner, cash_row["account_id"], accounts_root, ctx.as_of),
        )
        provider = providers.get(str(account.get("provider_id") or ""))
        pending.append((cash_row, account, provider, amounts))
    return _allocate(pending, ctx)


def _gain_per_pound(item: Pending, ctx: Comparison) -> float:
    best = _best(_comparison(*item, ctx)["candidates"])
    return best["difference_gbp"] / best["amount_gbp"] if best else 0.0


def _allocate(pending: list[Pending], ctx: Comparison) -> list[dict[str, Any]]:
    """Account rows in the order given, with capped products counted where each pound gains most.

    A product's maximum is shared by an owner's accounts, so the account whose
    best entry adds most per pound claims first and the rest are compared with
    what is left.
    """
    rows: dict[int, dict[str, Any]] = {}
    waiting = list(enumerate(pending))
    while waiting:
        chosen = max(waiting, key=lambda entry: _gain_per_pound(entry[1], ctx))
        waiting.remove(chosen)
        rows[chosen[0]] = account_row(*chosen[1], ctx)
    return [rows[index] for index in range(len(pending))]


def build_report(
    owner: str,
    accounts_root: Path,
    *,
    as_of: Optional[date] = None,
    access: str = DEFAULT_ACCESS,
    max_age_days: Optional[int] = None,
    providers: Optional[Mapping[str, str]] = None,
) -> dict[str, Any]:
    """The read-only report for ``owner``. ``providers`` maps provider id to name.

    Rules and rates are applied as of ``as_of`` (default today); balances are
    always the current ones. An unusable rate list or rule file leaves every
    comparison out and says why.
    """
    as_of = as_of or date.today()
    data_root = accounts_root.parent
    error = None
    overridden = False
    try:
        rate_list, overridden = load_rate_list(data_root)
        rules = load_rules(data_root)
    except RateDataError as exc:
        logger.warning("Cash drag compares nothing: %s", sanitise_log_value(exc))
        # No rules means no safe comparison either, so both are dropped.
        rate_list, rules, error = RateList(), [], "rate_data_unusable"
    age_limit = max_age_days or rate_list.max_age_days
    ctx = Comparison(as_of, access, age_limit, rate_list, rules)
    portfolio = portfolio_mod.build_owner_portfolio(owner, accounts_root, include_account_stem=True)
    rows = _account_rows(owner, portfolio, accounts_root, providers or {}, ctx)
    entries: list[RateEntry | PlatformRate] = [*rate_list.rates, *rate_list.platform_rates]
    return {
        "owner": owner,
        "as_of": as_of.isoformat(),
        "access": access,
        "rate_list": {
            "error": error,
            "overridden": overridden,
            "max_age_days": age_limit,
            "entries": len(entries),
            "stale_entries": sum(1 for e in entries if staleness(e.as_of, as_of, age_limit)[1] == "stale"),
            "has_examples": any(entry.example for entry in entries),
        },
        "bank_rate": bank_rate(as_of),
        "plan_cash": plan_cash_target(owner, portfolio, accounts_root),
        "totals": _totals(rows),
        "accounts": rows,
        "unvalued_accounts": unvalued_cash(portfolio, {row["account_id"] for row in rows}),
    }
