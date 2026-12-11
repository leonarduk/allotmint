"""What the ``/pension/forecast`` page shows for an owner's saved inputs (#11563).

:func:`household_plan` is the page's "Forecast" button without a browser: the
saved settings (or the page's defaults) become the same ``/pension/forecast``
query, run for the owner and any saved partner, with the shared household
budget, ISA savings and cashflow. Callers may override the owner's inputs.
Read-only: nothing is written.
"""

from __future__ import annotations

import datetime as dt
import logging
import math
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Mapping, Optional

from fastapi import HTTPException

from backend.common.authz import ensure_owner_access
from backend.common.data_loader import load_person_metadata
from backend.common.errors import PermissionDeniedError
from backend.common.pension import DEFAULT_INFLATION_PCT, state_pension_age_uk
from backend.common.pension_settings import PensionForecastSettings, load_pension_settings
from backend.common.portfolio import build_owner_portfolio
from backend.common.settings_file import SettingsUnreadableError
from backend.logging_setup import sanitise_log_value
from backend.pension_page import calculations as calc
from backend.routes._accounts import resolve_owner_directory
from backend.routes.pension import forecast_for_owner

logger = logging.getLogger(__name__)

FROM_ARGUMENT = "argument"
FROM_SAVED = "saved page setting"
FROM_DEFAULT = "page default"
#: Prefix for a partner's input that is really the selected owner's choice.
FROM_OWNER = "the selected owner's"

#: The owner's inputs :func:`household_plan` lets a caller override.
OVERRIDE_KEYS = frozenset(
    {
        "death_age",
        "retirement_age",
        "state_pension_annual",
        "investment_growth_pct",
        "contribution_monthly",
        "desired_income_annual",
        "db_pensions",
    }
)


class PensionPlanError(ValueError):
    """The page could not run a forecast for these inputs."""


@dataclass(frozen=True)
class Person:
    owner: str
    settings: PensionForecastSettings


def _pick(overrides: Mapping[str, Any], key: str, saved: Any, default: Any) -> tuple[Any, str]:
    if overrides.get(key) is not None:
        return overrides[key], FROM_ARGUMENT
    if saved is not None:
        return saved, FROM_SAVED
    return default, FROM_DEFAULT


def _contributions(person: Person, overrides: Mapping[str, Any]) -> tuple[dict[str, Any], str]:
    """Monthly contributions and their source; an override is the total paid into the pot."""
    saved = calc.monthly_contributions(person.settings)
    total = overrides.get("contribution_monthly")
    if total is None:
        if saved.needs_salary:
            raise PensionPlanError(
                f"{person.owner}: contributions are saved as a percentage of salary but no salary is saved; "
                "the page will not forecast either"
            )
        keys = (
            "monthly_savings",
            "employer_contribution_monthly",
            "savings_basis",
            "employer_basis",
            "savings_percent",
            "employer_percent",
        )
        source = FROM_SAVED if any(getattr(person.settings, k) is not None for k in keys) else FROM_DEFAULT
        return {**asdict(saved), "total": saved.own + saved.employer}, source
    # The employer's part stays at the saved figure, or the whole total if that is smaller; the
    # rest counts as the person's own.
    employer = min(saved.employer, total)
    split = {"own": total - employer, "employer": employer, "total": total, "needs_salary": False, "capped": False}
    return split, FROM_ARGUMENT


def forecast_inputs(
    person: Person, state_pension_age: Optional[int], overrides: Mapping[str, Any]
) -> tuple[dict[str, Any], dict[str, str], dict[str, Any]]:
    """The page's ``/pension/forecast`` inputs for ``person``: values, their sources and the contribution split.

    Growth and desired income are household choices, so :func:`household_plan`
    adds them.
    """
    settings = person.settings
    values: dict[str, Any] = {}
    sources: dict[str, str] = {}
    values["retirement_age"], sources["retirement_age"] = _pick(
        overrides, "retirement_age", settings.retirement_age, state_pension_age
    )
    values["death_age"], sources["death_age"] = _pick(
        overrides, "death_age", settings.death_age, calc.DEFAULT_DEATH_AGE
    )
    retirement_age = values["retirement_age"]
    # The page rejects this; extend only its own default horizon, never a chosen one.
    if sources["death_age"] == FROM_DEFAULT and retirement_age is not None and retirement_age >= values["death_age"]:
        values["death_age"] = retirement_age + 1
        sources["death_age"] = "a year after retirement (the page default is not later than it)"
    values["state_pension_annual"], sources["state_pension_annual"] = _pick(
        overrides, "state_pension_annual", settings.state_pension_annual, calc.FULL_NEW_STATE_PENSION_ANNUAL_GBP
    )
    # Unset optional fields stay out, so a plan saved before ``survivor_pct``
    # reports its schemes exactly as before (#12097).
    saved_db = None if settings.db_pensions is None else [p.model_dump(exclude_none=True) for p in settings.db_pensions]
    values["db_pensions"], sources["db_pensions"] = _pick(overrides, "db_pensions", saved_db, [])
    split, sources["contribution_monthly"] = _contributions(person, overrides)
    values["contribution_monthly"] = split["total"]
    return values, sources, split


