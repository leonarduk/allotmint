from __future__ import annotations

"""
DB Pension utilities for AllotMint.

Given:
  - annual_income_gbp         # current statement £/yr
  - normal_retirement_age     # when income starts
  - current_age               # derived from person DOB (may be None)
  - assumed_cpi_pct           # annual inflation uplift to start
  - annuity_multiple          # simple capitalisation multiple (default 20x)

Returns dict with fields used in API response.
"""

import calendar
import datetime as dt
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.common.account_identity import is_closed

DEFAULT_ANNUITY_MULTIPLE = 20  # crude capitalisation proxy
#: Inflation the pension forecast page uses to state the pot in today's money
#: (the retirement readiness default is the same).
DEFAULT_INFLATION_PCT = 2.0

#: Earliest age a defined contribution pension can normally be drawn: the
#: Normal Minimum Pension Age.
#: https://www.gov.uk/government/publications/increasing-normal-minimum-pension-age/increasing-normal-minimum-pension-age
MINIMUM_PENSION_AGE = 55
#: From this date the minimum rises to :data:`MINIMUM_PENSION_AGE_FROM_2028`.
MINIMUM_PENSION_AGE_RISE_DATE = dt.date(2028, 4, 6)
MINIMUM_PENSION_AGE_FROM_2028 = 57

# Lower-case account_type tokens that mark a defined contribution pension whose
# value belongs in the pension pot.  Matched against the slug split on
# non-alphanumerics, so "sipp", "kz:sipp", "workplace-sipp" and
# "personal-pension" all count while an unrelated slug such as "visa" does not
# (#11572). The frontend mirrors this in `frontend/src/utils/accountTypes.ts`.
DEFINED_CONTRIBUTION_ACCOUNT_TOKENS = frozenset({"sipp", "ssas", "pension"})

#: Phrases and tokens that mark a defined benefit scheme. Its value is an income
#: promise rather than a pot, so it must never be added to the pot (#11572).
DEFINED_BENEFIT_ACCOUNT_MARKERS = ("defined-benefit", "defined benefit", "final-salary", "final salary")
DEFINED_BENEFIT_ACCOUNT_TOKENS = frozenset({"db"})


@dataclass(frozen=True)
class StatePensionBand:
    """A transitional State Pension age band from the gov.uk timetable.

    The Pensions Act 2014 band states an age in months for each month of birth;
    the Pensions Act 2007 band states a fixed date instead.  Both are modelled
    here because a whole-year age of 67 or 68 starts those people up to a year
    late (#11571).
    """

    first_dob: dt.date
    last_dob: dt.date
    #: Age in months at ``first_dob``; each later month of birth adds ``step_months``.
    first_age_months: int
    step_months: int
    #: Set where the statute fixes the dates instead of an age.
    first_date: Optional[dt.date] = None


#: gov.uk state pension age timetable, tables 3 (men and women alike), 4 and 5.
#: https://www.gov.uk/government/publications/state-pension-age-timetable/state-pension-age-timetable
STATE_PENSION_TRANSITIONS: tuple[StatePensionBand, ...] = (
    # Born 6 Dec 1953 to 5 Oct 1954: fixed dates, 6 Mar 2019 to 6 Sep 2020.
    StatePensionBand(dt.date(1953, 12, 6), dt.date(1954, 10, 5), 65 * 12 + 3, 2, dt.date(2019, 3, 6)),
    # Born 6 Apr 1960 to 5 Mar 1961: 66 years 1 month to 66 years 11 months.
    StatePensionBand(dt.date(1960, 4, 6), dt.date(1961, 3, 5), 66 * 12 + 1, 1),
    # Born 6 Apr 1977 to 5 Apr 1978: fixed dates, 6 May 2044 to 6 Mar 2046.
    StatePensionBand(dt.date(1977, 4, 6), dt.date(1978, 4, 5), 67 * 12 + 1, 2, dt.date(2044, 5, 6)),
)


def _account_tokens(account_type: str) -> set[str]:
    """The lower-case words of an ``account_type`` slug, split on punctuation."""
    return {token for token in re.split(r"[^a-z0-9]+", (account_type or "").strip().lower()) if token}


def is_defined_benefit_account(account_type: str) -> bool:
    """True when ``account_type`` names a defined benefit scheme rather than a pot."""
    lowered = (account_type or "").strip().lower()
    if any(marker in lowered for marker in DEFINED_BENEFIT_ACCOUNT_MARKERS):
        return True
    return bool(_account_tokens(lowered) & DEFINED_BENEFIT_ACCOUNT_TOKENS)


