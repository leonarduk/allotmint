"""Household property and mortgages (#11786).

Information the household records for itself; none of it enters holdings,
performance, compliance or pension calculations. A property is visible only to
a caller who may access **every** owner named on it (as owner or as liable for
a mortgage), and may be changed only by such a caller.
"""

from __future__ import annotations

from datetime import date
from typing import Any, Callable, Dict, List, Optional, TypeVar

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.auth import get_active_user, is_demo_request
from backend.common.authz import PermissionDeniedError, ensure_owner_access
from backend.common.conditional_store import StoreUnavailable
from backend.common.mortgage import liable_mortgages, oldest_balance_date, projected_balances
from backend.common.property import (
    Property,
    PropertyBusyError,
    PropertyUnreadableError,
    add_balance,
    add_valuation,
    find_by_id,
    property_history,
    read_properties,
    summarise_property,
    update_properties,
    with_ids,
)
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory
from backend.routes.transactions import _require_writable_store, resolve_writable_store

router = APIRouter(tags=["property"])

_Result = TypeVar("_Result")
_UNAVAILABLE = "The property list is unavailable"


def _may_access(identity: Optional[str], owners: List[str], accounts_root) -> bool:
    try:
        for owner in owners:
            ensure_owner_access(identity, owner, accounts_root)
    except (PermissionDeniedError, FileNotFoundError):
        return False
    return True


def _entry_owners(entry: Dict[str, Any]) -> List[str]:
    return Property.model_validate(entry).named_owners()


def _check_owners(prop: Property, identity: Optional[str], accounts_root) -> None:
    """422 for an owner who does not exist; 403 when the caller may not act for one."""
    owners = prop.named_owners()
    missing = [o for o in owners if resolve_owner_directory(accounts_root, o) is None]
    if missing:
        raise HTTPException(status_code=422, detail=f"Unknown owner: {', '.join(sorted(missing))}")
    # Canonicalise the casing to the on-disk owner name before storing.
    for share in [*prop.owners, *(s for m in prop.mortgages for s in m.liable)]:
        directory = resolve_owner_directory(accounts_root, share.owner)
        share.owner = directory.name if directory is not None else share.owner
    if not _may_access(identity, owners, accounts_root):
        raise HTTPException(status_code=403, detail="You may not manage property for one of these owners")


def _parsed(body: Dict[str, Any]) -> Property:
    """``body`` as a :class:`Property`; 422 with readable messages when it is not.

    Validated here rather than as the route's body type so the messages the
    model's own checks give (such as a split not adding to 100) come back as
    plain text.
    """
    try:
        return Property.model_validate(body)
    except ValidationError as exc:
        problems = [
            f"{'.'.join(str(p) for p in e['loc'])}: {str(e['msg']).removeprefix('Value error, ')}" for e in exc.errors()
        ]
        raise HTTPException(status_code=422, detail="; ".join(problems)) from exc


def _update(store, change: Callable[[List[Any]], _Result]) -> _Result:
    try:
        return update_properties(store, change)
    except PropertyUnreadableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except PropertyBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StoreUnavailable as exc:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE) from exc


@router.get("/property")
def list_property(request: Request, identity: Optional[str] = Depends(get_active_user)) -> Dict[str, Any]:
    """The household's properties the caller may see, ordered by name.

    ``writable`` says whether this deployment can save changes (a read-only
    demo dataset cannot), so the page can say so instead of failing on save.
    """
    if is_demo_request():
        return {"properties": [], "writable": False}
    store, _ = resolve_writable_store(request)
    accounts_root = resolve_accounts_root(request)
    try:
        entries = read_properties(store)
    except StoreUnavailable as exc:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE) from exc
    visible = [e for e in entries if _may_access(identity, _entry_owners(e), accounts_root)]
    return {"properties": visible, "writable": not getattr(store, "is_global", False)}


