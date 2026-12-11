"""The ``/pension/forecast`` page's calculations, for callers without a browser (#11563).

Each function mirrors one in ``frontend/src/utils`` (named in its docstring);
the page still computes these itself, so the two copies are held together by
``tests/data/pension_page_parity.json``, which both pytest and vitest assert.
Change a rule here and in the frontend together, then update that file.
"""

from __future__ import annotations

import copy
import datetime as dt
import math
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping, Optional, Sequence

from backend.common.pension_settings import ExpenseItem, LumpSum, OtherIncome, PensionForecastSettings
from backend.common.tax_rules import CURRENT_RULES as _RULES
from backend.pension_page.other_income import other_income_in

# Starting values for inputs the owner has not changed (pensionDefaults.ts).
DEFAULT_DEATH_AGE = 90
DEFAULT_MONTHLY_SAVINGS = 250.0
DEFAULT_EMPLOYER_CONTRIBUTION = 150.0
DEFAULT_SAVINGS_PERCENT = 5.0
DEFAULT_EMPLOYER_PERCENT = 3.0
DEFAULT_MONTHLY_SPENDING = 2000.0
DEFAULT_PENSION_METHOD = "net_pay"

# UK figures that change every April (ukPensionFigures.ts), from the rules table.
UK_PENSION_FIGURES_TAX_YEAR = _RULES.tax_year
PENSION_MONTHLY_ALLOWANCE_GBP = _RULES.pension_annual_allowance_gbp.value / 12
FULL_NEW_STATE_PENSION_ANNUAL_GBP = float(_RULES.full_new_state_pension_annual_gbp.value)

#: The page's "Investment growth" slider (PensionForecast.tsx).
CAREER_PATH_GROWTH_PCT = {"steady": 3.0, "balanced": 5.0, "accelerated": 7.0}
DEFAULT_CAREER_PATH = "balanced"

# Income tax and employee National Insurance, England, Wales and NI (takeHomePay.ts).
_PERSONAL_ALLOWANCE = _RULES.personal_allowance_gbp.value
_ALLOWANCE_TAPER_FROM = _RULES.allowance_taper_from_gbp.value
_BASIC_RATE_BAND = _RULES.basic_rate_band_gbp.value
_ADDITIONAL_RATE_FROM = _RULES.additional_rate_from_gbp.value
_BASIC_RATE = _RULES.basic_rate.value
_HIGHER_RATE = _RULES.higher_rate.value
_ADDITIONAL_RATE = _RULES.additional_rate.value
_NI_PRIMARY_THRESHOLD = _RULES.ni_primary_threshold_gbp.value
_NI_UPPER_LIMIT = _RULES.ni_upper_limit_gbp.value
_NI_MAIN_RATE = _RULES.ni_main_rate.value
_NI_UPPER_RATE = _RULES.ni_upper_rate.value
_SACRIFICE_NI_CAP_FROM_YEAR = _RULES.sacrifice_ni_cap_from_year.value
_SACRIFICE_NI_CAP = _RULES.sacrifice_ni_cap_gbp.value

_ISA_TOKENS = frozenset({"isa", "lisa"})

#: Share of each draw from a person's own pot that is free of income tax, and the
#: most anyone can usually take tax-free in total (pensionPots.ts).
TAX_FREE_SHARE = _RULES.tax_free_share.value
LUMP_SUM_ALLOWANCE = float(_RULES.lump_sum_allowance_gbp.value)
#: From this age at death, whoever inherits a pot pays income tax on it.
INHERITED_TAXED_FROM_AGE = _RULES.inherited_taxed_from_age.value

# Inheritance tax (inheritanceTax.ts), from the rules table (#12097).
IHT_NIL_RATE_BAND = float(_RULES.iht_nil_rate_band_gbp.value)
IHT_RATE = _RULES.iht_rate.value
IHT_PENSIONS_IN_ESTATE_FROM_YEAR = int(_RULES.iht_pensions_in_estate_from_year.value)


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