def is_defined_contribution_account(account_type: str) -> bool:
    """True when ``account_type`` is a defined contribution pension whose value is pot money.

    The single classifier behind :func:`dc_pension_pot_gbp`, so an account is
    counted in exactly one place and a defined benefit scheme is never added to
    a pot (#11572).

    Contract (callers such as allotmint-pro's ``is_pension_account`` rely on it):

    * Case-insensitive: the input is stripped and lower-cased before matching, so
      ``"sipp"``, ``"SIPP"`` and ``"kz:sipp"`` are all True.
    * Matches whole tokens of the slug split on non-alphanumerics (``sipp``,
      ``ssas``, ``pension``), not substrings, so ``"visa"`` is False.
    * A defined benefit scheme wins: ``"db-pension"`` and ``"final-salary pension"``
      are False (see :func:`is_defined_benefit_account`).
    * ``""``, whitespace-only and ``None`` return False and never raise, so callers
      need no empty-input guard of their own.
    """
    if is_defined_benefit_account(account_type):
        return False
    return bool(_account_tokens(account_type) & DEFINED_CONTRIBUTION_ACCOUNT_TOKENS)


def _parse_dob(dob: str) -> dt.date:
    """Parse a ``YYYY-MM-DD`` date of birth, raising ``ValueError`` for anything else."""
    try:
        return dt.date.fromisoformat(dob)
    except ValueError as exc:
        raise ValueError("Invalid dob") from exc


def _add_months(day: dt.date, months: int) -> dt.date:
    """``day`` moved on by whole months, clamped to the end of the shorter month."""
    index = day.month - 1 + months
    year, month = day.year + index // 12, index % 12 + 1
    return dt.date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def _whole_months(start: dt.date, end: dt.date) -> int:
    """Whole months completed from ``start`` to ``end``."""
    months = (end.year - start.year) * 12 + end.month - start.month
    if end.day < start.day:
        months -= 1
    return max(months, 0)


def months_between(start: dt.date, end: dt.date) -> float:
    """Whole and fractional months from ``start`` to ``end``.

    Zero when ``end`` is not later than ``start``, so callers can treat the
    result as "time left to save" without guarding for a date in the past.
    """
    if end <= start:
        return 0.0
    months = _whole_months(start, end)
    anchor = _add_months(start, months)
    following = _add_months(start, months + 1)
    return months + (end - anchor).days / (following - anchor).days


def _transition_offset(birth: dt.date, first_dob: dt.date) -> int:
    """Whole months of birth after a band opened; the 1st to 5th belong to the month before."""
    months = (birth.year - first_dob.year) * 12 + birth.month - first_dob.month
    if birth.day < first_dob.day:
        months -= 1
    return max(months, 0)


def _band_for(birth: dt.date) -> Optional[StatePensionBand]:
    """The transitional band ``birth`` falls in, if any."""
    for band in STATE_PENSION_TRANSITIONS:
        if band.first_dob <= birth <= band.last_dob:
            return band
    return None


def _band_date(band: StatePensionBand, birth: dt.date) -> dt.date:
    """The legislated State Pension date for a birth inside a transitional band."""
    offset = _transition_offset(birth, band.first_dob)
    if band.first_date is not None:
        return _add_months(band.first_date, band.step_months * offset)
    return _add_months(birth, band.first_age_months + band.step_months * offset)


def _standard_age_months(birth: dt.date) -> int:
    """The whole band a date of birth outside a transition falls in, in months."""
    if birth < dt.date(1954, 10, 6):
        return 65 * 12
    if birth < dt.date(1960, 4, 6):
        return 66 * 12
    if birth < dt.date(1977, 4, 6):
        return 67 * 12
    return 68 * 12


def state_pension_date(dob: str) -> dt.date:
    """The day the State Pension starts for this date of birth.

    Exact for the transitional bands, where the timetable starts everyone born
    in the same month band on the same day or at the same age in months.
    """
    birth = _parse_dob(dob)
    band = _band_for(birth)
    if band is not None:
        return _band_date(band, birth)
    return _add_months(birth, _standard_age_months(birth))


def state_pension_age_months(dob: str) -> int:
    """UK State Pension age in whole months, so the transitional bands fit (#11571).

    Historic gender differences are ignored, as before: born before 6 October
    1954 gives 65, before 6 April 1960 gives 66, before 6 April 1977 gives 67
    and everything later gives 68, apart from the bands in
    :data:`STATE_PENSION_TRANSITIONS`. The first of those covers the last of
    the rise from 65 to 66.
    """
    birth = _parse_dob(dob)
    band = _band_for(birth)
    if band is None:
        return _standard_age_months(birth)
    return _whole_months(birth, _band_date(band, birth))