def _household_inputs(
    owner: Person, partner: Optional[Person], overrides: Mapping[str, Any]
) -> tuple[dict[str, Any], dict[str, str]]:
    """Growth and retirement spending: chosen by the selected owner and applied to the household."""
    saved_path = owner.settings.career_path
    path = saved_path or calc.DEFAULT_CAREER_PATH
    growth, growth_source = _pick(
        overrides,
        "investment_growth_pct",
        None if saved_path is None else calc.CAREER_PATH_GROWTH_PCT[path],
        calc.CAREER_PATH_GROWTH_PCT[path],
    )
    # The page starts retirement spending from the budget the household already
    # keeps (expenses.ts ``retirementMonthlySpending``), in whole pounds; a plan
    # run here has to send the same figure.
    saved_spending = owner.settings.monthly_spending
    spending_source = FROM_SAVED
    budget = _budget(owner, partner)
    budget_monthly = budget["current_monthly_gbp"]
    if budget["expense_items"] and budget_monthly:
        # A budget kept as lines is what the household spends, retirement
        # included, so it sets the planned figure even when one was saved.
        saved_spending, spending_source = math.floor(budget_monthly + 0.5), "the household budget"
    elif saved_spending is None and budget_monthly:
        saved_spending, spending_source = math.floor(budget_monthly + 0.5), "the household budget"
    desired, desired_source = _pick(
        overrides,
        "desired_income_annual",
        None if saved_spending is None else saved_spending * 12,
        calc.DEFAULT_MONTHLY_SPENDING * 12,
    )
    if desired_source == FROM_SAVED:
        desired_source = spending_source
    return (
        {"investment_growth_pct": growth, "desired_income_annual": desired},
        {"investment_growth_pct": growth_source, "desired_income_annual": desired_source},
    )


def _run_forecast(owner: str, accounts_root: Path, values: Mapping[str, Any]) -> dict:
    args = {k: v for k, v in values.items() if k != "db_pensions"}
    db_pension = [f"{p['annual_income_gbp']}:{p['normal_retirement_age']}" for p in values["db_pensions"]]
    try:
        # The page's route states pot figures in today's money (#11565).
        return forecast_for_owner(
            owner, accounts_root, db_pension=db_pension, inflation_pct=DEFAULT_INFLATION_PCT, **args
        )
    except HTTPException as exc:
        raise PensionPlanError(f"{owner}: {exc.detail}") from exc


def _state_pension_age(owner: str, accounts_root: Path) -> Optional[int]:
    """From the dob on file; ``None`` when unusable, which the forecast then reports."""
    try:
        dob = load_person_metadata(owner, accounts_root).dob
        return None if dob is None else state_pension_age_uk(dob)
    except (FileNotFoundError, ValueError, TypeError) as exc:
        logger.warning("No state pension age from the owner's dob: %s", sanitise_log_value(exc))
        return None