def _expense_items_monthly(items: Sequence[ExpenseItem], year: int) -> float:
    """The lines being paid in ``year``, a month at a time (expenses.ts ``monthlyExpenses``)."""
    active = (
        item
        for item in items
        if (item.start_year is None or year >= item.start_year) and (item.end_year is None or year <= item.end_year)
    )
    return _pennies(sum(item.amount / 12 if item.frequency == "yearly" else item.amount for item in active))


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


def _income_tax_on_pay(gross: float, contribution: float, method: str, other: float) -> float:
    """Income tax on pay plus other income received the same year (takeHomePay.ts ``incomeTaxOnPay``)."""
    contribution = min(contribution, gross)
    at_source = method == "relief_at_source"
    return _income_tax(
        (gross if at_source else gross - contribution) + other,
        gross - contribution + other,
        contribution if at_source else 0.0,
    )


def pension_income_tax(*, gross: float, contribution: float, method: str, pension: float) -> float:
    """The extra income tax on pension income on top of pay, with no National Insurance (takeHomePay.ts)."""
    return _income_tax_on_pay(gross, contribution, method, pension) - _income_tax_on_pay(
        gross, contribution, method, 0.0
    )


def take_home_pay(
    *, gross: float, contribution: float, method: str, pays_national_insurance: bool, year: int
) -> dict[str, float]:
    """A year's pay after the person's pension contribution, income tax and NI (takeHomePay.ts)."""
    contribution = min(contribution, gross)
    at_source = method == "relief_at_source"
    tax = _income_tax_on_pay(gross, contribution, method, 0.0)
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
    other_income: Sequence[OtherIncome] = ()
    #: The defined benefit schemes behind the forecast, as saved (``DbPension``
    #: fields); only ``survivor_pct`` is read here (#12097).
    db_pensions: Sequence[Mapping[str, Any]] = ()


def survivor_pension(person: CashflowPerson) -> float:
    """A year of what ``person``'s schemes pay a surviving partner (pensionCashflow.ts ``survivorDbIncome``).

    Each scheme pays its ``survivor_pct`` of its yearly pension, in today's
    money, from the year the person's plan ends, whatever the scheme's normal
    retirement age: the share is used as entered. A scheme without one pays
    nothing on.
    """
    return sum(
        float(scheme.get("annual_income_gbp") or 0.0) * float(scheme.get("survivor_pct") or 0.0) / 100
        for scheme in person.db_pensions
    )


def retirement_date(dob: str, retirement_age: int) -> dt.date:
    """The date the person reaches their planned retirement age (pensionCashflow.ts ``retirementDate``)."""
    born = dt.date.fromisoformat(dob[:10])
    try:
        return born.replace(year=born.year + retirement_age)
    except ValueError:  # 29 February in a common year rolls on to 1 March, as JavaScript's Date does
        return dt.date(born.year + retirement_age, 3, 1)


def _year_window(year: int, today: Optional[dt.date]) -> dict[str, Any]:
    """The part of the calendar year still to come, and its share of the year (``yearWindow``)."""
    january = dt.date(year, 1, 1)
    year_end = dt.date(year + 1, 1, 1)
    start = dt.date(year, today.month, today.day) if today is not None and today.year == year else january
    days = (year_end - january).days
    return {"start": start, "end": year_end, "days": days, "share": (year_end - start).days / days}


def _share_from(window: Mapping[str, Any], start: dt.date) -> float:
    """The share of a year from ``start`` onwards, so a mid-year start pays a part year."""
    later = max(window["start"], start)
    days = (window["end"] - later).days
    return max(0.0, min(1.0, days / window["days"]))


