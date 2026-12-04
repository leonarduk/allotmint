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
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

DEFAULT_ANNUITY_MULTIPLE = 20  # crude capitalisation proxy
#: Inflation the pension forecast page uses to state the pot in today's money
#: (the retirement readiness default is the same).
DEFAULT_INFLATION_PCT = 2.0

# Lower-case substrings that indicate a defined contribution account whose value
# should be treated as part of the pension pot.  New data files should stick to
# one of these identifiers (e.g. "sipp" or vendor-prefixed variants such as
# "kz:sipp") so that they are included automatically.
DEFINED_CONTRIBUTION_ACCOUNT_MARKERS = ("sipp",)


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


#: gov.uk state pension age timetable, tables 4 and 5.
STATE_PENSION_TRANSITIONS: tuple[StatePensionBand, ...] = (
    # Born 6 Apr 1960 to 5 Mar 1961: 66 years 1 month to 66 years 11 months.
    StatePensionBand(dt.date(1960, 4, 6), dt.date(1961, 3, 5), 66 * 12 + 1, 1),
    # Born 6 Apr 1977 to 5 Apr 1978: fixed dates, 6 May 2044 to 6 Mar 2046.
    StatePensionBand(dt.date(1977, 4, 6), dt.date(1978, 4, 5), 67 * 12 + 1, 2, dt.date(2044, 5, 6)),
)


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
    :data:`STATE_PENSION_TRANSITIONS`.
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
) -> float:
    """Pot after ``months``, with contributions paid for the first ``contribution_months``.

    Growth compounds monthly and only over the months left, so the pot no
    longer steps by a whole year's growth and contributions on a birthday
    whatever day the forecast is run (#11568).
    """
    if months <= 0:
        return float(initial_pot)
    monthly_growth = growth_factor ** (1.0 / 12.0)
    monthly_contribution = contribution_annual / 12.0
    funded = max(min(months, contribution_months), 0.0)
    whole = int(funded)
    pot = float(initial_pot)
    for _ in range(whole):
        pot = (pot + monthly_contribution) * monthly_growth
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


def _affords(plan: _Plan, when: dt.date, desired: float) -> bool:
    """Whether the pot projected to ``when`` supports ``desired`` in today's money."""
    months = months_between(plan.today, when)
    pot = _projected_pot(
        plan.initial_pot,
        plan.contribution_annual,
        plan.growth_factor,
        months,
        plan.months_to_retirement,
    )
    if not plan.annuity_multiple:
        return False
    return pot / plan.inflation_factor ** (months / 12.0) / plan.annuity_multiple >= desired


def _income_rows(
    plan: _Plan,
    pensions: list[Dict[str, float]],
    state_income: float,
    state_start: dt.date,
    desired: Optional[float],
) -> tuple[list[Dict[str, float]], Optional[int]]:
    """One row per birthday year, plus the earliest age the desired income is affordable."""
    rows: list[Dict[str, float]] = []
    earliest: Optional[int] = None
    for age in range(plan.start_age, plan.death_age):
        start = _birthday_in(plan.birth, plan.birth.year + age)
        end = _birthday_in(plan.birth, plan.birth.year + age + 1)
        income = _db_income(pensions, age, plan.retirement_age)
        income += _state_income(state_income, state_start, start, end)
        rows.append({"age": age, "income": income})
        if desired is not None and earliest is None and _affords(plan, end, desired):
            earliest = age + 1
    return rows, earliest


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
    contribution pot, starting from ``initial_pot``.  ``desired_income_annual``
    is compared against the projected pot (via ``annuity_multiple``) to
    determine the earliest age that the desired income could be supported.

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
    """

    today = today or dt.date.today()
    birth = _parse_dob(dob)
    start_age = today.year - birth.year
    if death_age <= start_age:
        return {
            "forecast": [],
            "projected_pot_gbp": float(initial_pot),
            "projected_pot_nominal_gbp": float(initial_pot),
            "earliest_retirement_age": None,
            "inflation_pct": float(inflation_pct),
            "investment_growth_pct": float(investment_growth_pct),
        }

    pensions = db_pensions or []
    growth_factor = 1 + investment_growth_pct / 100.0
    inflation_factor = 1 + inflation_pct / 100.0
    retirement_date = _birthday_in(birth, birth.year + retirement_age)
    state_start_age = retirement_age if state_pension_age is None else state_pension_age
    state_start = state_pension_starts or _default_state_start(dob, state_start_age)
    months_to_retirement = months_between(today, retirement_date)
    pot_at_retirement = _projected_pot(
        initial_pot,
        contribution_annual,
        growth_factor,
        months_to_retirement,
        months_to_retirement,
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
    )
    state_income = float(state_pension_annual or 0.0)
    forecast, earliest_age = _income_rows(plan, pensions, state_income, state_start, desired_income_annual)

    desired_income_value = float(desired_income_annual) if desired_income_annual is not None else None
    state_income_at_retirement = state_income if state_start <= retirement_date else 0.0
    db_income_retirement = _db_income(pensions, retirement_age, retirement_age)
    dc_income_retirement = pot_in_basis / annuity_multiple if annuity_multiple else 0.0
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
        "inflation_pct": float(inflation_pct),
        "investment_growth_pct": float(investment_growth_pct),
        "earliest_retirement_age": earliest_age,
        "retirement_income_breakdown": breakdown,
        "retirement_income_total_annual": total_income,
        "state_pension_annual": state_income,
        "state_pension_age": state_start_age,
        "state_pension_date": state_start.isoformat(),
        "contribution_annual": float(contribution_annual),
        "desired_income_annual": desired_income_value,
        "annuity_multiple_used": float(annuity_multiple),
    }


def dc_pension_pot_gbp(accounts: List[Dict[str, Any]]) -> float:
    """Sum ``value_estimate_gbp`` across defined-contribution pension accounts.

    An account is treated as a DC pension pot when its ``account_type``
    contains one of :data:`DEFINED_CONTRIBUTION_ACCOUNT_MARKERS`. Shared by
    ``backend.routes.pension`` and the scheduled pension report Lambda so the
    pot-value derivation only lives in one place.
    """
    total = 0.0
    for account in accounts:
        account_type = str(account.get("account_type", "")).lower()
        if any(marker in account_type for marker in DEFINED_CONTRIBUTION_ACCOUNT_MARKERS):
            total += float(account.get("value_estimate_gbp") or 0.0)
    return total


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

    Mirrors ``forecast_pension()``'s ``earliest_retirement_age`` comparison
    (``pot / annuity_multiple >= desired_income_annual``) but expressed as a
    pot-value shortfall/surplus rather than an age.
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