def _person_plan(
    person: Person,
    accounts_root: Path,
    overrides: Mapping[str, Any],
    household: Mapping[str, Any],
    household_sources: Mapping[str, str],
) -> tuple[dict[str, Any], calc.CashflowPerson]:
    values, sources, split = forecast_inputs(person, _state_pension_age(person.owner, accounts_root), overrides)
    values.update(household)
    sources.update(household_sources)
    forecast = _run_forecast(person.owner, accounts_root, values)
    values["retirement_age"] = forecast["retirement_age"]
    method = person.settings.pension_method or calc.DEFAULT_PENSION_METHOD
    cash = calc.CashflowPerson(
        owner=person.owner,
        forecast=forecast,
        contribution_annual=split["own"] * 12,
        salary_gross=person.settings.current_salary_annual,
        pension_method=method,
        lump_sums=tuple(person.settings.lump_sums or ()),
        other_income=tuple(person.settings.other_income or ()),
        db_pensions=tuple(values["db_pensions"]),
    )
    take_home = None
    if cash.salary_gross is not None:
        take_home = calc.take_home_pay(
            gross=cash.salary_gross,
            contribution=cash.contribution_annual,
            method=method,
            pays_national_insurance=forecast["current_age"] < forecast["state_pension_age"],
            year=dt.date.today().year,
        )
    plan = {
        "owner": person.owner,
        "forecast": forecast,
        "inputs": values,
        "input_sources": sources,
        "monthly_contributions": split,
        "saved_settings": person.settings.to_dict(),
        "pension_method": method,
        "take_home_this_year": take_home,
        "retirement_date": calc.retirement_date(forecast["dob"], forecast["retirement_age"]).isoformat(),
    }
    return plan, cash


def _load_person(owner: str, accounts_root: Path) -> Person:
    try:
        return Person(owner, load_pension_settings(owner, accounts_root))
    except SettingsUnreadableError as exc:
        raise PensionPlanError(f"{owner}: saved pension settings cannot be read ({exc})") from exc


def _resolve_partner(
    owner: Person, requested: Optional[str], accounts_root: Path, identity: Optional[str]
) -> tuple[Optional[Person], list[str]]:
    """The partner to plan with and any note. ``requested`` ``None`` means the saved one, ``""`` nobody.

    A saved partner who no longer exists or may not be seen is left out, as on
    the page; naming one explicitly is an error instead.
    """
    explicit = requested is not None
    name = (requested if explicit else owner.settings.partner) or ""
    name = name.strip()
    if not name:
        return None, []
    directory = resolve_owner_directory(accounts_root, name)
    if directory is not None and directory.name.casefold() != owner.owner.casefold():
        try:
            ensure_owner_access(identity, directory.name, accounts_root)
        except PermissionDeniedError:
            if explicit:
                raise
            return None, ["The saved partner is not included: the caller is not authorised for them."]
        return _load_person(directory.name, accounts_root), []
    if explicit:
        raise PensionPlanError(f"partner {name!r} is not another owner")
    return None, ["The saved partner is not included: they are not another owner on file."]


def _isa_savings(owners: list[str], accounts_root: Path) -> dict[str, Any]:
    """Today's adult ISA value; a failure is reported, not raised, as on the page."""
    try:
        by_owner = {
            owner: calc.isa_value_gbp(build_owner_portfolio(owner, accounts_root).get("accounts", []))
            for owner in owners
        }
    except (OSError, ValueError, KeyError, HTTPException) as exc:
        logger.warning("ISA savings unavailable: %s", sanitise_log_value(exc))
        return {"error": "ISA savings could not be read, so the cashflow starts from nothing."}
    return {"total_gbp": sum(by_owner.values()), "by_owner_gbp": by_owner}


def _budget(owner: Person, partner: Optional[Person]) -> dict[str, Any]:
    source = calc.household_budget_source(owner.settings, partner.settings if partner else None)
    chosen = partner if source == "partner" and partner else owner
    items = chosen.settings.expense_items
    return {
        "current_monthly_gbp": calc.monthly_expenses(chosen.settings),
        "expense_items": None if items is None else [item.model_dump() for item in items],
        "from_owner": chosen.owner,
    }


def _household_view(
    people: list[calc.CashflowPerson],
    budget: Mapping[str, Any],
    isas: Mapping[str, Any],
    target_annual: float,
    savings_growth_pct: Optional[float],
) -> dict[str, Any]:
    current_monthly = budget["current_monthly_gbp"]
    items = budget["expense_items"]
    today = dt.date.today()
    rows = calc.build_cashflow(
        people,
        target_annual,
        today.year,
        current_monthly,
        isas.get("total_gbp", 0.0),
        today=today,
        current_items=None if items is None else [calc.ExpenseItem(**item) for item in items],
        savings_growth_pct=savings_growth_pct,
    )
    first = people[0]
    has_cash = (
        first.salary_gross is not None
        or current_monthly is not None
        or "error" in isas
        or isas.get("total_gbp", 0.0) > 0
        or bool(first.lump_sums)
        or bool(first.other_income)
    )
    return {
        "retirement_spending_annual_gbp": target_annual,
        "combined_projected_pot_gbp": sum(p.forecast["projected_pot_gbp"] for p in people),
        "budget": dict(budget),
        "isa_savings": dict(isas),
        #: ``None`` means savings are held flat in today's money.
        "savings_growth_pct": savings_growth_pct,
        "income_milestones": calc.income_milestones(rows),
        "cashflow": rows,
        "shown_on_page": len(people) > 1 or has_cash,
    }


