import inspect
import logging
import math
from datetime import date
from pathlib import Path
from typing import Annotated, Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, ValidationError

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
from backend.common.pension_history import (
    LinkChange,
    PlanHistory,
    diff_settings,
    load_history,
    save_history,
)
from backend.common.pension_settings import (
    PensionForecastSettings,
    PlanNote,
    PlanNoteInput,
    load_pension_settings,
    load_plan_note,
    save_pension_settings,
    save_plan_note,
)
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
    changed: Optional[list[LinkChange]] = None,
) -> None:
    """Point ``other``'s saved partner at ``owner``, or clear the link they no longer hold.

    The budget is one household figure saved on both people, so a link held by
    one of them alone showed the whole household budget against the other's
    salary alone when they were selected (#11570). A partner with no folder, no
    access, a locked plan or unreadable settings is left untouched: the owner's
    own save has already landed.

    Policy when linking to a partner already linked to a third party: the new
    link wins (the owner chose it explicitly) and the third party's side is
    cleared if, and only if, it still points at that partner, so no one-way
    dangling link is left behind (#11583). Clearing (``link is None``) only
    undoes our own link; a third party's own choice is left alone.

    Each link written is added to ``changed`` and to that person's change log.
    """
    if not other or other == owner:
        return
    name = _accessible_owner(other, accounts_root, identity)
    if name is None:
        return
    try:
        settings = load_pension_settings(name, accounts_root)
        # Clearing only undoes our own link; their own choice is left alone.
        if settings.partner == link or (link is None and settings.partner != owner):
            return
        displaced = settings.partner if link is not None else None
        if not _set_partner(name, settings, link, accounts_root, changed):
            return
    except SettingsUnreadableError as exc:
        logger.warning("Partner link not saved for %s: %s", sanitise_log_value(name), sanitise_log_value(exc))
        return
    if displaced and displaced not in (owner, name):
        # Undo the third party's link back to ``other`` (a no-op if they point elsewhere).
        _write_partner_link(name, displaced, None, accounts_root, identity, changed)


def _accessible_owner(other: str, accounts_root, identity: Optional[str]) -> Optional[str]:
    """``other``'s canonical name if they exist and the caller may change them."""
    other_dir = resolve_owner_directory(accounts_root, other)
    if other_dir is None:
        return None
    try:
        ensure_owner_access(identity, other_dir.name, accounts_root)
    except HTTPException:
        return None
    return other_dir.name


def _set_partner(
    name: str,
    settings: PensionForecastSettings,
    link: Optional[str],
    accounts_root,
    changed: Optional[list[LinkChange]],
) -> bool:
    """Save ``name``'s partner and log it, unless their plan is locked."""
    history = load_history(name, accounts_root)
    if history.locked:
        return False
    before = settings.to_dict()
    old = settings.partner
    settings.partner = link
    save_pension_settings(name, settings, accounts_root)
    history.record(diff_settings(before, settings.to_dict()))
    save_history(name, history, accounts_root)
    if changed is not None:
        changed.append(LinkChange(owner=name, old=old, new=link))
    return True


def _ensure_unlocked(name: str, history: PlanHistory) -> None:
    if history.locked:
        raise HTTPException(status_code=423, detail=f"The plan for {name} is locked")


def _read_linked(name: str, accounts_root) -> Optional[tuple[PensionForecastSettings, PlanHistory]]:
    """A linked person's settings and history, or ``None`` if either cannot be read.

    No link is written to such a person, so they do not hold up the owner's save.
    """
    try:
        return load_pension_settings(name, accounts_root), load_history(name, accounts_root)
    except SettingsUnreadableError as exc:
        logger.warning("Partner link not saved for %s: %s", sanitise_log_value(name), sanitise_log_value(exc))
        return None


def _ensure_partners_unlocked(
    name: str,
    previous: Optional[str],
    new: Optional[str],
    accounts_root,
    identity: Optional[str],
) -> None:
    """Refuse a partner change that would have to rewrite someone's locked plan."""
    if previous == new:
        return
    for other, only_if_ours in ((previous, True), (new, False)):
        other_name = _accessible_owner(other, accounts_root, identity) if other else None
        if other_name is None or other_name == name:
            continue
        found = _read_linked(other_name, accounts_root)
        if found is None:
            continue
        theirs = found[0].partner
        if only_if_ours and theirs != name:
            continue
        _ensure_unlocked(other_name, found[1])
        if not only_if_ours and theirs and theirs != name:
            third = _accessible_owner(theirs, accounts_root, identity)
            linked = _read_linked(third, accounts_root) if third else None
            if third and linked and linked[0].partner == other_name:
                _ensure_unlocked(third, linked[1])


def _relink(
    name: str,
    previous: Optional[str],
    new: Optional[str],
    accounts_root,
    identity: Optional[str],
) -> list[LinkChange]:
    changed: list[LinkChange] = []
    if previous != new:
        _write_partner_link(name, previous, None, accounts_root, identity, changed)
        _write_partner_link(name, new, name, accounts_root, identity, changed)
    return changed