def _person_timeline(person: CashflowPerson, year: int, current_year: int) -> dict[str, Any]:
    """Ages follow the forecast's timeline (pensionCashflow.ts ``timelineIn``).

    The forecast series holds state and defined benefit pensions only; a
    missing entry is past the plan and reported as ended.
    """
    forecast = person.forecast
    age = math.floor(forecast["current_age"]) + year - current_year
    entry = next((item for item in forecast["forecast"] if item["age"] == age), None)
    if entry is None:
        status = "ended"
    else:
        status = "retired" if age >= forecast["retirement_age"] else "working"
    return {
        "age": age,
        "status": status,
        "pension": 0.0 if entry is None else entry["income"],
        "state_pension": None if entry is None else entry.get("state_pension_income"),
        "defined_benefit": None if entry is None else entry.get("defined_benefit_income"),
    }


@dataclass
class Pot:
    """A pension pot as the cashflow runs it down (pensionPots.ts ``Pot``)."""

    owner: str
    holder: str
    balance: float
    #: Paid at the start of each year while the balance lasts.
    annual_draw: float
    #: What a pound left in the pot is worth a year later, above inflation.
    growth: float
    #: The owner's age when it passed on; ``None`` while they still hold it.
    passed_at_age: Optional[int] = None
    tax_free_used: float = 0.0
    empty: bool = False


def _real_growth(person: CashflowPerson) -> float:
    return (1 + (person.forecast.get("investment_growth_pct") or 0.0) / 100) / (
        1 + (person.forecast.get("inflation_pct") or 0.0) / 100
    )


def starting_pots(people: Sequence[CashflowPerson]) -> list[Pot]:
    """Each person's pot as the forecast projects it at their retirement (``startingPots``)."""
    pots = []
    for person in people:
        breakdown = person.forecast.get("retirement_income_breakdown") or {}
        pots.append(
            Pot(
                owner=person.owner,
                holder=person.owner,
                balance=person.forecast["projected_pot_gbp"],
                annual_draw=breakdown.get("defined_contribution_annual") or 0.0,
                growth=_real_growth(person),
            )
        )
    return pots


def tax_free_part(paid: float, already_taken: float = 0.0) -> float:
    """Tax-free cash in a draw of ``paid``, given how much of the allowance is used."""
    return min(paid * TAX_FREE_SHARE, max(0.0, LUMP_SUM_ALLOWANCE - already_taken))


def _taxable_part(pot: Pot, paid: float) -> float:
    if pot.passed_at_age is not None:
        return paid if pot.passed_at_age >= INHERITED_TAXED_FROM_AGE else 0.0
    tax_free = tax_free_part(paid, pot.tax_free_used)
    pot.tax_free_used += tax_free
    return paid - tax_free


def pass_on_pots(pots: list[Pot], people: Sequence[Mapping[str, Any]]) -> None:
    """Pots held by someone whose plan has ended go to the one still living (``passOnPots``).

    The household model has at most two people, so the first person whose plan
    has not ended is the survivor; with one person there is nobody to pass to.
    """
    survivor = next((person for person in people if person["status"] != "ended"), None)
    if survivor is None:
        return
    for pot in pots:
        holder = next((person for person in people if person["owner"] == pot.holder), None)
        if holder is None or holder["status"] != "ended":
            continue
        pot.holder = survivor["owner"]
        if pot.passed_at_age is None:
            pot.passed_at_age = int(holder["age"])


