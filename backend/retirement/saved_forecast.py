"""The owner's saved Pension Forecast inputs, as readiness run inputs (#11566).

Only what the owner has saved is used: a field left at the page's displayed
default is not saved, so the run keeps its own default for it. Read on every
run and never written, nor copied into the run's stored settings.

The values returned can hold amounts, so nothing here puts one in an
exception message or a log line: the quarterly bot quotes error messages in a
run report that every signed-in user can read.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from backend.common.pension_settings import PensionForecastSettings, load_pension_settings
from backend.common.settings_file import SettingsUnreadableError
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

#: The page's growth choices (``careerPathOptions`` in PensionForecast.tsx).
CAREER_PATH_GROWTH_PCT = {"steady": 3.0, "balanced": 5.0, "accelerated": 7.0}
#: The page caps each side, and both together, at the annual allowance a month.
MONTHLY_CONTRIBUTION_CAP_GBP = 5000.0

#: Saved fields that map straight onto a run setting of the same name.
_SAME_NAME = ("retirement_age", "death_age", "state_pension_annual")


class SavedForecastError(RuntimeError):
    """The owner's saved inputs cannot be read; the message carries no values."""


@dataclass(frozen=True)
class SavedForecast:
    """``settings`` holds only the run settings the owner's saved inputs give."""

    settings: dict[str, Any] = field(default_factory=dict)
    db_pensions: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    #: Apply only when the saved contribution is the one the run uses.
    contribution_notes: list[str] = field(default_factory=list)


def _side_monthly(saved: PensionForecastSettings, basis: Optional[str], amount: Any, percent: Any) -> Optional[float]:
    """One side's saved monthly payment, or ``None`` when the saved inputs do not give it."""
    if basis != "percent":
        return None if amount is None else float(amount)
    if percent is None or saved.current_salary_annual is None:
        return None
    return round(saved.current_salary_annual * percent / 100.0 / 12.0, 2)


def saved_contribution(saved: PensionForecastSettings) -> tuple[Optional[float], list[str]]:
    """(GBP a year from the saved contributions, notes); ``None`` when neither side is saved.

    A side that is not saved counts as nothing, and the note says so, because
    the page shows a placeholder for it.
    """
    own = _side_monthly(saved, saved.savings_basis, saved.monthly_savings, saved.savings_percent)
    employer = _side_monthly(saved, saved.employer_basis, saved.employer_contribution_monthly, saved.employer_percent)
    if own is None and employer is None:
        return None, []
    notes = [
        f"No {side} pension contribution is saved on the Pension Forecast page, so none is assumed for it."
        for side, value in (("personal", own), ("employer", employer))
        if value is None
    ]
    own_paid = min(own or 0.0, MONTHLY_CONTRIBUTION_CAP_GBP)
    employer_paid = min(employer or 0.0, MONTHLY_CONTRIBUTION_CAP_GBP - own_paid)
    return round((own_paid + employer_paid) * 12.0, 2), notes


def from_settings(owner: str, saved: PensionForecastSettings) -> SavedForecast:
    """The run inputs ``saved`` gives."""
    settings: dict[str, Any] = {name: getattr(saved, name) for name in _SAME_NAME if getattr(saved, name) is not None}
    if saved.career_path is not None:
        settings["investment_growth_pct"] = CAREER_PATH_GROWTH_PCT[saved.career_path]
    contribution, contribution_notes = saved_contribution(saved)
    if contribution is not None:
        settings["contribution_annual"] = contribution
    notes = []
    if saved.partner and saved.partner != owner:
        notes.append(f"The saved plan includes a partner; this test covers only {owner}'s own pot and income.")
    db_pensions = [
        {
            "name": pension.name,
            "annual_income_gbp": float(pension.annual_income_gbp),
            "from_age": pension.normal_retirement_age,
        }
        for pension in saved.db_pensions or []
    ]
    return SavedForecast(settings, db_pensions, notes, contribution_notes)


def load_saved_forecast(owner: str, accounts_root: Path) -> SavedForecast:
    """The run inputs from ``owner``'s saved Pension Forecast inputs (empty when none are saved).

    Raises :class:`SavedForecastError` rather than running without them.
    """
    try:
        saved = load_pension_settings(owner, accounts_root)
    except FileNotFoundError as exc:
        raise SavedForecastError(f"no account folder for {owner}") from exc
    except SettingsUnreadableError:
        # The validation detail quotes saved values: keep it out of both the message and the log.
        logger.warning("Pension forecast settings unreadable for the readiness run: %s", sanitise_log_value(owner))
        # ``from None``: a logged traceback must not carry the validation detail either.
        raise SavedForecastError(f"saved pension forecast settings for {owner} cannot be read") from None
    return from_settings(owner, saved)


__all__ = ["SavedForecast", "SavedForecastError", "from_settings", "load_saved_forecast", "saved_contribution"]
