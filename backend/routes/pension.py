import inspect
import logging
import math
from datetime import date
from pathlib import Path
from typing import Annotated, Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict

from backend.auth import get_active_user
from backend.common.authz import ensure_owner_access
from backend.common.data_loader import load_person_metadata
from backend.common.pension import (
    DEFAULT_INFLATION_PCT,
    _age_from_dob,
    dc_pension_pot_accounts,
    dc_pension_pot_gbp,
    forecast_pension,
    pension_access_age,
    state_pension_age_uk,
    state_pension_date,
    unread_pension_records,
)
from backend.common.pension_settings import PensionForecastSettings, load_pension_settings, save_pension_settings
from backend.common.portfolio import build_owner_portfolio
from backend.common.portfolio_cache import cached_owner_portfolio
from backend.common.settings_file import SettingsUnreadableError
from backend.logging_setup import sanitise_log_value
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory

__all__ = ["forecast_for_owner", "router"]

router = APIRouter(tags=["pension"])
logger = logging.getLogger(__name__)


def _load_dob(owner: str, accounts_root) -> tuple[str, float]:
    # load_person_metadata already returns a typed PersonMetadata instance.
    try:
        meta = load_person_metadata(owner, accounts_root)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="missing or invalid dob") from exc

    dob = meta.dob
    current_age = _age_from_dob(dob)
    if current_age is None:
        raise HTTPException(status_code=400, detail="missing or invalid dob")
    return dob, current_age