def draw_pots(
    pots: list[Pot],
    holder: str,
    retired: bool,
    need: Optional[float] = None,
    grow: bool = True,
    share: float = 1.0,
) -> dict[str, Any]:
    """One year's draw from the pots ``holder`` can draw, then growth (``drawPots``).

    ``need`` is the after-tax spending shortfall; when it is omitted the
    illustrative annuity draw is used. ``grow`` is false while the household
    shortfall is being topped up, so growth is applied once per year. ``share``
    is the part of the year still to come, so a table built mid-year draws and
    grows only that part (#11568).
    """
    result: dict[str, Any] = {"paid": 0.0, "taxable": 0.0, "pot_empty": False, "emptied": []}
    for pot in pots:
        if pot.holder != holder or (pot.passed_at_age is None and not retired):
            continue
        # An emptied pot stays empty: growth on a residual must not restart it,
        # but it is still one of this holder's empty pots.
        if pot.empty:
            result["pot_empty"] = True
            continue
        wanted = pot.annual_draw * share if need is None else max(need - result["paid"], 0.0)
        paid = min(wanted, pot.balance)
        if need is None:
            shortfall = pot.annual_draw - paid / share if share > 0 else 0.0
        else:
            shortfall = wanted - paid
        if share > 0 and shortfall > 0.005:
            pot.empty = True
            result["emptied"].append(pot.owner)
        result["paid"] += paid
        result["taxable"] += _taxable_part(pot, paid)
        result["pot_empty"] = result["pot_empty"] or pot.empty
        pot.balance = (pot.balance - paid) * (pot.growth**share if grow else 1.0)
    return result


def grow_pots(pots: list[Pot], share: float = 1.0) -> None:
    """Apply one year's real growth to every pot (``growPots``)."""
    for pot in pots:
        pot.balance *= pot.growth**share


def _pot_balance_for(pots: list[Pot], holder: str, retired: bool) -> float:
    return sum(
        max(pot.balance, 0.0)
        for pot in pots
        if pot.holder == holder and not pot.empty and (retired or pot.passed_at_age is not None)
    )


@dataclass(frozen=True)
class PayInput:
    """A working year's pay and the pension contribution taken from it (takeHomePay.ts ``PayInput``)."""

    gross: float
    contribution: float
    method: str
    pays_national_insurance: bool
    year: int


def _pay_in(person: CashflowPerson, at: Mapping[str, Any], year: int) -> tuple[PayInput, float]:
    """Pay while working, before any tax on pensions received alongside it (``payIn``)."""
    working = at["status"] == "working"
    state_pension_age = person.forecast.get("state_pension_age")
    pay = PayInput(
        gross=(person.salary_gross or 0.0) if working else 0.0,
        contribution=(person.contribution_annual or 0.0) if working else 0.0,
        method=person.pension_method,
        pays_national_insurance=state_pension_age is None or at["age"] < state_pension_age,
        year=year,
    )
    take_home = (
        take_home_pay(
            gross=pay.gross,
            contribution=pay.contribution,
            method=pay.method,
            pays_national_insurance=pay.pays_national_insurance,
            year=pay.year,
        )["take_home"]
        if working and person.salary_gross is not None
        else 0.0
    )
    return pay, take_home


def _state_pension_start(person: CashflowPerson) -> Optional[dt.date]:
    """The day the State Pension starts, when the API gives the legislated date."""
    value = person.forecast.get("state_pension_date")
    return None if not value else dt.date.fromisoformat(str(value)[:10])


def _pension_in(person: CashflowPerson, at: Mapping[str, Any], window: Mapping[str, Any]) -> float:
    """State Pension and defined benefit income in this row (``pensionIn``)."""
    state = at.get("state_pension")
    defined = at.get("defined_benefit")
    if state is not None or defined is not None:
        return (float(state or 0.0) + float(defined or 0.0)) * window["share"]
    annual = person.forecast.get("state_pension_annual") or 0.0
    in_series = at["age"] >= (person.forecast.get("state_pension_age") or math.inf)
    start = _state_pension_start(person)
    defined_income = max(float(at["pension"]) - (annual if in_series else 0.0), 0.0)
    if start is None:
        state_income = (annual if in_series else 0.0) * window["share"]
    else:
        state_income = annual * _share_from(window, start)
    return defined_income * window["share"] + state_income


