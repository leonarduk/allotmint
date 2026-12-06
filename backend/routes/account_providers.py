"""The shared list of account providers (#11643).

Any signed-in user may read it, and naming a new provider on an account adds it
(``POST /accounts`` and ``PATCH /accounts/{owner}/{account}``). Managing the
list itself changes what every household user sees, including where its links
lead, so those routes are for the deployment admin.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from backend.auth import is_demo_request
from backend.common.account_providers import (
    PROVIDER_NAME_MAX_LENGTH,
    PROVIDER_URL_MAX_LENGTH,
    AccountsStore,
    ProvidersBusyError,
    ProvidersUnreadableError,
    append_provider,
    clean_provider_name,
    clean_provider_url,
    find_by_id,
    find_by_name,
    public_provider,
    read_providers,
    update_providers,
)
from backend.common.conditional_store import StoreUnavailable
from backend.routes._admin import require_deployment_admin
from backend.routes.transactions import _require_writable_store, accounts_using_provider, resolve_writable_store

router = APIRouter(tags=["account-providers"])

_Cleaned = TypeVar("_Cleaned")
_Result = TypeVar("_Result")

# Looked up by this name at call time, so tests can wrap it.
_accounts_using = accounts_using_provider


class ProviderCreate(BaseModel):
    """Body of ``POST /account-providers``."""

    name: str = Field(max_length=PROVIDER_NAME_MAX_LENGTH)
    url: Optional[str] = Field(default=None, max_length=PROVIDER_URL_MAX_LENGTH)

    model_config = ConfigDict(extra="forbid")


class ProviderUpdate(BaseModel):
    """Body of ``PATCH /account-providers/{provider_id}``; an omitted field is left as it is.

    ``url``: omitted leaves it, ``""`` (or blank) removes it, and an explicit
    ``null`` is refused with 422 so that it is never mistaken for either.
    """

    name: Optional[str] = Field(default=None, max_length=PROVIDER_NAME_MAX_LENGTH)
    url: Optional[str] = Field(default=None, max_length=PROVIDER_URL_MAX_LENGTH)

    model_config = ConfigDict(extra="forbid")


def _checked(clean: Callable[[str], _Cleaned], value: str) -> _Cleaned:
    try:
        return clean(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _update(store: AccountsStore, change: Callable[[List[Any]], _Result]) -> _Result:
    try:
        return update_providers(store, change)
    except ProvidersUnreadableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ProvidersBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except StoreUnavailable as exc:
        raise HTTPException(status_code=503, detail="The provider list is unavailable") from exc


def _reject_taken_name(entries: List[Any], name: str, own_id: Optional[str] = None) -> None:
    clash = find_by_name(entries, name)
    if clash and clash["id"] != own_id:
        raise HTTPException(status_code=409, detail="A provider with that name already exists")


def _require_entry(entries: List[Any], provider_id: str) -> Dict[str, Any]:
    entry = find_by_id(entries, provider_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Provider not found")
    return entry


@router.get("/account-providers")
def list_providers(request: Request) -> Dict[str, Any]:
    """Every provider, ordered by name. A demo visitor gets none: the list is the household's."""
    if is_demo_request():
        return {"providers": []}
    store, _ = resolve_writable_store(request)
    try:
        return {"providers": read_providers(store)}
    except StoreUnavailable as exc:
        raise HTTPException(status_code=503, detail="The provider list is unavailable") from exc


@router.post("/account-providers", status_code=201, dependencies=[Depends(require_deployment_admin)])
def create_provider(request: Request, payload: ProviderCreate) -> Dict[str, str]:
    """Add a provider; 409 if the name is taken, 422 for a bad name or URL."""
    name = _checked(clean_provider_name, payload.name)
    url = _checked(clean_provider_url, payload.url or "")

    def add(entries: List[Any]) -> Dict[str, Any]:
        _reject_taken_name(entries, name)
        return append_provider(entries, name, url)

    return public_provider(_update(_require_writable_store(request), add))


@router.patch("/account-providers/{provider_id}", dependencies=[Depends(require_deployment_admin)])
def update_provider(request: Request, provider_id: str, payload: ProviderUpdate) -> Dict[str, str]:
    """Rename a provider or set or clear its URL; accounts using it follow.

    ``url`` omitted leaves the URL as it is, ``""`` removes it and ``null`` is a 422.
    """
    url_given = "url" in payload.model_fields_set
    if url_given and payload.url is None:
        raise HTTPException(status_code=422, detail='url must be a string; send "" to clear it')
    name = None if payload.name is None else _checked(clean_provider_name, payload.name)
    url = _checked(clean_provider_url, payload.url) if payload.url is not None else None

    def change(entries: List[Any]) -> Dict[str, Any]:
        entry = _require_entry(entries, provider_id)
        if name is not None:
            _reject_taken_name(entries, name, own_id=provider_id)
            entry["name"] = name
        if url_given:
            if url:
                entry["url"] = url
            else:
                entry.pop("url", None)
        return entry

    return public_provider(_update(_require_writable_store(request), change))


@router.delete("/account-providers/{provider_id}", dependencies=[Depends(require_deployment_admin)])
def delete_provider(request: Request, provider_id: str) -> Dict[str, str]:
    """Remove a provider no account uses; 409 while any does, leaving them all unchanged."""
    store = _require_writable_store(request)

    def remove(entries: List[Any]) -> None:
        entry = _require_entry(entries, provider_id)
        # Counted inside the update, so it is counted again if the list changes first.
        if used := _accounts_using(store, provider_id):
            noun = "account" if used == 1 else "accounts"
            raise HTTPException(
                status_code=409,
                detail=f"Provider is used by {used} {noun}; change or clear their provider first",
            )
        entries.remove(entry)

    _update(store, remove)
    return {"status": "deleted", "id": provider_id}