def _allowance_notes(total: Optional[float]) -> list[str]:
    """Say when an overriding total is more than the page lets anyone enter.

    It is used as given, as ``/pension/forecast`` does: carry forward can allow more.
    """
    if total is None or total <= calc.PENSION_MONTHLY_ALLOWANCE_GBP:
        return []
    return [
        f"The contribution of {total:,.2f} GBP a month is above the {calc.PENSION_MONTHLY_ALLOWANCE_GBP:,.2f} "
        f"({calc.UK_PENSION_FIGURES_TAX_YEAR} annual allowance / 12) the page caps at. It is used as given; "
        "carry forward and tax charges are not checked, so the forecast may overstate the pot."
    ]


def _annuity_notes(people: list[Person]) -> list[str]:
    """Say when a saved annuity is left out: only the page's cashflow models it.

    That includes a joint-life share for a surviving partner (#12097), which
    the note names so the plan does not read as if the partner gets nothing.
    """
    notes = []
    for person in people:
        annuity = person.settings.annuity
        if annuity is None:
            continue
        shared = (
            f", and the {annuity.joint_life_pct:g}% joint-life share it would pay a surviving partner"
            if annuity.joint_life_pct
            else ""
        )
        notes.append(
            f"{person.owner} has a saved annuity that this plan does not model: it keeps the price in the pot "
            f"and leaves out the annuity income{shared}. See the Pension Forecast page."
        )
    return notes


def household_plan(
    owner: str,
    accounts_root: Path,
    *,
    identity: Optional[str],
    partner: Optional[str] = None,
    overrides: Optional[Mapping[str, Any]] = None,
) -> dict[str, Any]:
    """The page's forecast for ``owner``: ``{owner, partner, household, notes}``.

    ``identity`` must be authorised for ``owner`` (and for a partner who is
    included), as on the HTTP routes. ``overrides`` (keys in
    :data:`OVERRIDE_KEYS`, ``None`` meaning not given) replace the owner's saved
    inputs; ``contribution_monthly`` is the total paid into the pot (noted, not
    capped, above the page's monthly allowance) and ``db_pensions`` replaces the
    saved list. The partner's own inputs always come from their saved settings,
    while growth is the owner's. Raises
    :class:`PensionPlanError` where the page could not forecast.
    """
    overrides = dict(overrides or {})
    unknown = set(overrides) - OVERRIDE_KEYS
    if unknown:
        raise PensionPlanError(f"unknown overrides: {', '.join(sorted(unknown))}")
    directory = resolve_owner_directory(accounts_root, owner)
    name = directory.name if directory is not None else owner
    ensure_owner_access(identity, name, accounts_root)
    if directory is None:
        raise PensionPlanError(f"owner {owner!r} not found")
    selected = _load_person(name, accounts_root)
    other, notes = _resolve_partner(selected, partner, accounts_root, identity)
    notes += _allowance_notes(overrides.get("contribution_monthly"))
    notes += _annuity_notes([person for person in (selected, other) if person is not None])
    household, household_sources = _household_inputs(selected, other, overrides)
    own_plan, own_cash = _person_plan(selected, accounts_root, overrides, household, household_sources)
    partner_plan, cash = None, [own_cash]
    if other is not None:
        growth_only = {"investment_growth_pct": household["investment_growth_pct"]}
        growth_source = {"investment_growth_pct": f"{FROM_OWNER} {household_sources['investment_growth_pct']}"}
        partner_plan, partner_cash = _person_plan(other, accounts_root, {}, growth_only, growth_source)
        cash.append(partner_cash)
    view = _household_view(
        cash,
        _budget(selected, other),
        _isa_savings([person.owner for person in cash], accounts_root),
        household["desired_income_annual"],
        # A household choice, saved by the selected owner like the growth rate.
        selected.settings.savings_growth_pct,
    )
    return {"owner": own_plan, "partner": partner_plan, "household": view, "notes": notes}