def _year_base(
    person: CashflowPerson, at: Mapping[str, Any], year: int, window: Mapping[str, Any], accessed: bool
) -> dict[str, Any]:
    pay, take_home = _pay_in(person, at, year)
    other = other_income_in(
        person.other_income,
        year,
        at["age"],
        retired=at["status"] == "retired",
        insurance_on=_national_insurance if pay.pays_national_insurance else None,
        accessed=accessed,
    )
    return {
        "other": other,
        "person": person,
        "age": at["age"],
        "status": at["status"],
        "pay": pay,
        "take_home": take_home,
        "pension": _pension_in(person, at, window),
        # Tax the part of a year at the whole year's rate, so its row stays in
        # proportion to the year it belongs to (#11568).
        "whole": 1 / window["share"] if window["share"] > 0 else 0.0,
        "share": window["share"],
    }


def _pay_survivor_pensions(bases: Sequence[dict[str, Any]], share: float) -> None:
    """Add what ended plans' schemes pay on to the survivor's taxable pension (``paySurvivorPensions``).

    As with the pots, the first person whose plan has not ended is the survivor,
    whether still working or retired: a scheme pays from the member's death, and
    a working survivor's share is taxed on top of their pay.
    """
    survivor = next((base for base in bases if base["status"] != "ended"), None)
    if survivor is None:
        return
    paid = sum(survivor_pension(base["person"]) for base in bases if base["status"] == "ended") * share
    if paid > 0:
        survivor["pension"] += paid
        survivor["survivor_pension"] = paid


def _empty_draw() -> dict[str, Any]:
    return {"paid": 0.0, "taxable": 0.0, "pot_empty": False, "emptied": []}


def _merge_draw(left: dict[str, Any], right: dict[str, Any]) -> dict[str, Any]:
    return {
        "paid": left["paid"] + right["paid"],
        "taxable": left["taxable"] + right["taxable"],
        "pot_empty": left["pot_empty"] or right["pot_empty"],
        "emptied": [*left["emptied"], *right["emptied"]],
    }


def _person_entry(base: Mapping[str, Any], draw: Mapping[str, Any], pots: list[Pot]) -> dict[str, Any]:
    person, age, status = base["person"], base["age"], base["status"]
    if status == "ended":
        return {
            "owner": person.owner,
            "age": age,
            "income": 0.0,
            "tax": 0.0,
            "status": status,
            "pot_empty": False,
        }
    pay, other = base["pay"], base["other"]
    other_net = (other.gross - other.national_insurance - other.contribution) * base["share"]
    tax = (
        pension_income_tax(
            gross=pay.gross,
            contribution=pay.contribution,
            method=pay.method,
            pension=(base["pension"] + draw["taxable"]) * base["whole"] + other.taxable,
        )
        * base["share"]
    )
    entry = {
        "owner": person.owner,
        "age": age,
        "income": base["take_home"] * base["share"] + other_net + base["pension"] + draw["paid"] - tax,
        "tax": tax,
        "status": status,
        "pot_empty": draw["pot_empty"] or any(pot.holder == person.owner and pot.empty for pot in pots),
        **({"other_income": other.gross * base["share"]} if other.gross else {}),
    }
    if "survivor_pension" in base:
        # Before tax, and already part of ``income``.
        entry["survivor_pension"] = base["survivor_pension"]
    return entry


def _spending_in(
    entries: Sequence[Mapping[str, Any]],
    retirement_spending: float,
    current_spending: Optional[float],
    window_share: float,
    current_items: Optional[Sequence[ExpenseItem]] = None,
    year: Optional[int] = None,
) -> tuple[bool, Optional[float]]:
    """What the household spends this year: two thirds once a plan has ended (``spendingIn``).

    A budget kept as line items is the household's spending in every year,
    retirement included, so a mortgage stops when the mortgage does rather than
    the whole budget giving way to one retirement figure.
    """
    working = any(entry["status"] == "working" for entry in entries)
    survivor = any(entry["status"] == "ended" for entry in entries) and any(
        entry["status"] != "ended" for entry in entries
    )
    if current_items and year is not None:
        # The page rounds the month before scaling it to a year, so match that.
        full: Optional[float] = _expense_items_monthly(current_items, year) * 12
    else:
        full = current_spending if working else retirement_spending
    share = 2 / 3 if survivor else 1
    return survivor, None if full is None else full * share * window_share