def _default_state_start(dob: str, state_start_age: int) -> dt.date:
    """The State Pension date when the caller gives only a whole-year age.

    A whole-year age is up to a year early inside a transitional band, so the
    legislated date wins there (#11571); everywhere else it is the birthday at
    ``state_start_age``.
    """
    birth = _parse_dob(dob)
    band = _band_for(birth)
    if band is not None:
        return _band_date(band, birth)
    return _birthday_in(birth, birth.year + state_start_age)


def retirement_date(dob: str, age: int) -> dt.date:
    """The day ``dob`` reaches ``age``; 29 February falls on 1 March in other years."""
    birth = _parse_dob(dob)
    return _birthday_in(birth, birth.year + age)


def state_pension_age_uk(dob: str) -> int:
    """Return UK state pension age in years for a given date of birth.

    The whole years of :func:`state_pension_age_months`; callers that need the
    transitional bands should use that or :func:`state_pension_date` instead.
    """
    return state_pension_age_months(dob) // 12


def _access_age(birth: dt.date) -> int:
    """The Normal Minimum Pension Age in force on the day ``birth`` turns 55."""
    early = _birthday_in(birth, birth.year + MINIMUM_PENSION_AGE)
    return MINIMUM_PENSION_AGE if early < MINIMUM_PENSION_AGE_RISE_DATE else MINIMUM_PENSION_AGE_FROM_2028


def pension_access_age(dob: str) -> int:
    """The age this date of birth can normally draw a defined contribution pension.

    55 for anyone who reaches 55 before 6 April 2028 and 57 from then. A
    protected pension age, held by some schemes, can allow an earlier draw,
    which is why any limit built on this is worded as a normal minimum (#11570).
    """
    return _access_age(_parse_dob(dob))


def pension_access_date(dob: str) -> dt.date:
    """The day :func:`pension_access_age` is reached."""
    birth = _parse_dob(dob)
    return _birthday_in(birth, birth.year + _access_age(birth))


def _birthday_in(dob: dt.date, year: int) -> dt.date:
    """Return the birthday of ``dob`` in ``year``; 29 Feb falls on 1 Mar in non-leap years."""
    try:
        return dob.replace(year=year)
    except ValueError:
        return dt.date(year, 3, 1)


def _age_from_dob(dob_str: Optional[str], today: Optional[dt.date] = None) -> Optional[float]:
    """Convert a YYYY-MM-DD string to age in years.

    The whole part is the calendar age, so ``int()`` of the result is exact
    on and around birthdays (``days / 365.25`` was a day late, #9546). The
    fractional part is the share of the current birthday-to-birthday year
    that has elapsed.
    """
    if not dob_str:
        return None
    today = today or dt.date.today()
    try:
        dob = dt.date.fromisoformat(dob_str)
    except ValueError:
        return None
    years = today.year - dob.year
    if today < _birthday_in(dob, today.year):
        years -= 1
    last_birthday = _birthday_in(dob, dob.year + years)
    next_birthday = _birthday_in(dob, dob.year + years + 1)
    elapsed = (today - last_birthday).days / (next_birthday - last_birthday).days
    return years + elapsed


def state_pension_age(dob_str: Optional[str]) -> Optional[int]:
    """Return the whole-year UK state pension age, or ``None`` for a date it can't read.

    Shared with :func:`state_pension_age_uk` so the two can't drift (#11571),
    with the floor of 66 that this older entry point has always reported for
    the 1950s and earlier cohorts.  Transitional cohorts therefore report the
    age they reach before their State Pension date, not a year later.
    """

    if not dob_str:
        return None
    try:
        return max(state_pension_age_uk(dob_str), 66)
    except ValueError:
        return None


def price_basis(inflation_pct: float) -> str:
    """Which prices a forecast states its figures in: today's money or nominal."""
    return "today" if inflation_pct else "nominal"


