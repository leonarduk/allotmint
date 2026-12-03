"""The ``/pension/forecast`` page's calculations, for callers without a browser (#11563).

Each function mirrors one in ``frontend/src/utils`` (named in its docstring);
the page still computes these itself, so the two copies are held together by
``tests/data/pension_page_parity.json``, which both pytest and vitest assert.
Change a rule here and in the frontend together, then update that file.
"""

from __future__ import annotations

import datetime as dt
import math
import re
from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional, Sequence

from backend.common.pension_settings import ExpenseItem, LumpSum, PensionForecastSettings

# Starting values for inputs the owner has not changed (pensionDefaults.ts).
DEFAULT_DEATH_AGE = 90
DEFAULT_MONTHLY_SAVINGS = 250.0
DEFAULT_EMPLOYER_CONTRIBUTION = 150.0
DEFAULT_SAVINGS_PERCENT = 5.0
DEFAULT_EMPLOYER_PERCENT = 3.0
DEFAULT_MONTHLY_SPENDING = 2000.0
DEFAULT_PENSION_METHOD = "net_pay"

# UK figures that change every April (ukPensionFigures.ts).
UK_PENSION_FIGURES_TAX_YEAR = "2026/27"
PENSION_MONTHLY_ALLOWANCE_GBP = 60_000 / 12
FULL_NEW_STATE_PENSION_ANNUAL_GBP = 12_548.0

#: The page's "Investment growth" slider (PensionForecast.tsx).
CAREER_PATH_GROWTH_PCT = {"steady": 3.0, "balanced": 5.0, "accelerated": 7.0}
DEFAULT_CAREER_PATH = "balanced"

# Income tax and employee National Insurance, 2026/27, England, Wales and NI (takeHomePay.ts).
_PERSONAL_ALLOWANCE = 12_570
_ALLOWANCE_TAPER_FROM = 100_000
_BASIC_RATE_BAND = 37_700
_ADDITIONAL_RATE_FROM = 125_140
_BASIC_RATE = 0.2
_HIGHER_RATE = 0.4
_ADDITIONAL_RATE = 0.45
_NI_PRIMARY_THRESHOLD = 12_570
_NI_UPPER_LIMIT = 50_270
_NI_MAIN_RATE = 0.08
_NI_UPPER_RATE = 0.02
_SACRIFICE_NI_CAP_FROM_YEAR = 2029
_SACRIFICE_NI_CAP = 2_000

_ISA_TOKENS = frozenset({"isa", "lisa"})


def _pennies(value: float) -> float:
    """``Math.round(value * 100) / 100``: halves round up, unlike :func:`round`."""
    return math.floor(value * 100 + 0.5) / 100


def _or_default(value: Optional[float], default: float) -> float:
    return default if value is None else value


@dataclass(frozen=True)
class MonthlyContributions:
    own: float
    employer: float
    #: A percentage is chosen but there is no salary to take it from.
    needs_salary: bool
    #: A percentage came to more than the annual allowance leaves.
    capped: bool


def monthly_contributions(settings: PensionForecastSettings) -> MonthlyContributions:
    """What each side pays in a month (pensionContributions.ts ``monthlyContributions``)."""
    salary = settings.current_salary_annual

    def of_salary(percent: float) -> float:
        return _pennies((salary or 0.0) * percent / 100 / 12)

    own_percent = settings.savings_basis == "percent"
    employer_percent = settings.employer_basis == "percent"
    wanted_own = (
        of_salary(_or_default(settings.savings_percent, DEFAULT_SAVINGS_PERCENT))
        if own_percent
        else _or_default(settings.monthly_savings, DEFAULT_MONTHLY_SAVINGS)
    )
    wanted_employer = (
        of_salary(_or_default(settings.employer_percent, DEFAULT_EMPLOYER_PERCENT))
        if employer_percent
        else _or_default(settings.employer_contribution_monthly, DEFAULT_EMPLOYER_CONTRIBUTION)
    )
    own = min(float(wanted_own), PENSION_MONTHLY_ALLOWANCE_GBP)
    employer = min(float(wanted_employer), PENSION_MONTHLY_ALLOWANCE_GBP - own)
    return MonthlyContributions(
        own=own,
        employer=employer,
        needs_salary=salary is None and (own_percent or employer_percent),
        capped=(own_percent and own < wanted_own) or (employer_percent and employer < wanted_employer),
    )