def _cashflow_year(household: "_Household", year: int, savings_available: float) -> dict[str, Any]:
    people, pots, current_year = household.people, household.pots, household.current_year
    window = _year_window(year, household.today)
    timelines = [_person_timeline(person, year, current_year) for person in people]
    pass_on_pots(pots, [{"owner": person.owner, **timeline} for person, timeline in zip(people, timelines)])
    statuses = [timeline["status"] for timeline in timelines]
    lump_sum = sum(lump.amount for person in people for lump in person.lump_sums if lump.year == year)
    survivor, spending = _spending_in(
        [{"status": status} for status in statuses],
        household.retirement_spending,
        household.current_spending,
        window["share"],
        household.current_items,
        year,
    )
    bases = [
        _year_base(person, timeline, year, window, person.owner in household.accessed)
        for person, timeline in zip(people, timelines)
    ]
    _pay_survivor_pensions(bases, window["share"])
    draws = [_empty_draw() for _ in bases]
    salaries_known = all(base["status"] != "working" or base["person"].salary_gross is not None for base in bases)
    known = spending is not None and salaries_known
    savings_used = 0.0
    if spending is None:
        for i, base in enumerate(bases):
            if base["status"] == "ended":
                continue
            draws[i] = draw_pots(
                pots,
                base["person"].owner,
                base["status"] == "retired",
                share=window["share"],
            )
        entries = [_person_entry(base, draws[i], pots) for i, base in enumerate(bases)]
    else:
        entries = [_person_entry(base, draws[i], pots) for i, base in enumerate(bases)]
        if known:
            # Savings pay the spending gap first; a lump sum received this
            # year reduces the gap before savings are touched. Only the rest
            # is drawn from the pots.
            guaranteed = sum(entry["income"] for entry in entries)
            available = max(savings_available, 0.0)
            savings_used = min(max(spending - guaranteed - lump_sum, 0.0), available)
        for _pass in range(20):
            capacities = [
                (
                    0.0
                    if base["status"] == "ended"
                    else _pot_balance_for(pots, base["person"].owner, base["status"] == "retired")
                )
                for base in bases
            ]
            capacity = sum(capacities)
            entries = [_person_entry(base, draws[i], pots) for i, base in enumerate(bases)]
            total = sum(entry["income"] for entry in entries)
            gap = spending - (total + lump_sum + savings_used)
            if gap <= 0.005 or capacity <= 0:
                break
            for i, base in enumerate(bases):
                if capacities[i] <= 0:
                    continue
                more = draw_pots(
                    pots,
                    base["person"].owner,
                    base["status"] == "retired",
                    gap * capacities[i] / capacity,
                    False,
                    window["share"],
                )
                draws[i] = _merge_draw(draws[i], more)
        entries = [_person_entry(base, draws[i], pots) for i, base in enumerate(bases)]
        retired = {base["person"].owner for base in bases if base["status"] == "retired"}
        grow_pots(
            [pot for pot in pots if pot.passed_at_age is not None or pot.holder in retired],
            window["share"],
        )
    pot_contributions = _pay_into_pots(pots, bases, window["share"])
    household.accessed.update(base["person"].owner for base, draw in zip(bases, draws) if draw["taxable"] > 0)
    total = sum(entry["income"] for entry in entries)
    other_income = sum(entry.get("other_income", 0.0) for entry in entries)
    stopped = any(status != "working" for status in statuses)
    return {
        "year": year,
        "people": entries,
        "total": total,
        "lump_sum": lump_sum,
        "spending": spending,
        "pension_pot": sum(max(_shown_balance(pot, people, statuses, year), 0.0) for pot in pots),
        "survivor": survivor,
        "emptied": [owner for draw in draws for owner in draw["emptied"]],
        "savings_used": savings_used,
        "net": total + lump_sum - spending if known else None,
        "gap": total - spending if stopped and known else None,
        # Absent when there is none, so a plan without other income is unchanged.
        **({"other_income": other_income} if other_income else {}),
        **({"pot_contributions": pot_contributions} if pot_contributions else {}),
    }


