from __future__ import annotations

import logging
from datetime import date, timedelta
from pathlib import Path
from typing import Any, List

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from backend.allowance_guardian.projection import tax_year_bounds
from backend.allowance_guardian.report import london_today
from backend.allowance_guardian.schedule import expected_dates, load_schedule
from backend.auth import get_active_user
from backend.common import data_loader
from backend.common.authz import ensure_owner_access
from backend.common.child_allowances import apply_child_limits
from backend.common.core_optional import require_core
from backend.common.pension_settings import load_pension_settings
from backend.common.settings_file import SettingsUnreadableError
from backend.common.tax import harvest_losses
from backend.config import demo_identity
from backend.logging_setup import sanitise_log_value
from backend.retirement.saved_forecast import saved_contribution
from backend.routes._accounts import resolve_accounts_root

try:
    from backend.common.allowances import current_tax_year, remaining_allowances
except ModuleNotFoundError:
    current_tax_year = None
    remaining_allowances = None

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/tax", tags=["tax"])

ALLOWANCE_USAGE_UNAVAILABLE = "Allowance usage could not be derived from the transaction ledger"


class Position(BaseModel):
    ticker: str
    basis: float
    price: float


class HarvestRequest(BaseModel):
    positions: List[Position]
    threshold: float | None = None


@router.post("/harvest")
def harvest(req: HarvestRequest) -> dict:
    trades = harvest_losses([p.model_dump() for p in req.positions], req.threshold or 0.0)
    return {"trades": trades}


@router.get("/allowances")
def allowances(
    request: Request,
    owner: str | None = Query(None),
    active_user: str | None = Depends(get_active_user),
) -> dict:
    """Return remaining ISA and pension allowances for ``owner``.

    When auth is enabled and ``owner`` is not provided, the authenticated user
    is used.  When auth is disabled, the configured demo account is used. The
    caller must be authorised for the resolved owner (:func:`ensure_owner_access`,
    #11346).
    """
    require_core(current_tax_year, "Tax allowances")

    if owner is None:
        if active_user is not None:
            owner = active_user
        else:
            aliases = data_loader.demo_identity_aliases()
            preferred = next((a for a in aliases if a.lower() == "demo"), None)
            owner = preferred or (aliases[0] if aliases else demo_identity())
    ensure_owner_access(active_user, owner, resolve_accounts_root(request))
    tax_year = current_tax_year()
    data = _derived_allowances(owner, tax_year)
    accounts_root = resolve_accounts_root(request)
    data = apply_child_limits(data, _owner_dob(owner, accounts_root), tax_year)
    today = london_today()
    return {
        "owner": owner,
        "tax_year": tax_year,
        **tax_year_timing(today),
        "planned_pension": planned_pension_contributions(owner, accounts_root, data, today),
        "allowances": data,
    }


def tax_year_timing(today: date) -> dict[str, Any]:
    """End date of the UK tax year containing ``today`` and whole days left (0 on the last day)."""
    _, end = tax_year_bounds(today)
    return {"tax_year_end": end.isoformat(), "days_left": (end - today).days}


def planned_pension_contributions(
    owner: str, accounts_root: Any, allowances: Any, today: date
) -> dict[str, Any] | None:
    """Pension planned so far this tax year against the recorded pension use.

    The plan is the saved contribution schedule when it has pension items
    (``source: "schedule"``); otherwise the monthly contribution saved on the
    Pension Forecast page (``source: "forecast"``, #11888). ``None`` when neither
    exists; ``{"unreadable": True}`` when a saved source cannot be read, so the
    page never says "nothing saved" about something that exists. Both figures are
    gross allowance pounds. Nothing is written to either source.
    """
    try:
        schedule = load_schedule(owner, Path(accounts_root).parent)
        pensions = [item for item in schedule.contributions if item.is_pension]
        start, end = tax_year_bounds(today)
        to_date = sum(item.allowance_minor() for item in pensions for _ in expected_dates(item, start, today))
        for_year = sum(item.allowance_minor() for item in pensions for _ in expected_dates(item, start, end))
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        logger.warning("Contribution schedule unreadable for owner %s", sanitise_log_value(owner))
        return {"unreadable": True}
    recorded = _recorded_pension(allowances)
    if pensions:
        return _plan_payload("schedule", to_date / 100, for_year / 100, recorded)
    return _forecast_plan(owner, accounts_root, today, recorded)


def _recorded_pension(allowances: Any) -> float | None:
    pension = allowances.get("pension") if isinstance(allowances, dict) else None
    return float(pension["used"]) if isinstance(pension, dict) and "used" in pension else None


def _plan_payload(source: str, to_date: float, for_year: float, recorded: float | None) -> dict[str, Any]:
    return {
        "source": source,
        "planned_to_date_gbp": to_date,
        "planned_tax_year_gbp": for_year,
        "recorded_gbp": recorded,
        "carry_forward": "not_checked",
    }


def _months_elapsed(start: date, today: date) -> int:
    """Whole months from ``start`` to ``today``; 0 when ``start`` is later."""
    months = (today.year - start.year) * 12 + today.month - start.month
    return max(0, months - (1 if today.day < start.day else 0))


def _forecast_plan(owner: str, accounts_root: Any, today: date, recorded: float | None) -> dict[str, Any] | None:
    """The saved Pension Forecast contribution as a plan, ``None`` when none is saved."""
    try:
        saved = load_pension_settings(owner, Path(accounts_root))
    except FileNotFoundError:
        return None
    except (SettingsUnreadableError, OSError):
        # An unreadable file must not read as "nothing saved".
        logger.warning("Pension forecast settings unreadable for owner %s", sanitise_log_value(owner))
        return {"unreadable": True}
    annual, _ = saved_contribution(saved)
    if annual is None:
        return None
    start, end = tax_year_bounds(today)
    paid_from = max(start, saved.contribution_start_date or start)
    monthly = annual / 12
    to_date = monthly * _months_elapsed(paid_from, today)
    for_year = monthly * _months_elapsed(paid_from, end + timedelta(days=1))
    return _plan_payload("forecast", round(to_date, 2), round(for_year, 2), recorded)


def _owner_dob(owner: str, accounts_root: Any) -> str | None:
    """The owner's date of birth, or ``None`` when no metadata is available."""
    try:
        return data_loader.load_person_metadata(owner, accounts_root).dob
    except (OSError, ValueError, AttributeError):
        return None


def _derived_allowances(owner: str, tax_year: Any) -> Any:
    """``remaining_allowances`` for ``owner``, or a 503 when the ledger can't be read.

    Usage is derived from the transaction ledger, which raises rather than
    reporting zero used when it is unreadable or malformed. Never answer 200
    with ``used: 0`` here: that shows the full allowance as headroom (#10796).
    """
    try:
        return remaining_allowances(owner, tax_year)
    except (OSError, ValueError, RuntimeError) as exc:
        logger.exception(
            "Allowance usage unavailable for owner %s, tax year %s",
            sanitise_log_value(owner),
            sanitise_log_value(tax_year),
        )
        raise HTTPException(status_code=503, detail=ALLOWANCE_USAGE_UNAVAILABLE) from exc
