"""An owner's saved Pension Forecast form inputs.

Stored under the ``pension_forecast`` key of the owner's ``settings.json``
(see :mod:`backend.common.settings_file`). Only the inputs the owner has
changed are stored, so untouched ones keep following the page's defaults
(e.g. the published State Pension figure for the current tax year).
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from backend.common.settings_file import SettingsUnreadableError, read_settings, settings_path

SETTINGS_KEY = "pension_forecast"
#: The owner's note on the saved plan (#12191). Kept outside ``SETTINGS_KEY``
#: so that saving the forecast inputs, which replaces that key, cannot drop it.
NOTE_KEY = "pension_plan_note"
MAX_NOTE_LENGTH = 200

#: UK annual allowance (GBP 60,000) as a monthly figure; matches the page's sliders.
_MAX_MONTHLY_CONTRIBUTION = 5000
_MAX_ANNUAL_CONTRIBUTION = _MAX_MONTHLY_CONTRIBUTION * 12


class LumpSum(BaseModel):
    """Money expected in a given year, such as an inheritance."""

    model_config = ConfigDict(extra="forbid")

    year: int = Field(ge=1900, le=2200)
    amount: float = Field(ge=0, allow_inf_nan=False)
    label: str = Field("", max_length=100)


class ExpenseItem(BaseModel):
    """One line of the current budget.

    ``start_year`` holds the line back until that year arrives, and ``end_year``
    stops it once that year has passed, so a mortgage or a time-limited cost
    does not go on paying until the plan ends (#11569).
    """

    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=100)
    amount: float = Field(ge=0, allow_inf_nan=False)
    frequency: Literal["monthly", "yearly"]
    start_year: Optional[int] = Field(None, ge=1900, le=2200)
    end_year: Optional[int] = Field(None, ge=1900, le=2200)


class OtherIncome(BaseModel):
    """Income other than pensions and salary, such as part-time pay or rent (#12127).

    ``earnings`` pay National Insurance below State Pension age, ``taxable``
    income pays income tax only and ``tax_free`` pays neither. Like a budget
    line, an absent ``start_year`` or ``end_year`` leaves that end open.
    """

    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=100)
    #: Pounds a year before tax, in today's money.
    amount: float = Field(ge=0, allow_inf_nan=False)
    type: Literal["earnings", "taxable", "tax_free"]
    start_year: Optional[int] = Field(None, ge=1900, le=2200)
    end_year: Optional[int] = Field(None, ge=1900, le=2200)
    #: Earnings only: paid into the pot each year after retirement.
    contribution_annual: Optional[float] = Field(None, ge=0, le=_MAX_ANNUAL_CONTRIBUTION, allow_inf_nan=False)
    employer_contribution_annual: Optional[float] = Field(None, ge=0, le=_MAX_ANNUAL_CONTRIBUTION, allow_inf_nan=False)

    @model_validator(mode="after")
    def _contributions_need_earnings(self) -> OtherIncome:
        paid = self.contribution_annual or self.employer_contribution_annual
        if self.type != "earnings" and paid:
            raise ValueError("pension contributions can only come from earnings")
        return self


class DbPension(BaseModel):
    """A defined benefit pension, as its latest statement gives it."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=100)
    annual_income_gbp: float = Field(ge=0, allow_inf_nan=False)
    normal_retirement_age: int = Field(ge=0, le=100)
    #: Share of ``annual_income_gbp`` paid to a surviving partner once this
    #: person's plan ends, as the scheme's statement gives it; absent pays
    #: nothing on (#12097).
    survivor_pct: Optional[float] = Field(None, ge=0, le=100)


class Annuity(BaseModel):
    """An annuity bought from the pension pot, using the owner's own quote."""

    model_config = ConfigDict(extra="forbid")

    price_gbp: float = Field(gt=0, allow_inf_nan=False)
    #: Paid a year for that price, before any increase.
    annual_income_gbp: float = Field(gt=0, allow_inf_nan=False)
    #: The age it is bought and starts to pay.
    start_age: int = Field(ge=55, le=100)
    increase: Literal["none", "fixed", "inflation"]
    #: Yearly increase when ``increase`` is ``fixed``.
    increase_pct: Optional[float] = Field(None, ge=0, le=20)
    #: Tax-free cash to take at purchase; absent takes what the price brings.
    tax_free_cash_gbp: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    #: Share of each payment that goes on to a surviving partner (a joint-life
    #: annuity); absent is a single-life annuity that stops (#12097).
    joint_life_pct: Optional[float] = Field(None, ge=0, le=100)


class DrawdownSettings(BaseModel):
    """How the household takes its pension in the cashflow.

    Every field is optional; an absent one keeps the page's default (25% of each
    withdrawal tax-free, savings spent first, the standard allowances).
    """

    model_config = ConfigDict(extra="forbid")

    tax_free_cash: Optional[Literal["with_withdrawals", "staged"]] = None
    #: Yearly instalments of tax-free cash when staged; 1 is a single lump sum.
    tax_free_years: Optional[int] = Field(None, ge=1, le=30)
    #: Whether savings or the pension (up to the personal allowance, or up to the
    #: basic-rate limit) is used first.
    order: Optional[Literal["savings_first", "allowance_first", "basic_rate_first"]] = None
    #: Total taxable income per person the ``basic_rate_first`` order fills.
    basic_rate_limit: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    #: ``needed`` draws no more than spending needs; ``save`` always fills the
    #: band and moves what is left over into savings.
    band_surplus: Optional[Literal["needed", "save"]] = None
    personal_allowance: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    lump_sum_allowance: Optional[float] = Field(None, ge=0, allow_inf_nan=False)


class PensionForecastSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    death_age: Optional[int] = Field(None, ge=50, le=120)
    retirement_age: Optional[int] = Field(None, ge=0, le=100)
    state_pension_annual: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    #: The date of the State Pension forecast that figure came from (#12078).
    #: Shown beside the figure; the projection does not read it.
    state_pension_as_of: Optional[date] = None
    monthly_savings: Optional[int] = Field(None, ge=0, le=_MAX_MONTHLY_CONTRIBUTION)
    employer_contribution_monthly: Optional[int] = Field(None, ge=0, le=_MAX_MONTHLY_CONTRIBUTION)
    #: Contributions entered as a share of gross salary rather than an amount.
    savings_basis: Optional[Literal["amount", "percent"]] = None
    employer_basis: Optional[Literal["amount", "percent"]] = None
    savings_percent: Optional[float] = Field(None, ge=0, le=100)
    employer_percent: Optional[float] = Field(None, ge=0, le=100)
    #: When the saved contribution started. Only used to work out what is planned
    #: to date this tax year; the projection does not read it.
    contribution_start_date: Optional[date] = None
    monthly_spending: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    household: Optional[Literal["single", "couple"]] = None
    #: Another owner whose forecast is combined with this one; absent means plan alone.
    partner: Optional[str] = Field(None, min_length=1, max_length=100)
    career_path: Optional[Literal["steady", "balanced", "accelerated"]] = None
    #: Yearly growth of ISAs and other savings, before inflation; absent holds them flat in today's money.
    savings_growth_pct: Optional[float] = Field(None, ge=0, le=20, allow_inf_nan=False)

    #: Gross pay before tax, received until retirement.
    current_salary_annual: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    #: How the pension contribution is taken from that pay.
    pension_method: Optional[Literal["salary_sacrifice", "net_pay", "relief_at_source"]] = None
    current_expenses_monthly: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    #: When present, their total replaces ``current_expenses_monthly``.
    expense_items: Optional[list[ExpenseItem]] = Field(None, max_length=50)
    db_pensions: Optional[list[DbPension]] = Field(None, max_length=20)
    lump_sums: Optional[list[LumpSum]] = Field(None, max_length=50)
    other_income: Optional[list[OtherIncome]] = Field(None, max_length=20)
    drawdown: Optional[DrawdownSettings] = None
    #: Absent means no annuity.
    annuity: Optional[Annuity] = None

    def to_dict(self) -> dict[str, Any]:
        return self.model_dump(mode="json", exclude_none=True)


def load_pension_settings(owner: str, accounts_root: Optional[Path] = None) -> PensionForecastSettings:
    """The owner's saved inputs; raises :class:`SettingsUnreadableError` if they cannot be read."""
    path = settings_path(owner, accounts_root)
    section = read_settings(path).get(SETTINGS_KEY)
    try:
        return PensionForecastSettings.model_validate({} if section is None else section)
    except ValidationError as exc:
        raise SettingsUnreadableError(f"Invalid pension forecast settings in {path.name}: {exc}") from exc


def save_pension_settings(owner: str, settings: PensionForecastSettings, accounts_root: Optional[Path] = None) -> None:
    """Replace the owner's saved inputs, preserving every other key in ``settings.json``.

    Raises :class:`SettingsUnreadableError` rather than overwriting an unreadable file.
    """
    path = settings_path(owner, accounts_root)
    data = read_settings(path)
    data[SETTINGS_KEY] = settings.to_dict()
    path.write_text(json.dumps(data, indent=2, sort_keys=True))


class PlanNoteInput(BaseModel):
    """What the owner writes about the saved plan."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    text: str = Field(min_length=1, max_length=MAX_NOTE_LENGTH)
    #: ``YYYY-MM``: when the owner means to look again. Nothing is scheduled.
    look_again: Optional[str] = Field(None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$")


class PlanNote(PlanNoteInput):
    noted_on: date


def load_plan_note(owner: str, accounts_root: Optional[Path] = None) -> Optional[PlanNote]:
    """The owner's note, if any; raises :class:`SettingsUnreadableError` if it cannot be read."""
    path = settings_path(owner, accounts_root)
    section = read_settings(path).get(NOTE_KEY)
    if section is None:
        return None
    try:
        return PlanNote.model_validate(section)
    except ValidationError as exc:
        raise SettingsUnreadableError(f"Invalid plan note in {path.name}: {exc}") from exc


def save_plan_note(owner: str, note: Optional[PlanNote], accounts_root: Optional[Path] = None) -> None:
    """Replace the owner's note, or remove it for ``None``, preserving every other key."""
    path = settings_path(owner, accounts_root)
    data = read_settings(path)
    if note is None:
        data.pop(NOTE_KEY, None)
    else:
        data[NOTE_KEY] = note.model_dump(mode="json", exclude_none=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True))