def _pay_into_pots(pots: list[Pot], bases: Sequence[Mapping[str, Any]], share: float) -> float:
    """Pay contributions from earnings into each person's own pot, after its draws and growth.

    A pot that had run out can be drawn again (``payIntoPots``).
    """
    paid = 0.0
    for base in bases:
        amount = (base["other"].contribution + base["other"].employer) * share
        owner = base["person"].owner
        pot = next((p for p in pots if p.owner == owner and p.passed_at_age is None), None)
        if pot is None or amount <= 0:
            continue
        pot.balance = max(pot.balance, 0.0) + amount
        pot.empty = False
        paid += amount
    return paid


def _shown_balance(pot: Pot, people: Sequence[CashflowPerson], statuses: Sequence[str], year: int) -> float:
    """A pot as the page shows it at the year end (pensionCashflow.ts ``workingBalance``).

    A working person's own pot follows the forecast's ``pot_path`` towards its
    retirement value; any other pot shows its own balance.
    """
    at = next((i for i, person in enumerate(people) if person.owner == pot.owner), None)
    if at is None or statuses[at] != "working" or pot.passed_at_age is not None:
        return pot.balance
    entry = next((item for item in people[at].forecast.get("pot_path") or [] if item["year"] == year), None)
    return pot.balance if entry is None else float(entry["pot_gbp"])


def estate_estimate(year: int, pension_pot: float, balance: Optional[float], people: int) -> Optional[dict[str, float]]:
    """The estate and estimated inheritance tax at a year end (inheritanceTax.ts ``estateEstimate``).

    What would be left if the last person in the plan died then: the savings
    balance, plus the pension pots from April 2027. One nil-rate band for each
    person, as a couple's first death leaves everything to the other. ``None``
    when the savings balance is unknown. An estimate, not anyone's liability.
    """
    if balance is None:
        return None
    pensions = max(pension_pot, 0.0) if year >= IHT_PENSIONS_IN_ESTATE_FROM_YEAR else 0.0
    savings = max(balance, 0.0)
    estate = pensions + savings
    allowance = IHT_NIL_RATE_BAND * max(people, 1)
    return {
        "year": year,
        "pensions": pensions,
        "savings": savings,
        "estate": estate,
        "allowance": allowance,
        "tax": max(estate - allowance, 0.0) * IHT_RATE,
    }


@dataclass
class _Household:
    people: Sequence[CashflowPerson]
    retirement_spending: float
    current_spending: Optional[float]
    current_year: int
    pots: list[Pot]
    today: Optional[dt.date] = None
    #: The budget's lines, which set spending in every year when there are any.
    current_items: Optional[Sequence[ExpenseItem]] = None
    #: Who has drawn taxable money from a pension, which lowers their allowance.
    accessed: set[str] = field(default_factory=set)


def _cashflow_year_with_allowance(household: _Household, year: int, savings_available: float) -> dict[str, Any]:
    """One year, run again when it is the first in which someone draws taxable pension money.

    Contributions from earnings that year then already come under the money
    purchase annual allowance (``cashflowYearWithAllowance``).
    """
    pays_in = any(
        item.contribution_annual or item.employer_contribution_annual
        for person in household.people
        for item in person.other_income
    )
    if not pays_in:
        return _cashflow_year(household, year, savings_available)
    # The year's draws mutate the pots, so they are put back. ``accessed`` is
    # deliberately kept: the second run needs it. The backend has no annuities
    # to restore (the page's annuity purchases are not modelled here).
    pots = copy.deepcopy(household.pots)
    known = len(household.accessed)
    row = _cashflow_year(household, year, savings_available)
    if len(household.accessed) == known:
        return row
    household.pots = pots
    return _cashflow_year(household, year, savings_available)


