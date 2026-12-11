"""Income other than pensions and salary, for the page's cashflow (#12127).

Mirrors ``frontend/src/utils/pensionOtherIncome.ts``; change both together,
with ``tests/data/pension_page_parity.json``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Optional, Sequence

from backend.common.pension_settings import OtherIncome

#: Most that can be paid into pensions in a year, and once taxable money has
#: been drawn from one (ukPensionFigures.ts).
PENSION_ANNUAL_ALLOWANCE_GBP = 60_000.0
MONEY_PURCHASE_ANNUAL_ALLOWANCE_GBP = 10_000.0
#: Contributions stop attracting tax relief from this age.
CONTRIBUTION_AGE_LIMIT = 75


@dataclass(frozen=True)
class OtherIncomeYear:
    """One person's other income for a year, at the whole year's rate."""

    gross: float = 0.0
    #: Added to taxable income: gross less the person's own contribution.
    taxable: float = 0.0
    national_insurance: float = 0.0
    #: Their own contribution, taken from the earnings.
    contribution: float = 0.0
    #: Paid into the pot by an employer; never received as income.
    employer: float = 0.0


def _is_active(item: OtherIncome, year: int) -> bool:
    return (item.start_year is None or year >= item.start_year) and (item.end_year is None or year <= item.end_year)


def _contributions(item: OtherIncome, may_pay: bool, room: float) -> tuple[float, float]:
    """The person's and the employer's payments into the pot from this line."""
    if item.type != "earnings" or not may_pay:
        return 0.0, 0.0
    own = min(item.contribution_annual or 0.0, item.amount, room)
    return own, min(item.employer_contribution_annual or 0.0, room - own)


def other_income_in(
    items: Sequence[OtherIncome],
    year: int,
    age: int,
    *,
    retired: bool,
    insurance_on: Optional[Callable[[float], float]],
    accessed: bool,
) -> OtherIncomeYear:
    """The lines being received in ``year`` (``otherIncomeIn``).

    ``insurance_on`` is National Insurance on one job's pay, or ``None`` from
    State Pension age; rent and tax-free income never pay it. ``accessed`` says
    taxable money has been drawn from a pension, which lowers the allowance.
    """
    gross = taxable = insurance = contribution = employer = 0.0
    room = MONEY_PURCHASE_ANNUAL_ALLOWANCE_GBP if accessed else PENSION_ANNUAL_ALLOWANCE_GBP
    may_pay = retired and age < CONTRIBUTION_AGE_LIMIT
    for item in items:
        if not _is_active(item, year):
            continue
        own, theirs = _contributions(item, may_pay, room)
        room -= own + theirs
        gross += item.amount
        taxable += 0.0 if item.type == "tax_free" else item.amount - own
        if item.type == "earnings" and insurance_on is not None:
            insurance += insurance_on(item.amount)
        contribution += own
        employer += theirs
    return OtherIncomeYear(gross, taxable, insurance, contribution, employer)