def estimate_db_pension_value(
    *,
    annual_income_gbp: float,
    normal_retirement_age: int,
    current_age: Optional[float],
    assumed_cpi_pct: float = 2.5,
    annuity_multiple: float = DEFAULT_ANNUITY_MULTIPLE,
    today: Optional[dt.date] = None,
) -> Dict[str, Any]:
    """
    Estimate inflation-adjusted start income and a capital-equivalent value.

    NOTE: This is NOT advice; it's a modelling placeholder.
    """
    today = today or dt.date.today()

    if current_age is None:
        years_to_start = None
        income_at_start = annual_income_gbp  # unknown growth
    else:
        years_to_start = max(0.0, normal_retirement_age - current_age)
        if years_to_start > 0:
            growth = (1 + assumed_cpi_pct / 100.0) ** years_to_start
            income_at_start = annual_income_gbp * growth
        else:
            income_at_start = annual_income_gbp

    est_capital = income_at_start * annuity_multiple

    return {
        "today": today.isoformat(),
        "annual_income_now_gbp": annual_income_gbp,
        "current_age_years": current_age,
        "years_to_start": years_to_start,
        "income_at_start_gbp": income_at_start,
        "annuity_multiple_used": annuity_multiple,
        "est_capital_value_gbp": est_capital,
    }


def _projected_pot(
    initial_pot: float,
    contribution_annual: float,
    growth_factor: float,
    months: float,
    contribution_months: float,
    inflation_factor: float = 1.0,
) -> float:
    """Pot after ``months``, with contributions paid for the first ``contribution_months``.

    ``contribution_annual`` is a today's-money figure that rises with
    ``inflation_factor`` a year, so a contribution keeps its buying power like
    the State Pension, defined benefit and spending inputs do. At the default
    factor of 1 it is a flat nominal amount.

    Growth compounds monthly and only over the months left, so the pot no
    longer steps by a whole year's growth and contributions on a birthday
    whatever day the forecast is run (#11568).
    """
    if months <= 0:
        return float(initial_pot)
    monthly_growth = growth_factor ** (1.0 / 12.0)
    monthly_index = inflation_factor ** (1.0 / 12.0)
    monthly_contribution = contribution_annual / 12.0
    funded = max(min(months, contribution_months), 0.0)
    whole = int(funded)
    pot = float(initial_pot)
    for month in range(whole):
        pot = (pot + monthly_contribution * monthly_index**month) * monthly_growth
    return pot * monthly_growth ** (months - whole)


def _state_income(state_income: float, first_day: dt.date, start: dt.date, end: dt.date) -> float:
    """The State Pension paid in the birthday year running ``start`` to ``end``.

    Pro-rated when the pension date falls inside the year, which is what the
    transitional cohorts get (#11571).
    """
    span = (end - start).days
    if not span or state_income <= 0:
        return 0.0
    paid = max((end - max(first_day, start)).days, 0)
    return state_income * min(paid / span, 1.0)


def _db_income(pensions: list[Dict[str, float]], age: int, default_start_age: int) -> float:
    """Defined benefit income in payment at whole age ``age``."""
    total = 0.0
    for pension in pensions:
        try:
            if age >= int(pension.get("normal_retirement_age", default_start_age)):
                total += float(pension.get("annual_income_gbp", 0.0))
        except (TypeError, ValueError):
            continue
    return total


@dataclass(frozen=True)
class _Plan:
    """The dated facts a forecast needs to place every row in time."""

    birth: dt.date
    today: dt.date
    start_age: int
    death_age: int
    retirement_age: int
    initial_pot: float
    contribution_annual: float
    growth_factor: float
    inflation_factor: float
    annuity_multiple: float
    months_to_retirement: float
    #: No defined contribution pension can be drawn before this day (#11570).
    pension_access_date: dt.date
    #: The age drawdown starts: ``retirement_age``, or the access age when the
    #: plan retires earlier and bridges the gap from other savings (#11608).
    drawdown_age: int
    months_to_drawdown: float


def _drawdown(
    plan: _Plan,
    pot: float,
    first_age: int,
    guaranteed_income: Optional[Dict[int, float]],
    desired: Optional[float],
) -> Dict[int, float]:
    """Today's-money draws from ``pot`` (already in today's money) from ``first_age`` until it is empty.

    The single drawdown rule behind both the forecast rows and the earliest
    affordable age, so the headline and the rows cannot drift apart (#11594).
    """
    annual = pot / plan.annuity_multiple if plan.annuity_multiple else 0.0
    real_growth = plan.growth_factor / plan.inflation_factor
    income: Dict[int, float] = {}
    for age in range(max(first_age, plan.start_age), plan.death_age):
        if pot <= 0:
            break
        if desired is None:
            draw = min(annual, pot)
        else:
            guaranteed = (guaranteed_income or {}).get(age, 0.0)
            draw = min(max(desired - guaranteed, 0.0), pot)
        if draw > 0:
            income[age] = draw
        pot = (pot - draw) * real_growth
    return income