def _link_to_restore(
    link: LinkChange, accounts_root, identity: Optional[str]
) -> Optional[tuple[str, PensionForecastSettings, PlanHistory]]:
    """Whose partner an undo has to give back for ``link``, if anyone's."""
    name = _accessible_owner(link.owner, accounts_root, identity) if link.old else None
    found = _read_linked(name, accounts_root) if name else None
    # Left alone if they have chosen someone else since.
    if name is None or found is None or found[0].partner not in (None, link.new):
        return None
    return name, *found


def _ensure_links_unlocked(links: list[LinkChange], accounts_root, identity: Optional[str]) -> None:
    """Refuse an undo that could only give some of the partners back."""
    for link in links:
        found = _link_to_restore(link, accounts_root, identity)
        if found:
            _ensure_unlocked(found[0], found[2])


def _restore_links(links: list[LinkChange], accounts_root, identity: Optional[str]) -> None:
    """Give back the partners that an undone save had taken away from other people."""
    for link in links:
        found = _link_to_restore(link, accounts_root, identity)
        if found:
            _set_partner(found[0], found[1], link.old, accounts_root, None)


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
    """Replace ``owner``'s saved forecast form inputs, and link a partner both ways.

    The change is logged for undo (#12123); 423 when a plan it would change is locked.
    """
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    try:
        history = load_history(name, accounts_root)
        previous = load_pension_settings(name, accounts_root)
        changes = diff_settings(previous.to_dict(), body.to_dict())
        if not changes:
            return body.to_dict()
        _ensure_unlocked(name, history)
        _ensure_partners_unlocked(name, previous.partner, body.partner, accounts_root, identity)
        save_pension_settings(name, body, accounts_root)
        links = _relink(name, previous.partner, body.partner, accounts_root, identity)
        history.record(changes, links)
        save_history(name, history, accounts_root)
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc
    return body.to_dict()


@router.get("/pension/settings/history")
def get_pension_settings_history(
    request: Request,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Whether ``owner``'s plan is locked, and its recent changes, newest first."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    try:
        return load_history(name, accounts_root).view()
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc


class PlanLock(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locked: bool


@router.put("/pension/settings/lock")
def put_pension_settings_lock(
    request: Request,
    body: PlanLock,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Lock or unlock ``owner``'s saved plan."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    try:
        history = load_history(name, accounts_root)
        history.locked = body.locked
        save_history(name, history, accounts_root)
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc
    return history.view()


class UndoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: The change the caller was shown; only the latest one can be undone.
    id: str


@router.post("/pension/settings/undo")
def undo_pension_settings(
    request: Request,
    body: UndoRequest,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Put back the values ``owner``'s latest change replaced, partner links included."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    try:
        history = load_history(name, accounts_root)
        _ensure_unlocked(name, history)
        entry = history.latest_undoable()
        if entry is None or entry.id != body.id:
            raise HTTPException(status_code=409, detail="Only the latest change can be undone; reload the page")
        current = load_pension_settings(name, accounts_root)
        values = current.to_dict()
        for change in entry.changes:
            if change.old is None:
                values.pop(change.field, None)
            else:
                values[change.field] = change.old
        restored = PensionForecastSettings.model_validate(values)
        _ensure_partners_unlocked(name, current.partner, restored.partner, accounts_root, identity)
        _ensure_links_unlocked(entry.links, accounts_root, identity)
        save_pension_settings(name, restored, accounts_root)
        _relink(name, current.partner, restored.partner, accounts_root, identity)
        _restore_links(entry.links, accounts_root, identity)
        entry.undone = True
        save_history(name, history, accounts_root)
    except ValidationError as exc:
        raise HTTPException(status_code=409, detail="The earlier values are no longer valid") from exc
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc
    return {"settings": restored.to_dict(), "history": history.view()}


def _plan_note_response(note: Optional[PlanNote]) -> dict[str, Any]:
    return {"note": note.model_dump(mode="json") if note else None}


def _replace_plan_note(name: str, note: Optional[PlanNote], accounts_root: Path) -> dict[str, Any]:
    """Save or clear ``name``'s note; 423 when their plan is locked."""
    try:
        _ensure_unlocked(name, load_history(name, accounts_root))
        save_plan_note(name, note, accounts_root)
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc
    return _plan_note_response(note)


@router.get("/pension/plan-note")
def get_pension_plan_note(
    request: Request,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """``owner``'s note on their saved plan; ``{"note": null}`` when there is none."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    try:
        return _plan_note_response(load_plan_note(name, accounts_root))
    except SettingsUnreadableError as exc:
        raise _unreadable_settings(exc) from exc


@router.put("/pension/plan-note")
def put_pension_plan_note(
    request: Request,
    body: PlanNoteInput,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Save ``owner``'s note, dated today. Nothing is sent or scheduled (#12191)."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    return _replace_plan_note(name, PlanNote(**body.model_dump(), noted_on=date.today()), accounts_root)


@router.delete("/pension/plan-note")
def delete_pension_plan_note(
    request: Request,
    owner: str = Query(..., description="Portfolio owner"),
    identity: Optional[str] = Depends(get_active_user),
):
    """Clear ``owner``'s note."""
    name, accounts_root = _resolve_settings_owner(request, owner, identity)
    return _replace_plan_note(name, None, accounts_root)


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