def _savings_growth_factor(people: Sequence[CashflowPerson], pct: Optional[float]) -> float:
    """What a pound of savings is worth a year later (``savingsGrowthFactor``).

    With no rate it keeps its value in the forecast's price basis; a chosen rate
    is before inflation, like the pension growth rate (#12057).
    """
    if pct is None:
        return 1.0
    inflation = people[0].forecast.get("inflation_pct") if people else None
    return (1 + pct / 100) / (1 + (inflation or 0.0) / 100)


def build_cashflow(
    people: Sequence[CashflowPerson],
    retirement_spending: float,
    current_year: int,
    current_monthly: Optional[float] = None,
    starting_savings: float = 0.0,
    today: Optional[dt.date] = None,
    current_items: Optional[Sequence[ExpenseItem]] = None,
    savings_growth_pct: Optional[float] = None,
) -> list[dict[str, Any]]:
    """Household cashflow by calendar year until the last plan ends (pensionCashflow.ts ``buildCashflow``).

    ``net`` is ``None`` while spending or a working person's salary is unknown;
    ``balance`` is ``None`` from the first such year, as on the page. Savings
    cover the spending gap first, then pots are run down as they are drawn,
    after income tax. ``today`` limits the current
    year to the part of it still to come, so a mid-year run matches the page
    (#11568). ``savings_growth_pct`` grows the savings left after each year;
    omitted, they keep their value, and a balance below zero does not grow.
    ``pension_pot`` is the pots as the page shows them at the year end, and
    ``estate`` the estimated estate and inheritance tax then
    (:func:`estate_estimate`, #12097).
    """
    last = max(
        (
            current_year + item["age"] - math.floor(person.forecast["current_age"])
            for person in people
            for item in person.forecast["forecast"]
        ),
        default=current_year - 1,
    )
    household = _Household(
        people=people,
        retirement_spending=retirement_spending,
        current_spending=None if current_monthly is None else current_monthly * 12,
        current_year=current_year,
        pots=starting_pots(people),
        today=today,
        current_items=current_items,
    )
    rows: list[dict[str, Any]] = []
    factor = _savings_growth_factor(people, savings_growth_pct)
    balance: Optional[float] = starting_savings
    for year in range(current_year, last + 1):
        row = _cashflow_year_with_allowance(household, year, max(balance or 0.0, 0.0))
        balance = None if balance is None or row["net"] is None else balance + row["net"]
        if balance is not None and balance > 0:
            balance *= factor ** _year_window(year, today)["share"]
        estate = estate_estimate(year, row["pension_pot"], balance, len(people))
        rows.append({**row, "balance": balance, "estate": estate})
    return rows


def _savings_covered(row: Mapping[str, Any]) -> float:
    """Savings that paid part of the year's income shortfall (``savingsCovered``)."""
    gap = row["gap"]
    if gap is None or gap >= 0:
        return 0.0
    return min(row["savings_used"], -gap)


def _situation(row: Mapping[str, Any]) -> tuple[Any, ...]:
    return (
        *[entry["status"] for entry in row["people"]],
        math.floor(row["total"] + 0.5),
        row["spending"],
        None if row["gap"] is None else row["gap"] >= 0,
        math.floor(_savings_covered(row) + 0.5),
    )


def income_milestones(rows: Sequence[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    """The first year anyone stops working, then each later year whose situation changes (``incomeMilestones``)."""
    stopped = [row for row in rows if any(entry["status"] != "working" for entry in row["people"])]
    return [row for i, row in enumerate(stopped) if i == 0 or _situation(row) != _situation(stopped[i - 1])]