def _affords(plan: _Plan, age: int, guaranteed_income: Dict[int, float], desired: float) -> bool:
    """Whether retiring on the birthday at ``age`` funds ``desired`` every year to ``death_age``.

    The pot only has to cover the shortfall between ``desired`` and the State
    and defined benefit income in payment each year, the rule the rows draw by
    (#11590), rather than pay the whole target as an annuity (#11594). The pot
    is projected to that birthday, with contributions stopping at the planned
    retirement date, then drawn year by year at the real growth rate; any year
    the remaining pot cannot meet the shortfall makes the age unaffordable.

    A birthday before the pension can be accessed never affords it, so the
    earliest age a forecast offers is one the money can actually be taken at
    (#11570), and an age with no retirement year left before ``death_age``
    never does either.
    """
    when = _birthday_in(plan.birth, plan.birth.year + age)
    if when < plan.pension_access_date or age >= plan.death_age:
        return False
    months = months_between(plan.today, when)
    pot = _projected_pot(
        plan.initial_pot,
        plan.contribution_annual,
        plan.growth_factor,
        months,
        plan.months_to_retirement,
        plan.inflation_factor,
    ) / plan.inflation_factor ** (months / 12.0)
    draws = _drawdown(plan, pot, age, guaranteed_income, desired)
    return all(
        draws.get(year, 0.0) >= max(desired - guaranteed_income.get(year, 0.0), 0.0)
        for year in range(age, plan.death_age)
    )


def _pot_income_by_age(
    plan: _Plan,
    guaranteed_income: Optional[Dict[int, float]] = None,
    desired: Optional[float] = None,
) -> Dict[int, float]:
    """Today's-money income the pot pays in each drawdown year, until it is empty.

    Without a spending target the pot pays ``1 / annuity_multiple`` of its
    value at drawdown every year, as an illustration. With one, the pot pays
    only the shortfall between that target and the guaranteed State and
    defined benefit income for the year, so it is not drawn while guaranteed
    income already covers spending (#11590). The remainder grows at the
    investment growth rate net of inflation, and payments stop once the pot is
    gone.

    Drawdown starts at the pension access age when the plan retires earlier, so
    an early retirement is funded from other savings and no pot income is
    shown before the money can be taken. Contributions stop at the retirement
    date, so the gap years only grow the pot (#11608).
    """
    # Only the illustration uses the multiple. An empty starting pot is no
    # reason to stop: contributions can build one, and an empty projected pot
    # already draws nothing.
    if desired is None and not plan.annuity_multiple:
        return {}
    months = plan.months_to_drawdown
    pot = _projected_pot(
        plan.initial_pot,
        plan.contribution_annual,
        plan.growth_factor,
        months,
        plan.months_to_retirement,
        plan.inflation_factor,
    ) / plan.inflation_factor ** (months / 12.0)
    return _drawdown(plan, pot, plan.drawdown_age, guaranteed_income, desired)


def _income_rows(
    plan: _Plan,
    pensions: list[Dict[str, float]],
    state_income: float,
    state_start: dt.date,
    desired: Optional[float],
) -> tuple[list[Dict[str, float]], Optional[int]]:
    """One row per birthday year, plus the earliest age the desired income is affordable.

    ``income`` is the State and defined benefit income in payment that year;
    ``pot_income`` is what the pot itself pays, so the two together
    (``total_income``) are the row's retirement income (#11570).
    """
    rows: list[Dict[str, float]] = []
    earliest: Optional[int] = None
    guaranteed: Dict[int, float] = {}
    defined: Dict[int, float] = {}
    state: Dict[int, float] = {}
    for age in range(plan.start_age, plan.death_age):
        start = _birthday_in(plan.birth, plan.birth.year + age)
        end = _birthday_in(plan.birth, plan.birth.year + age + 1)
        defined[age] = _db_income(pensions, age, plan.retirement_age)
        state[age] = _state_income(state_income, state_start, start, end)
        guaranteed[age] = defined[age] + state[age]
    pot_income = _pot_income_by_age(plan, guaranteed, desired)
    for age in range(plan.start_age, plan.death_age):
        income = guaranteed[age]
        drawn = pot_income.get(age, 0.0)
        rows.append(
            {
                "age": age,
                "income": income,
                # Split the guaranteed income so the cashflow chart can show
                # each owner's State Pension from its own start date (#11590).
                "defined_benefit_income": defined[age],
                "state_pension_income": state[age],
                "pot_income": drawn,
                "total_income": income + drawn,
            }
        )
        if desired is not None and earliest is None and _affords(plan, age + 1, guaranteed, desired):
            earliest = age + 1
    return rows, earliest