def _expense_total(current: Optional[float], items: Optional[Sequence[ExpenseItem]]) -> Optional[float]:
    if not items:
        return current
    return _pennies(sum(item.amount / 12 if item.frequency == "yearly" else item.amount for item in items))


def monthly_expenses(settings: PensionForecastSettings) -> Optional[float]:
    """Current spending a month: the line items' total, else the single figure (expenses.ts)."""
    return _expense_total(settings.current_expenses_monthly, settings.expense_items)


def household_budget_source(own: PensionForecastSettings, partner: Optional[PensionForecastSettings]) -> str:
    """Whose saved budget the household shares: ``"own"`` or ``"partner"`` (expenses.ts ``householdBudget``)."""
    if partner is None:
        return "own"
    total = monthly_expenses(own)
    use_own = total is not None and (total > 0 or not monthly_expenses(partner))
    return "own" if use_own else "partner"


def is_adult_isa_account(account_type: str) -> bool:
    """An ISA the holder can draw on; a Junior ISA does not count (accountTypes.ts ``isAdultIsaAccount``)."""
    return bool(_ISA_TOKENS.intersection(re.split(r"[^a-z0-9]+", account_type.strip().lower())))


def isa_value_gbp(accounts: Iterable[Mapping[str, Any]]) -> float:
    """Today's value of the adult ISAs among portfolio accounts (isaSavings.ts)."""
    return float(
        sum(
            account.get("value_estimate_gbp") or 0.0
            for account in accounts
            if is_adult_isa_account(str(account.get("account_type", "")))
        )
    )


def _income_tax(taxable_pay: float, adjusted_net: float, extension: float) -> float:
    allowance = max(0.0, _PERSONAL_ALLOWANCE - max(0.0, adjusted_net - _ALLOWANCE_TAPER_FROM) / 2)
    taxable = max(0.0, taxable_pay - allowance)
    basic_top = _BASIC_RATE_BAND + extension
    higher_top = _ADDITIONAL_RATE_FROM + extension
    return (
        _BASIC_RATE * min(taxable, basic_top)
        + _HIGHER_RATE * max(0.0, min(taxable, higher_top) - basic_top)
        + _ADDITIONAL_RATE * max(0.0, taxable - higher_top)
    )


def _national_insurance(pay: float) -> float:
    return _NI_MAIN_RATE * max(0.0, min(pay, _NI_UPPER_LIMIT) - _NI_PRIMARY_THRESHOLD) + _NI_UPPER_RATE * max(
        0.0, pay - _NI_UPPER_LIMIT
    )


def take_home_pay(
    *, gross: float, contribution: float, method: str, pays_national_insurance: bool, year: int
) -> dict[str, float]:
    """A year's pay after the person's pension contribution, income tax and NI (takeHomePay.ts)."""
    contribution = min(contribution, gross)
    at_source = method == "relief_at_source"
    tax = _income_tax(
        gross if at_source else gross - contribution,
        gross - contribution,
        contribution if at_source else 0.0,
    )
    pension = contribution * (1 - _BASIC_RATE) if at_source else contribution
    niable = gross
    if method == "salary_sacrifice":
        still_charged = max(0.0, contribution - _SACRIFICE_NI_CAP) if year >= _SACRIFICE_NI_CAP_FROM_YEAR else 0.0
        niable = gross - contribution + still_charged
    insurance = _national_insurance(niable) if pays_national_insurance else 0.0
    return {
        "pension": pension,
        "income_tax": tax,
        "national_insurance": insurance,
        "take_home": gross - pension - tax - insurance,
    }


@dataclass(frozen=True)
class CashflowPerson:
    owner: str
    #: The person's ``/pension/forecast`` result.
    forecast: Mapping[str, Any]
    #: Their own pension contribution a year while working.
    contribution_annual: float = 0.0
    salary_gross: Optional[float] = None
    pension_method: str = DEFAULT_PENSION_METHOD
    lump_sums: Sequence[LumpSum] = ()


