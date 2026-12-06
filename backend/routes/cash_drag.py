"""Cash-drag and rate monitor API (#11671).

``GET /cash-drag/{owner}`` is the read-only report
(:func:`backend.cash_drag.report.build_report`). The one write is the owner's
own reserve: cash an account holds on purpose, kept in their ``settings.json``.
"""

from __future__ import annotations

import logging
from datetime import date
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from backend.auth import get_active_user
from backend.cash_drag.foregone import DEFAULT_WINDOW_DAYS, MAX_WINDOW_DAYS
from backend.cash_drag.rates import Access
from backend.cash_drag.report import DEFAULT_ACCESS, build_report
from backend.cash_drag.reserves import set_reserve
from backend.common.account_models import is_account_file_stem
from backend.common.account_providers import ProvidersUnreadableError, read_providers
from backend.common.authz import ensure_owner_access
from backend.common.conditional_store import StoreUnavailable
from backend.common.errors import raise_owner_not_found
from backend.common.settings_file import SettingsUnreadableError
from backend.logging_setup import sanitise_log_value
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory
from backend.routes.transactions import resolve_writable_store

router = APIRouter(tags=["cash-drag"])
logger = logging.getLogger(__name__)

_UNREADABLE = "Owner settings file is unreadable; fix or remove it to use the cash-drag report"
MAX_RESERVE_GBP = 1_000_000_000


class ReserveInput(BaseModel):
    """Body of ``PUT /cash-drag/{owner}/reserves/{account}``; zero removes the reserve."""

    model_config = ConfigDict(extra="forbid")

    amount_gbp: float = Field(ge=0, le=MAX_RESERVE_GBP, allow_inf_nan=False)


def _resolve_owner(request: Request, owner: str, identity: Optional[str]) -> Tuple[str, Path]:
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir is None:
        raise_owner_not_found(owner)
    assert owner_dir is not None  # raise_owner_not_found always raises; narrows the type for mypy
    ensure_owner_access(identity, owner_dir.name, accounts_root)
    return owner_dir.name, accounts_root


def _provider_names(request: Request) -> Dict[str, str]:
    """Provider id -> name. Without the list, no account is matched to a provider."""
    try:
        store, _ = resolve_writable_store(request)
        return {entry["id"]: entry["name"] for entry in read_providers(store)}
    except (ProvidersUnreadableError, StoreUnavailable, OSError) as exc:
        logger.warning("Cash drag has no provider list: %s", sanitise_log_value(exc))
        return {}


@router.get("/cash-drag/{owner}")
def get_cash_drag(
    owner: str,
    request: Request,
    as_of: Optional[date] = None,
    access: Access = DEFAULT_ACCESS,
    max_age_days: Optional[int] = Query(default=None, ge=1, le=3650),
    days: int = Query(default=DEFAULT_WINDOW_DAYS, ge=1, le=MAX_WINDOW_DAYS),
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    owner, accounts_root = _resolve_owner(request, owner, identity)
    try:
        return build_report(
            owner,
            accounts_root,
            as_of=as_of,
            access=access,
            max_age_days=max_age_days,
            providers=_provider_names(request),
            window_days=days,
        )
    except SettingsUnreadableError as exc:
        raise HTTPException(status_code=409, detail=_UNREADABLE) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Owner not found") from exc


@router.put("/cash-drag/{owner}/reserves/{account}")
def put_reserve(
    owner: str,
    account: str,
    body: ReserveInput,
    request: Request,
    identity: Optional[str] = Depends(get_active_user),
) -> Dict[str, Any]:
    owner, accounts_root = _resolve_owner(request, owner, identity)
    # Only an account the owner has: the id must match an account file stem (case aside).
    stems = {path.stem.lower() for path in (accounts_root / owner).glob("*.json") if is_account_file_stem(path.stem)}
    if account.lower() not in stems:
        raise HTTPException(status_code=404, detail="No account with that id")
    try:
        reserves = set_reserve(owner, account, body.amount_gbp, accounts_root)
    except SettingsUnreadableError as exc:
        raise HTTPException(status_code=409, detail=_UNREADABLE) from exc
    return {"account": account.lower(), "amount_gbp": reserves.get(account.lower(), 0.0)}