@router.get("/property/mortgage-projection")
def mortgage_projection(
    request: Request,
    owner: List[str] = Query(..., min_length=1, max_length=20, description="Owner(s) in view; repeat for a household"),
    through_year: Optional[int] = Query(None, ge=2000, le=2200),
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    """Outstanding mortgage balance at each year-end for ``owner``(s), from the recorded terms.

    Each mortgage counts for the share the named owners are liable for. The
    rate is taken as recorded and is not forecast (see
    :mod:`backend.common.mortgage`). ``series`` is empty when none of them has
    a mortgage, so the caller can leave the line out.
    """
    this_year = date.today().year
    last_year = through_year if through_year is not None else this_year + 40
    if last_year < this_year or last_year - this_year > 80:
        raise HTTPException(status_code=422, detail="through_year must be within 80 years of now")
    accounts_root = resolve_accounts_root(request)
    for name in owner:
        if resolve_owner_directory(accounts_root, name) is None:
            raise HTTPException(status_code=404, detail="Owner not found")
    if not _may_access(identity, list(owner), accounts_root):
        raise HTTPException(status_code=403, detail="Forbidden")
    empty: Dict[str, Any] = {"series": [], "mortgage_count": 0, "oldest_balance_date": None, "rates": []}
    if is_demo_request():
        return empty
    store, _ = resolve_writable_store(request)
    try:
        entries = read_properties(store)
    except StoreUnavailable as exc:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE) from exc
    properties = [Property.model_validate(e) for e in entries if _may_access(identity, _entry_owners(e), accounts_root)]
    mortgages = liable_mortgages(properties, list(owner))
    if not mortgages:
        return empty
    oldest = oldest_balance_date(mortgages)
    balances = projected_balances(properties, list(owner), this_year, last_year)
    return {
        "series": [{"year": year, "balance_gbp": value} for year, value in balances.items()],
        "mortgage_count": len(mortgages),
        "oldest_balance_date": oldest.isoformat() if oldest else None,
        "rates": [{"lender": m.lender, "rate_pct": m.interest_rate_pct, "rate_type": m.rate_type} for m in mortgages],
    }


@router.get("/property/summary")
def property_summary(
    request: Request,
    owner: List[str] = Query(..., min_length=1, max_length=50, description="Owners in the group being viewed"),
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    """House value less mortgage balance for ``owner``(s), each weighted by their share.

    Used by the group page's optional "Include property" figure. Information
    only: nothing here enters holdings, performance or any investment total.
    ``properties`` is empty when the owners hold none.
    """
    accounts_root = resolve_accounts_root(request)
    for name in owner:
        if resolve_owner_directory(accounts_root, name) is None:
            raise HTTPException(status_code=404, detail="Owner not found")
    if not _may_access(identity, list(owner), accounts_root):
        raise HTTPException(status_code=403, detail="Forbidden")
    if is_demo_request():
        return summarise_property([], list(owner))
    store, _ = resolve_writable_store(request)
    try:
        entries = read_properties(store)
    except StoreUnavailable as exc:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE) from exc
    properties = [Property.model_validate(e) for e in entries if _may_access(identity, _entry_owners(e), accounts_root)]
    return summarise_property(properties, list(owner))


@router.get("/property/history")
def property_history_series(
    request: Request,
    owner: List[str] = Query(..., min_length=1, max_length=50, description="Owners in the group being viewed"),
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    """Worth over time (house value less mortgage) for ``owner``(s) from the recorded history.

    A step series built only from the dated values and balances the household
    entered: each date uses the most recent figure on or before it, with no
    interpolation. Information only; ``series`` is empty when none is held.
    """
    accounts_root = resolve_accounts_root(request)
    for name in owner:
        if resolve_owner_directory(accounts_root, name) is None:
            raise HTTPException(status_code=404, detail="Owner not found")
    if not _may_access(identity, list(owner), accounts_root):
        raise HTTPException(status_code=403, detail="Forbidden")
    if is_demo_request():
        return {"series": []}
    store, _ = resolve_writable_store(request)
    try:
        entries = read_properties(store)
    except StoreUnavailable as exc:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE) from exc
    properties = [Property.model_validate(e) for e in entries if _may_access(identity, _entry_owners(e), accounts_root)]
    return {"series": property_history(properties, list(owner))}