def _pot_path(
    plan_inputs: Dict[str, float],
    today: dt.date,
    retirement_date: dt.date,
    months_to_retirement: float,
) -> List[Dict[str, float]]:
    """Year-end pot, in the forecast's price basis, for each working year.

    One entry per calendar year from this year up to the year before the
    retirement year, built from the same monthly recurrence as
    ``projected_pot_gbp`` so the last entry is that figure. The cashflow table
    starts the retirement year with the projected pot, so the path is anchored
    to the start of the retirement year: an entry sits ``k`` months before the
    retirement date's pot when its year end is ``k`` months before that start.
    """
    anchor = dt.date(retirement_date.year, 1, 1)
    path: List[Dict[str, float]] = []
    for year in range(today.year, retirement_date.year):
        months = max(months_to_retirement - months_between(dt.date(year + 1, 1, 1), anchor), 0.0)
        pot = _projected_pot(
            plan_inputs["initial_pot"],
            plan_inputs["contribution_annual"],
            plan_inputs["growth_factor"],
            months,
            months,
            plan_inputs["inflation_factor"],
        )
        path.append({"year": year, "pot_gbp": float(pot / plan_inputs["inflation_factor"] ** (months / 12.0))})
    return path


def forecast_pension(
    *,
    dob: str,
    retirement_age: int,
    death_age: int,
    db_pensions: Optional[list[Dict[str, float]]] = None,
    state_pension_annual: Optional[float] = None,
    contribution_annual: float = 0.0,
    investment_growth_pct: float = 5.0,
    desired_income_annual: Optional[float] = None,
    annuity_multiple: float = DEFAULT_ANNUITY_MULTIPLE,
    initial_pot: float = 0.0,
    today: Optional[dt.date] = None,
    state_pension_age: Optional[int] = None,
    state_pension_starts: Optional[dt.date] = None,
    inflation_pct: float = 0.0,
) -> Dict[str, Any]:
    """Return a simple year-by-year pension income forecast.

    Each entry in ``db_pensions`` should contain ``annual_income_gbp`` and
    ``normal_retirement_age`` fields.  The state pension amount, if provided,
    starts on ``state_pension_starts`` (defaulting to the ``state_pension_age``
    birthday, itself defaulting to ``retirement_age``), so retiring early never
    brings it forward; it only counts towards the retirement income breakdown
    if its date is already past at ``retirement_age``.  ``contribution_annual``
    and ``investment_growth_pct`` are used to project the size of a defined
    contribution pot, starting from ``initial_pot``.  ``earliest_retirement_age``
    is the first birthday from which the pot, drawn for only the shortfall
    between ``desired_income_annual`` and the guaranteed State and defined
    benefit income, pays that income every year up to ``death_age`` (#11594).

    The forecast runs from the age reached this calendar year up to but
    excluding ``death_age``, so a row belongs to the birthday year it starts
    and the page lines the rows up with the retirement date whatever day the
    forecast is run (#11568).

    The pot compounds monthly over the months left until the retirement date.
    With ``inflation_pct`` above zero the pot figures (``projected_pot_gbp``,
    the defined contribution income and ``earliest_retirement_age``) are stated
    in today's money, the basis the State Pension, defined benefit and desired
    income inputs are already in; ``projected_pot_nominal_gbp`` keeps the
    undeflated pot. The default of zero leaves every figure nominal.
    ``contribution_annual`` is a today's-money amount and rises with inflation,
    so it keeps its buying power; at zero inflation it is flat. ``price_basis``
    names the basis ("today" or "nominal") of every figure in the result.
    ``pot_path`` gives the year-end pot, in the same basis, for each working
    year, ending on ``projected_pot_gbp``, so a chart can show the pot growing
    rather than sitting at its retirement-date value.

    ``earliest_retirement_age`` is never earlier than ``pension_access_age``,
    the age the pot can be drawn from, and each row carries the State and
    defined benefit ``income``, the ``pot_income`` a drawdown pays and their
    ``total_income`` (#11570). A ``retirement_age`` before that access age is
    still allowed: the pot is left to grow until the access age, so those
    earlier rows show no ``pot_income`` because that stretch is funded from
    other savings, not the pension (#11608).
    """

    today = today or dt.date.today()
    birth = _parse_dob(dob)
    start_age = today.year - birth.year
    access_age = _access_age(birth)
    access_date = _birthday_in(birth, birth.year + access_age)
    if death_age <= start_age:
        return {
            "forecast": [],
            "projected_pot_gbp": float(initial_pot),
            "projected_pot_nominal_gbp": float(initial_pot),
            "earliest_retirement_age": None,
            "pension_access_age": access_age,
            "pension_access_date": access_date.isoformat(),
            "inflation_pct": float(inflation_pct),
            "price_basis": price_basis(inflation_pct),
            "investment_growth_pct": float(investment_growth_pct),
        }

    pensions = db_pensions or []
    growth_factor = 1 + investment_growth_pct / 100.0
    inflation_factor = 1 + inflation_pct / 100.0
    retirement_date = _birthday_in(birth, birth.year + retirement_age)
    state_start_age = retirement_age if state_pension_age is None else state_pension_age
    state_start = state_pension_starts or _default_state_start(dob, state_start_age)
    months_to_retirement = months_between(today, retirement_date)
    # The pot cannot be drawn before the access age, so retiring earlier just
    # means the pot keeps growing, uncontributed, until drawdown starts (#11608).
    drawdown_age = max(retirement_age, access_age)
    drawdown_date = _birthday_in(birth, birth.year + drawdown_age)
    months_to_drawdown = months_between(today, drawdown_date)
    pot_at_retirement = _projected_pot(
        initial_pot,
        contribution_annual,
        growth_factor,
        months_to_retirement,
        months_to_retirement,
        inflation_factor,
    )
    pot_in_basis = pot_at_retirement / inflation_factor ** (months_to_retirement / 12.0)
    plan = _Plan(
        birth=birth,
        today=today,
        start_age=start_age,
        death_age=death_age,
        retirement_age=retirement_age,
        initial_pot=initial_pot,
        contribution_annual=contribution_annual,
        growth_factor=growth_factor,
        inflation_factor=inflation_factor,
        annuity_multiple=float(annuity_multiple),
        months_to_retirement=months_to_retirement,
        pension_access_date=access_date,
        drawdown_age=drawdown_age,
        months_to_drawdown=months_to_drawdown,
    )
    state_income = float(state_pension_annual or 0.0)
    forecast, earliest_age = _income_rows(plan, pensions, state_income, state_start, desired_income_annual)

    desired_income_value = float(desired_income_annual) if desired_income_annual is not None else None
    state_income_at_retirement = state_income if state_start <= retirement_date else 0.0
    db_income_retirement = _db_income(pensions, retirement_age, retirement_age)
    dc_income_retirement = 0.0
    if annuity_multiple and retirement_age >= access_age:
        dc_income_retirement = pot_in_basis / annuity_multiple
    if desired_income_annual is not None:
        # The breakdown shows what the pot actually pays in the first
        # retirement year under the spending-shortfall rule (#11590).
        dc_income_retirement = next(
            (row["pot_income"] for row in forecast if row["age"] == retirement_age),
            0.0,
        )
    breakdown = {
        "state_pension_annual": state_income_at_retirement,
        "defined_benefit_annual": db_income_retirement,
        "defined_contribution_annual": float(dc_income_retirement),
    }
    total_income = float(sum(breakdown.values()))

    return {
        "forecast": forecast,
        "projected_pot_gbp": float(pot_in_basis),
        "projected_pot_nominal_gbp": float(pot_at_retirement),
        "pot_path": _pot_path(
            {
                "initial_pot": float(initial_pot),
                "contribution_annual": float(contribution_annual),
                "growth_factor": growth_factor,
                "inflation_factor": inflation_factor,
            },
            today,
            retirement_date,
            months_to_retirement,
        ),
        "inflation_pct": float(inflation_pct),
        "price_basis": price_basis(inflation_pct),
        "investment_growth_pct": float(investment_growth_pct),
        "earliest_retirement_age": earliest_age,
        "pension_access_age": access_age,
        "pension_access_date": access_date.isoformat(),
        "retirement_income_breakdown": breakdown,
        "retirement_income_total_annual": total_income,
        "state_pension_annual": state_income,
        "state_pension_age": state_start_age,
        "state_pension_date": state_start.isoformat(),
        "contribution_annual": float(contribution_annual),
        "desired_income_annual": desired_income_value,
        "annuity_multiple_used": float(annuity_multiple),
    }