def retirement_date(dob: str, retirement_age: int) -> dt.date:
    """The date the person reaches their planned retirement age (pensionCashflow.ts ``retirementDate``)."""
    born = dt.date.fromisoformat(dob[:10])
    try:
        return born.replace(year=born.year + retirement_age)
    except ValueError:  # 29 February in a common year rolls on to 1 March, as JavaScript's Date does
        return dt.date(born.year + retirement_age, 3, 1)


def _salary_in(person: CashflowPerson, age: int, year: int) -> float:
    if person.salary_gross is None:
        return 0.0
    state_pension_age = person.forecast.get("state_pension_age")
    return take_home_pay(
        gross=person.salary_gross,
        contribution=person.contribution_annual,
        method=person.pension_method,
        pays_national_insurance=state_pension_age is None or age < state_pension_age,
        year=year,
    )["take_home"]


def _person_year(person: CashflowPerson, year: int, current_year: int) -> dict[str, Any]:
    forecast = person.forecast
    age = math.floor(forecast["current_age"]) + year - current_year
    entry = next((item for item in forecast["forecast"] if item["age"] == age), None)
    if entry is None:
        return {"owner": person.owner, "age": age, "income": 0.0, "status": "ended"}
    retired = age >= forecast["retirement_age"]
    salary = 0.0 if retired else _salary_in(person, age, year)
    # The forecast series holds state and DB pensions only; DC income starts at retirement.
    breakdown = forecast.get("retirement_income_breakdown") or {}
    drawdown = (breakdown.get("defined_contribution_annual") or 0.0) if retired else 0.0
    return {
        "owner": person.owner,
        "age": age,
        "income": salary + entry["income"] + drawdown,
        "status": "retired" if retired else "working",
    }


def _cashflow_year(
    people: Sequence[CashflowPerson],
    retirement_spending: float,
    year: int,
    current_year: int,
    current_spending: Optional[float],
) -> dict[str, Any]:
    entries = [_person_year(person, year, current_year) for person in people]
    total = sum(entry["income"] for entry in entries)
    lump_sum = sum(lump.amount for person in people for lump in person.lump_sums if lump.year == year)
    working = any(entry["status"] == "working" for entry in entries)
    spending = current_spending if working else retirement_spending
    salaries_known = all(
        entry["status"] != "working" or person.salary_gross is not None for entry, person in zip(entries, people)
    )
    return {
        "year": year,
        "people": entries,
        "total": total,
        "lump_sum": lump_sum,
        "spending": spending,
        "net": total + lump_sum - spending if spending is not None and salaries_known else None,
        "gap": None if working else total - retirement_spending,
    }


def build_cashflow(
    people: Sequence[CashflowPerson],
    retirement_spending: float,
    current_year: int,
    current_monthly: Optional[float] = None,
    starting_savings: float = 0.0,
) -> list[dict[str, Any]]:
    """Household cashflow by calendar year until the last plan ends (pensionCashflow.ts ``buildCashflow``).

    ``net`` is ``None`` while spending or a working person's salary is unknown;
    such a year only adds its lump sums to ``balance``.
    """
    last = max(
        (
            current_year + item["age"] - math.floor(person.forecast["current_age"])
            for person in people
            for item in person.forecast["forecast"]
        ),
        default=current_year - 1,
    )
    current_spending = None if current_monthly is None else current_monthly * 12
    rows: list[dict[str, Any]] = []
    balance = starting_savings
    for year in range(current_year, last + 1):
        row = _cashflow_year(people, retirement_spending, year, current_year, current_spending)
        balance += row["lump_sum"] if row["net"] is None else row["net"]
        rows.append({**row, "balance": balance})
    return rows


def income_milestones(rows: Sequence[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    """The first year everyone is retired, then each year the combined income changes (``incomeMilestones``)."""
    retired = [row for row in rows if all(entry["status"] == "retired" for entry in row["people"])]
    return [row for i, row in enumerate(retired) if i == 0 or row["total"] != retired[i - 1]["total"]]