@router.post("/property", status_code=201)
def create_property(
    request: Request, payload: Dict[str, Any] = Body(...), identity: Optional[str] = Depends(get_active_user)
) -> Dict[str, Any]:
    """Add a property (with its mortgages)."""
    body = _parsed(payload)
    store = _require_writable_store(request)
    _check_owners(body, identity, resolve_accounts_root(request))

    def add(entries: List[Any]) -> Dict[str, Any]:
        if len(entries) >= 50:
            raise HTTPException(status_code=409, detail="Too many properties recorded")
        entry = with_ids(body)
        entries.append(entry)
        return entry

    return _update(store, add)


@router.put("/property/{property_id}")
def replace_property(
    request: Request,
    property_id: str,
    payload: Dict[str, Any] = Body(...),
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    """Replace a property and its mortgages with ``body``."""
    body = _parsed(payload)
    store = _require_writable_store(request)
    accounts_root = resolve_accounts_root(request)
    _check_owners(body, identity, accounts_root)

    def change(entries: List[Any]) -> Dict[str, Any]:
        existing = find_by_id(entries, property_id)
        if existing is None:
            raise HTTPException(status_code=404, detail="Property not found")
        # Whoever is on the stored version must also be allowed to change it.
        if not _may_access(identity, _entry_owners(existing), accounts_root):
            raise HTTPException(status_code=403, detail="You may not manage this property")
        entry = with_ids(body, existing)
        entries[entries.index(existing)] = entry
        return entry

    return _update(store, change)


@router.delete("/property/{property_id}")
def delete_property(
    request: Request, property_id: str, identity: Optional[str] = Depends(get_active_user)
) -> Dict[str, str]:
    """Remove a property and its mortgages."""
    store = _require_writable_store(request)
    accounts_root = resolve_accounts_root(request)

    def remove(entries: List[Any]) -> None:
        existing = find_by_id(entries, property_id)
        if existing is None:
            raise HTTPException(status_code=404, detail="Property not found")
        if not _may_access(identity, _entry_owners(existing), accounts_root):
            raise HTTPException(status_code=403, detail="You may not manage this property")
        entries.remove(existing)

    _update(store, remove)
    return {"status": "deleted", "id": property_id}


class ValuationBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: date
    value_gbp: float = Field(ge=0, le=1_000_000_000, allow_inf_nan=False)


class BalanceBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: date
    balance_gbp: float = Field(ge=0, le=1_000_000_000, allow_inf_nan=False)


def _record_point(request: Request, property_id: str, identity: Optional[str], apply) -> Dict[str, Any]:
    """Add one dated figure to a stored property; the history is kept, never overwritten (#11812)."""
    store = _require_writable_store(request)
    accounts_root = resolve_accounts_root(request)

    def change(entries: List[Any]) -> Dict[str, Any]:
        existing = find_by_id(entries, property_id)
        if existing is None:
            raise HTTPException(status_code=404, detail="Property not found")
        if not _may_access(identity, _entry_owners(existing), accounts_root):
            raise HTTPException(status_code=403, detail="You may not manage this property")
        try:
            entry = apply(existing)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Mortgage not found") from exc
        except ValidationError as exc:
            detail = str(exc.errors()[0]["msg"]).removeprefix("Value error, ") if exc.errors() else "Invalid"
            raise HTTPException(status_code=422, detail=detail) from exc
        entries[entries.index(existing)] = entry
        return entry

    return _update(store, change)


@router.post("/property/{property_id}/valuations")
def record_valuation(
    request: Request,
    property_id: str,
    body: ValuationBody,
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    """Record a value on a date; a value already on that date is replaced, others are kept."""
    return _record_point(request, property_id, identity, lambda e: add_valuation(e, body.date, body.value_gbp))


@router.post("/property/{property_id}/mortgages/{mortgage_id}/balances")
def record_balance(
    request: Request,
    property_id: str,
    mortgage_id: str,
    body: BalanceBody,
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    """Record a mortgage balance on a date; a balance already on that date is replaced, others are kept."""
    return _record_point(
        request, property_id, identity, lambda e: add_balance(e, mortgage_id, body.date, body.balance_gbp)
    )
