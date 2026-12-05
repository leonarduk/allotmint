"""The shared list of account providers (#11643).

Any signed-in user may read it, and naming a new provider on an account adds it
(``POST /accounts`` and ``PATCH /accounts/{owner}/{account}``). Managing the
list itself changes what every household user sees, including where its links
lead, so those routes are for the deployment admin.
"""

from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Callable, Dict, Iterator, List, Optional, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from backend.auth import is_demo_request
from backend.common.account_providers import (
    PROVIDER_NAME_MAX_LENGTH,
    PROVIDER_URL_MAX_LENGTH,
    ProvidersUnreadableError,
    append_provider,
    clean_provider_name,
    clean_provider_url,
    edit_providers,
    find_by_id,
    find_by_name,
    public_provider,
    read_providers,
)
from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
from backend.routes._admin import require_deployment_admin
from backend.routes.transactions import (
    _owner_account_documents,
    _require_writable_store,
    resolve_writable_store,
)

router = APIRouter(tags=["account-providers"])

_Cleaned = TypeVar("_Cleaned")
AccountsStore = LocalAccountsStore | S3AccountsStore


class ProviderCreate(BaseModel):
    """Body of ``POST /account-providers``."""

    name: str = Field(max_length=PROVIDER_NAME_MAX_LENGTH)
    url: Optional[str] = Field(default=None, max_length=PROVIDER_URL_MAX_LENGTH)

    model_config = ConfigDict(extra="forbid")


class ProviderUpdate(BaseModel):
    """Body of ``PATCH /account-providers/{provider_id}``; an omitted field is left as it is."""

    name: Optional[str] = Field(default=None, max_length=PROVIDER_NAME_MAX_LENGTH)
    # Blank removes the URL.
    url: Optional[str] = Field(default=None, max_length=PROVIDER_URL_MAX_LENGTH)

    model_config = ConfigDict(extra="forbid")


def _checked(clean: Callable[[str], _Cleaned], value: str) -> _Cleaned:
    try:
        return clean(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@contextmanager
def _editing(store: AccountsStore) -> Iterator[List[Any]]:
    try:
        with edit_providers(store) as entries:
            yield entries
    except ProvidersUnreadableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


def _reject_taken_name(entries: List[Any], name: str, own_id: Optional[str] = None) -> None:
    clash = find_by_name(entries, name)
    if clash and clash["id"] != own_id:
        raise HTTPException(status_code=409, detail="A provider with that name already exists")


def _require_entry(entries: List[Any], provider_id: str) -> Dict[str, Any]:
    entry = find_by_id(entries, provider_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Provider not found")
    return entry


def _accounts_using(store: AccountsStore, provider_id: str) -> int:
    """How many accounts, of any owner, refer to ``provider_id``."""
    count = 0
    for owner in store.list_owners():
        _, documents = _owner_account_documents(store, owner)
        # An account can be in both the global and the writable data: count it once.
        count += len({name.casefold() for name, doc in documents if doc.get("provider_id") == provider_id})
    return count


@router.get("/account-providers")
def list_providers(request: Request) -> Dict[str, Any]:
    """Every provider, ordered by name. A demo visitor gets none: the list is the household's."""
    if is_demo_request():
        return {"providers": []}
    store, _ = resolve_writable_store(request)
    return {"providers": read_providers(store)}


@router.post("/account-providers", status_code=201, dependencies=[Depends(require_deployment_admin)])
def create_provider(request: Request, payload: ProviderCreate) -> Dict[str, str]:
    """Add a provider; 409 if the name is taken, 422 for a bad name or URL."""
    name = _checked(clean_provider_name, payload.name)
    url = _checked(clean_provider_url, payload.url or "")
    with _editing(_require_writable_store(request)) as entries:
        _reject_taken_name(entries, name)
        entry = append_provider(entries, name, url)
    return public_provider(entry)


@router.patch("/account-providers/{provider_id}", dependencies=[Depends(require_deployment_admin)])
def update_provider(request: Request, provider_id: str, payload: ProviderUpdate) -> Dict[str, str]:
    """Rename a provider or set or clear its URL; accounts using it follow."""
    name = None if payload.name is None else _checked(clean_provider_name, payload.name)
    url = None if payload.url is None else _checked(clean_provider_url, payload.url)
    with _editing(_require_writable_store(request)) as entries:
        entry = _require_entry(entries, provider_id)
        if name is not None:
            _reject_taken_name(entries, name, own_id=provider_id)
            entry["name"] = name
        if payload.url is not None:
            if url:
                entry["url"] = url
            else:
                entry.pop("url", None)
    return public_provider(entry)


@router.delete("/account-providers/{provider_id}", dependencies=[Depends(require_deployment_admin)])
def delete_provider(request: Request, provider_id: str) -> Dict[str, str]:
    """Remove a provider no account uses; 409 while any does, leaving them all unchanged."""
    store = _require_writable_store(request)
    _require_entry(read_providers(store), provider_id)
    if used := _accounts_using(store, provider_id):
        noun = "account" if used == 1 else "accounts"
        raise HTTPException(
            status_code=409,
            detail=f"Provider is used by {used} {noun}; change or clear their provider first",
        )
    with _editing(store) as entries:
        entries.remove(_require_entry(entries, provider_id))
    return {"status": "deleted", "id": provider_id}