@router.get("/pension/profile")
def pension_profile(
    request: Request,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Age facts the forecast form needs before any forecast has been run.

    The caller must be authorised for ``owner`` (:func:`ensure_owner_access`, #11346).
    """
    accounts_root = resolve_accounts_root(request)
    ensure_owner_access(identity, owner, accounts_root)
    dob, current_age = _load_dob(owner, accounts_root)
    return {
        "dob": dob,
        "current_age": current_age,
        "state_pension_age": state_pension_age_uk(dob),
        "pension_access_age": pension_access_age(dob),
    }


class PensionProfileUpdate(BaseModel):
    """A date of birth to record for an owner (#12078)."""

    model_config = ConfigDict(extra="forbid")

    dob: date


#: The earliest date of birth accepted; anything before it is a typing slip.
_EARLIEST_DOB = date(1900, 1, 1)


def _write_dob(request: Request, owner: str, dob: Optional[str]) -> Optional[str]:
    """Set ``dob`` in ``owner``'s writable ``person.json``, keeping every other key.

    ``None`` removes the key. Returns the value it replaced, ``None`` if there
    was none. 400 where the store is the read-only demo data; 409 when the
    writable store holds no readable ``person.json`` for the owner, which is
    never replaced.
    """
    # A route module, imported here as backend/retirement/readiness.py does.
    from backend.routes.transactions import resolve_writable_store

    store, _ = resolve_writable_store(request)
    if getattr(store, "is_global", False):
        raise HTTPException(status_code=400, detail="This data is read-only, so the date of birth cannot be saved")
    existing = store.read_document(owner, "person.json")
    if existing is None:
        raise HTTPException(status_code=409, detail="The owner's details cannot be updated here")
    with store.edit_document(owner, "person.json", default=existing) as document:
        # Read inside the edit, so an undo restores what this write replaced.
        previous = document.get("dob")
        if dob is None:
            document.pop("dob", None)
        else:
            document["dob"] = dob
    return previous


def _undo_dob(request: Request, owner: str, previous: Optional[str]) -> None:
    """Put back the date of birth a refused save replaced, in the writable copy.

    That is the copy the save wrote; a read-only copy that wins on read-back
    was never changed. Logged rather than raised when this fails too, so the
    caller still answers with why the save was refused.
    """
    try:
        _write_dob(request, owner, previous)
    except Exception:
        logger.exception("Could not undo a refused date-of-birth save for %s", sanitise_log_value(owner))


def _resolve_settings_owner(request: Request, owner: str, identity: Optional[str]) -> tuple[str, Path]:
    """Canonical owner name and accounts root, once the caller is authorised for them."""
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    name = owner_dir.name if owner_dir is not None else owner
    ensure_owner_access(identity, name, accounts_root)
    if owner_dir is None:
        raise HTTPException(status_code=404, detail="Owner not found")
    return name, accounts_root


@router.put("/pension/profile")
def put_pension_profile(
    request: Request,
    body: PensionProfileUpdate,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Record ``owner``'s date of birth and return the age facts it gives.

    The forecast cannot run without one, and a new owner starts with none
    (#12078). 409 if the date read back differs, as it does where a read-only
    copy of the owner's details takes precedence over the writable one.
    """
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    if not _EARLIEST_DOB <= body.dob <= date.today():
        raise HTTPException(status_code=400, detail="dob must be a past date")
    previous = _write_dob(request, name, body.dob.isoformat())
    dob, current_age = _load_dob(name, accounts_root)
    if dob != body.dob.isoformat():
        # Put the old value back, so a refused save leaves nothing behind.
        _undo_dob(request, name, previous)
        raise HTTPException(status_code=409, detail="The owner's details cannot be updated here")
    return {
        "dob": dob,
        "current_age": current_age,
        "state_pension_age": state_pension_age_uk(dob),
        "pension_access_age": pension_access_age(dob),
    }


def _unreadable_settings(exc: SettingsUnreadableError) -> HTTPException:
    logger.warning("Pension forecast settings unreadable: %s", sanitise_log_value(exc))
    return HTTPException(status_code=409, detail="Owner settings file is unreadable; fix or remove it")


def _write_partner_link(
    owner: str,
    other: Optional[str],
    link: Optional[str],
    accounts_root,
    identity: Optional[str],
) -> None:
    """Point ``other``'s saved partner at ``owner``, or clear the link they no longer hold.

    The budget is one household figure saved on both people, so a link held by
    one of them alone showed the whole household budget against the other's
    salary alone when they were selected (#11570). A partner with no folder, no
    access or unreadable settings is left untouched: the owner's own save has
    already landed.

    Policy when linking to a partner already linked to a third party: the new
    link wins (the owner chose it explicitly) and the third party's side is
    cleared if, and only if, it still points at that partner, so no one-way
    dangling link is left behind (#11583). Clearing (``link is None``) only
    undoes our own link; a third party's own choice is left alone.
    """
    if not other or other == owner:
        return
    other_dir = resolve_owner_directory(accounts_root, other)
    if other_dir is None:
        return
    try:
        ensure_owner_access(identity, other_dir.name, accounts_root)
    except HTTPException:
        return
    try:
        settings = load_pension_settings(other_dir.name, accounts_root)
    except SettingsUnreadableError as exc:
        logger.warning("Partner link not saved for %s: %s", sanitise_log_value(other_dir.name), sanitise_log_value(exc))
        return
    # Clearing only undoes our own link; their own choice is left alone.
    if settings.partner == link or (link is None and settings.partner != owner):
        return
    displaced = settings.partner if link is not None else None
    settings.partner = link
    try:
        save_pension_settings(other_dir.name, settings, accounts_root)
    except SettingsUnreadableError as exc:
        logger.warning("Partner link not saved for %s: %s", sanitise_log_value(other_dir.name), sanitise_log_value(exc))
        return
    if displaced and displaced not in (owner, other_dir.name):
        # Undo the third party's link back to ``other`` (a no-op if they point elsewhere).
        _write_partner_link(other_dir.name, displaced, None, accounts_root, identity)


@router.get("/pension/settings")
def get_pension_settings(
    request: Request,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """The forecast form inputs ``owner`` has saved; ``{}`` when none."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    try:
        return load_pension_settings(name, accounts_root).to_dict()
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc


@router.put("/pension/settings")
def put_pension_settings(
    request: Request,
    body: PensionForecastSettings,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Replace ``owner``'s saved forecast form inputs, and link a partner both ways."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    try:
        previous = load_pension_settings(name, accounts_root)
        save_pension_settings(name, body, accounts_root)
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc
    if previous.partner != body.partner:
        _write_partner_link(name, previous.partner, None, accounts_root, identity)
        _write_partner_link(name, body.partner, name, accounts_root, identity)
    return body.to_dict()


@router.get("/pension/forecast")
def pension_forecast(
    request: Request,
    owner: str = Query(..., description="Portfolio owner"),
    death_age: int = Query(..., ge=0),
    state_pension_annual: float | None = Query(None, ge=0),
    db_income_annual: float | None = Query(None, ge=0),
    db_normal_retirement_age: int | None = Query(None, ge=0),
    contribution_annual: float | None = Query(None, ge=0),
    contribution_monthly: float | None = Query(None, ge=0),
    investment_growth_pct: float = Query(5.0),
    desired_income_annual: float | None = Query(None, ge=0),
    # Annotated (rather than `= Query(None)`) so direct Python callers that
    # omit it get a real None instead of a Query sentinel.
    retirement_age: Annotated[
        int | None,
        Query(
            ge=0,
            le=100,
            description="Age you plan to stop work; defaults to your UK state pension age",
        ),
    ] = None,
    db_pension: Annotated[
        list[str] | None,
        Query(max_length=20, description="A defined benefit pension as 'annual_income:age'; repeatable"),
    ] = None,
    pension_pot_gbp: Annotated[
        float | None,
        Query(
            ge=0,
            allow_inf_nan=False,
            description="Start from this pot instead of today's holdings (what-if runs such as #12079's split)",
        ),
    ] = None,
    identity: Optional[str] = Depends(get_active_user),
):
    """Forecast ``owner``'s retirement income; the caller must be authorised for ``owner`` (#11346).

    Pot figures are in today's money at :data:`DEFAULT_INFLATION_PCT` (#11565).
    """
    accounts_root = resolve_accounts_root(request)
    ensure_owner_access(identity, owner, accounts_root)
    return forecast_for_owner(
        owner,
        accounts_root,
        death_age=death_age,
        state_pension_annual=state_pension_annual,
        db_income_annual=db_income_annual,
        db_normal_retirement_age=db_normal_retirement_age,
        contribution_annual=contribution_annual,
        contribution_monthly=contribution_monthly,
        investment_growth_pct=investment_growth_pct,
        desired_income_annual=desired_income_annual,
        retirement_age=retirement_age,
        db_pension=db_pension,
        inflation_pct=DEFAULT_INFLATION_PCT,
        pension_pot_gbp=pension_pot_gbp,
        reuse_recent_portfolio=True,
    )


def _parse_db_pensions(values: list[str]) -> list[dict]:
    """``"annual_income:normal_retirement_age"`` strings as forecast inputs."""
    pensions = []
    for value in values:
        income_text, _, age_text = value.partition(":")
        try:
            income, age = float(income_text), int(age_text)
        except ValueError:
            income, age = -1.0, -1
        if not (math.isfinite(income) and income >= 0 and 0 <= age <= 100):
            raise HTTPException(status_code=400, detail="db_pension must be 'annual_income:age'")
        pensions.append({"annual_income_gbp": income, "normal_retirement_age": age})
    return pensions


def forecast_for_owner(
    owner: str,
    accounts_root,
    *,
    death_age: int,
    state_pension_annual: float | None = None,
    db_income_annual: float | None = None,
    db_normal_retirement_age: int | None = None,
    contribution_annual: float | None = None,
    contribution_monthly: float | None = None,
    investment_growth_pct: float = 5.0,
    desired_income_annual: float | None = None,
    retirement_age: int | None = None,
    db_pension: list[str] | None = None,
    inflation_pct: float = 0.0,
    pension_pot_gbp: float | None = None,
    reuse_recent_portfolio: bool = False,
) -> dict:
    """The ``/pension/forecast`` result for ``owner``, without the route's owner-access check.

    For callers that have already checked access or run as a system job, such
    as the retirement readiness monitor (backend/retirement/readiness.py,
    #10510). Pot figures are nominal unless ``inflation_pct`` is given (the
    readiness run deflates them itself). Raises ``HTTPException`` for bad
    input, as the route does.

    ``pension_pot_gbp`` replaces the pot read from the owner's holdings, so a
    caller can project an earlier or hypothetical pot with the same arithmetic
    (#12079 re-runs a stored plan with the pot it had then).

    ``reuse_recent_portfolio`` takes the pot from a build another request for
    this caller made in the last minute (#12122). System jobs leave it off:
    they compare runs, so each must read the holdings as they are. A given
    ``pension_pot_gbp`` reads no holdings, so it makes no difference then.
    """
    dob, current_age = _load_dob(owner, accounts_root)

    state_pension_age = state_pension_age_uk(dob)
    state_pension_starts = state_pension_date(dob)
    if retirement_age is None:
        retirement_age = state_pension_age
    elif retirement_age < int(current_age):
        raise HTTPException(status_code=400, detail="retirement_age must not be before current_age")
    # Retiring before the pot can be drawn is allowed: that stretch is funded
    # from other savings, so the forecast pays no pot income until the plan's
    # pension access date rather than promising money the scheme cannot pay
    # (#11608).
    if death_age <= retirement_age:
        raise HTTPException(status_code=400, detail="death_age must exceed retirement_age")

    # Keep the simulated forecast slightly beyond retirement to align with the
    # downstream planner assumptions even when the caller supplies a minimal
    # valid death age.
    forecast_death_age = max(death_age, retirement_age + 1)

    portfolio_args: tuple[object, ...] = ()
    portfolio_kwargs: dict[str, object] = {}

    try:
        builder_signature = inspect.signature(build_owner_portfolio)
    except (TypeError, ValueError):
        builder_signature = None

    if builder_signature is not None:
        parameters = builder_signature.parameters
        if "accounts_root" in parameters:
            portfolio_kwargs["accounts_root"] = accounts_root
        elif "root" in parameters:
            portfolio_kwargs["root"] = accounts_root
        elif accounts_root is not None:
            positional = [
                param
                for param in parameters.values()
                if param.kind
                in (
                    inspect.Parameter.POSITIONAL_ONLY,
                    inspect.Parameter.POSITIONAL_OR_KEYWORD,
                )
            ]
            if len(positional) > 1:
                portfolio_args = (accounts_root,)
    elif accounts_root is not None:
        portfolio_args = (accounts_root,)

    if pension_pot_gbp is not None:
        # A given pot reads no accounts, so the response lists none.
        pension_pot = float(pension_pot_gbp)
        pot_accounts: list[dict[str, Any]] | None = None
    else:
        try:
            # The page's route reuses the build its portfolio request just made.
            portfolio = cached_owner_portfolio(
                owner,
                accounts_root,
                lambda: build_owner_portfolio(owner, *portfolio_args, **portfolio_kwargs),
                reuse_cached=reuse_recent_portfolio,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        pension_pot = dc_pension_pot_gbp(portfolio.get("accounts", []))
        pot_accounts = dc_pension_pot_accounts(portfolio.get("accounts", []))

    db_pensions = _parse_db_pensions(db_pension or [])
    if db_income_annual is not None and db_normal_retirement_age is not None:
        db_pensions.append(
            {
                "annual_income_gbp": db_income_annual,
                "normal_retirement_age": db_normal_retirement_age,
            }
        )

    annual_contribution = (
        (contribution_monthly or 0.0) * 12 if contribution_monthly is not None else contribution_annual or 0.0
    )

    try:
        result = forecast_pension(
            dob=dob,
            retirement_age=retirement_age,
            death_age=forecast_death_age,
            db_pensions=db_pensions,
            state_pension_annual=state_pension_annual,
            contribution_annual=annual_contribution,
            investment_growth_pct=investment_growth_pct,
            desired_income_annual=desired_income_annual,
            initial_pot=pension_pot,
            state_pension_age=state_pension_age,
            state_pension_starts=state_pension_starts,
            inflation_pct=inflation_pct,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    result.update(
        {
            "retirement_age": retirement_age,
            "current_age": current_age,
            "dob": dob,
            "pension_pot_gbp": pension_pot,
            # A pension recorded in this metadata file is not read, so the page
            # has to say it is missing from the pot (#11572).
            "unread_pension_records": unread_pension_records(resolve_owner_directory(accounts_root, owner)),
        }
    )
    if pot_accounts is not None:
        result["pension_pot_accounts"] = pot_accounts
    return result
