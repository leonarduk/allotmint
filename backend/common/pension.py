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

import datetime as dt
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


def state_pension_age_uk(dob: str) -> int:
    """Return UK state pension age in years for a given date of birth.

    The schedule is based on currently legislated thresholds and ignores the
    historic gender differences.  Dates are inclusive of the start and exclusive
    of the next threshold.
    """

    try:
        birth = dt.date.fromisoformat(dob)
    except ValueError as exc:
        raise ValueError("Invalid dob") from exc

    if birth < dt.date(1954, 10, 6):
        return 65
    if birth < dt.date(1960, 4, 6):
        return 66
    if birth < dt.date(1977, 4, 6):
        return 67
    return 68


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
    """Return UK state pension age for a given date of birth.

    The calculation uses current legislated thresholds:

    - DOB before 6 April 1960  -> age 66
    - DOB before 6 April 1977  -> age 67
    - DOB on/after 6 April 1977 -> age 68

    Invalid or missing inputs return ``None``.
    """

    if not dob_str:
        return None
    try:
        dob = dt.date.fromisoformat(dob_str)
    except ValueError:
        return None

    if dob < dt.date(1960, 4, 6):
        return 66
    if dob < dt.date(1977, 4, 6):
        return 67
    return 68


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
    inflation_pct: float = 0.0,
) -> Dict[str, Any]:
    """Return a simple year-by-year pension income forecast.

    Each entry in ``db_pensions`` should contain ``annual_income_gbp`` and
    ``normal_retirement_age`` fields.  The state pension amount, if provided,
    starts at ``state_pension_age`` (defaulting to ``retirement_age``), so
    retiring early never brings it forward; it only counts towards the
    retirement income breakdown if it is already in payment at
    ``retirement_age``.  ``contribution_annual`` and
    ``investment_growth_pct`` are used to project the size of a defined
    contribution pot, starting from ``initial_pot``.  ``desired_income_annual``
    is compared against the projected pot (via ``annuity_multiple``) to
    determine the earliest age that the desired income could be supported.

    The forecast runs from the current age (rounded down) up to but excluding
    ``death_age``.

    The pot compounds at the nominal growth rate. With ``inflation_pct`` above
    zero the pot figures (``projected_pot_gbp``, the defined contribution
    income and ``earliest_retirement_age``) are stated in today's money, the
    basis the State Pension, defined benefit and desired income inputs are
    already in; ``projected_pot_nominal_gbp`` keeps the undeflated pot. The
    default of zero leaves every figure nominal.
    """

    today = today or dt.date.today()
    current_age = _age_from_dob(dob, today)
    if current_age is None:
        raise ValueError("Invalid dob")

    start_age = int(current_age)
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
    state_start_age = retirement_age if state_pension_age is None else state_pension_age
    forecast: list[Dict[str, float]] = []
    pot = initial_pot
    pot_at_retirement = initial_pot
    earliest_age: Optional[int] = None
    growth_factor = 1 + investment_growth_pct / 100.0
    inflation_factor = 1 + inflation_pct / 100.0
    for age in range(start_age, death_age):
        # update pot for the year
        if age < retirement_age:
            pot += contribution_annual
        pot *= growth_factor
        if age + 1 == retirement_age:
            pot_at_retirement = pot
        if desired_income_annual is not None and earliest_age is None:
            if pot / inflation_factor ** (age + 1 - start_age) / annuity_multiple >= desired_income_annual:
                earliest_age = age + 1

        # income forecast (defined benefit + state)
        income = 0.0
        if state_pension_annual is not None and age >= state_start_age:
            income += state_pension_annual
        for p in pensions:
            try:
                start = int(p.get("normal_retirement_age", retirement_age))
                if age >= start:
                    income += float(p.get("annual_income_gbp", 0.0))
            except Exception:
                continue
        forecast.append({"age": age, "income": income})

    desired_income_value = float(desired_income_annual) if desired_income_annual is not None else None
    state_income = float(state_pension_annual or 0.0)
    state_income_at_retirement = state_income if retirement_age >= state_start_age else 0.0
    db_income_retirement = 0.0
    for pension in pensions:
        try:
            start = int(pension.get("normal_retirement_age", retirement_age))
        except Exception:
            continue
        if retirement_age >= start:
            try:
                db_income_retirement += float(pension.get("annual_income_gbp", 0.0))
            except Exception:
                continue
    pot_in_basis = pot_at_retirement / inflation_factor ** max(retirement_age - start_age, 0)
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