#: Owner-folder metadata files that hold pension figures. They are deliberately
#: not account files (#10788), and the forecast does not read them, so it has to
#: say when one is present and unused (#11572).
PENSION_RECORD_STEMS = ("pension-forecast", "pension_forecast")


def unread_pension_records(owner_dir: Optional[Path]) -> List[str]:
    """Names of pension metadata files in ``owner_dir`` that the forecast ignores."""
    if owner_dir is None:
        return []
    return [f"{stem}.json" for stem in PENSION_RECORD_STEMS if (owner_dir / f"{stem}.json").is_file()]


def dc_pension_pot_gbp(accounts: List[Dict[str, Any]]) -> float:
    """Sum ``value_estimate_gbp`` across defined-contribution pension accounts.

    An account is treated as a DC pension pot when :func:`is_defined_contribution_account`
    says its ``account_type`` is one, and a defined benefit scheme never is.
    Shared by ``backend.routes.pension`` and the scheduled pension report Lambda
    so the pot-value derivation only lives in one place (#11572).
    """
    return sum((entry["value_gbp"] for entry in dc_pension_pot_accounts(accounts)), 0.0)


def dc_pension_pot_accounts(accounts: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The accounts :func:`dc_pension_pot_gbp` adds up, each with its value and data dates.

    Lets the forecast show how the pot was worked out (#12098). ``price_date`` is
    the oldest price date among the account's priced holdings (``None`` when none
    has one); ``unpriced_count`` counts holdings with units but no GBP value,
    which add nothing to the pot.
    """
    entries = []
    for account in accounts:
        if is_closed(account) or not is_defined_contribution_account(str(account.get("account_type", ""))):
            continue
        holdings = account.get("holdings") or []
        price_dates = [str(h["last_price_date"]) for h in holdings if h.get("last_price_date")]
        entries.append(
            {
                "account_type": str(account.get("account_type", "")),
                "display_name": account.get("display_name"),
                "value_gbp": float(account.get("value_estimate_gbp") or 0.0),
                "last_updated": account.get("last_updated"),
                "price_date": min(price_dates, default=None),
                "unpriced_count": sum(1 for h in holdings if h.get("market_value_gbp") is None and h.get("units")),
            }
        )
    return entries


def pension_ytd_return(
    *,
    current_pot_gbp: float,
    pot_start_of_year_gbp: float,
    contributions_ytd_gbp: float = 0.0,
) -> Dict[str, Any]:
    """Return the year-to-date investment growth of a DC pension pot.

    ``pot_start_of_year_gbp`` is the pot value at the start of the current
    calendar year (or the earliest known snapshot, e.g. via
    ``backend.common.pension_snapshots``). ``contributions_ytd_gbp`` is
    subtracted from the raw pot change so the returned figures reflect
    investment growth rather than money paid in.
    """
    ytd_gain_gbp = current_pot_gbp - pot_start_of_year_gbp - contributions_ytd_gbp
    ytd_return_pct = (ytd_gain_gbp / pot_start_of_year_gbp) * 100.0 if pot_start_of_year_gbp else None
    return {
        "current_pot_gbp": float(current_pot_gbp),
        "pot_start_of_year_gbp": float(pot_start_of_year_gbp),
        "contributions_ytd_gbp": float(contributions_ytd_gbp),
        "ytd_gain_gbp": ytd_gain_gbp,
        "ytd_return_pct": ytd_return_pct,
    }


def pension_shortfall_vs_target(
    *,
    projected_pot_gbp: float,
    desired_income_annual: float,
    annuity_multiple: float = DEFAULT_ANNUITY_MULTIPLE,
) -> Dict[str, Any]:
    """Compare a projected pot against the pot required to support a target income.

    The pot must pay the whole target as an annuity (``pot / annuity_multiple
    >= desired_income_annual``), expressed as a pot-value shortfall/surplus.
    ``forecast_pension()``'s ``earliest_retirement_age`` no longer uses this
    basis: it only needs the pot to cover the gap above guaranteed income (#11594).
    """
    target_pot_gbp = desired_income_annual * annuity_multiple
    shortfall_gbp = target_pot_gbp - projected_pot_gbp
    shortfall_pct = (shortfall_gbp / target_pot_gbp * 100.0) if target_pot_gbp else None
    return {
        "target_pot_gbp": float(target_pot_gbp),
        "projected_pot_gbp": float(projected_pot_gbp),
        "shortfall_gbp": float(shortfall_gbp),
        "shortfall_pct": shortfall_pct,
        "on_track": shortfall_gbp <= 0,
    }
