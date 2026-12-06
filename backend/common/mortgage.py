"""Year-by-year outstanding mortgage balance from the recorded terms (#11787).

A projection of what the lender's own figures imply, not a forecast: the rate
is taken as recorded and held for the whole term, so a fixed rate that ends or
a variable rate that moves is **not** modelled. Interest accrues monthly at
``rate / 12`` and is rounded to the penny each month (half up), as a statement
would. Amounts are GBP.

- ``repayment``: each month the balance gains interest and loses the monthly
  payment plus any overpayment.
- ``interest_only``: the payment is taken to cover the interest, so only the
  overpayment reduces the balance and it stays flat otherwise.
- The balance never goes below zero, and the loan is treated as cleared once
  its term ends (an interest-only loan's capital is taken to be settled then).

Months run from the balance's own as-of date; a balance dated in the future
is held as recorded until that date.
"""

from __future__ import annotations

from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, Iterable, List, Optional

from backend.common.property import Mortgage, Property, owner_share

_PENNY = Decimal("0.01")
_TWELVE = Decimal(12)
_HUNDRED = Decimal(100)


def _pence(value: Decimal) -> Decimal:
    return value.quantize(_PENNY, rounding=ROUND_HALF_UP)


def _month_index(day: date) -> int:
    return day.year * 12 + day.month - 1


def term_months(mortgage: Mortgage) -> int:
    """Whole months from the balance date until the loan is cleared."""
    if mortgage.term_end_date is not None:
        return max(_month_index(mortgage.term_end_date) - _month_index(mortgage.balance_date), 0)
    return mortgage.remaining_months or 0


def balance_after_months(mortgage: Mortgage, months: int) -> float:
    """The balance ``months`` after the recorded balance date; 0 once the term is over."""
    total_term = term_months(mortgage)
    if months >= total_term:
        return 0.0
    balance = Decimal(str(mortgage.balance_gbp))
    monthly_rate = Decimal(str(mortgage.interest_rate_pct)) / _HUNDRED / _TWELVE
    payment = Decimal(str(mortgage.monthly_payment_gbp))
    extra = Decimal(str(mortgage.overpayment_monthly_gbp))
    for _ in range(max(months, 0)):
        interest = _pence(balance * monthly_rate)
        if mortgage.repayment_type == "interest_only":
            balance = balance - extra
        else:
            balance = balance + interest - payment - extra
        if balance <= 0:
            return 0.0
    return float(_pence(balance))


def balance_at_year_end(mortgage: Mortgage, year: int) -> float:
    """The balance on 31 December of ``year``."""
    months = _month_index(date(year, 12, 1)) - _month_index(mortgage.balance_date)
    if months < 0:
        # Dated after that year-end: nothing has been paid down yet.
        return float(mortgage.balance_gbp)
    return balance_after_months(mortgage, months)


def projected_balances(
    properties: Iterable[Property], owners: List[str], first_year: int, last_year: int
) -> Dict[int, float]:
    """Outstanding balance at each year-end for ``owners`` together.

    Each mortgage counts for the share of it the named owners are liable for
    (owners are matched ignoring case and counted once each).
    """
    scope = list(dict.fromkeys(o.casefold() for o in owners))
    result: Dict[int, float] = {year: 0.0 for year in range(first_year, last_year + 1)}
    for prop in properties:
        for mortgage in prop.mortgages:
            share = sum(owner_share(mortgage.liable, owner) for owner in scope)
            if share <= 0:
                continue
            for year in result:
                result[year] += balance_at_year_end(mortgage, year) * min(share, 1.0)
    return {year: round(value, 2) for year, value in result.items()}


def liable_mortgages(properties: Iterable[Property], owners: List[str]) -> List[Mortgage]:
    """The mortgages any of ``owners`` is liable for."""
    scope = list(dict.fromkeys(o.casefold() for o in owners))
    return [m for p in properties for m in p.mortgages if any(owner_share(m.liable, o) > 0 for o in scope)]


def oldest_balance_date(mortgages: Iterable[Mortgage]) -> Optional[date]:
    dates = [m.balance_date for m in mortgages]
    return min(dates) if dates else None
