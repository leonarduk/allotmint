# backend/routes/plan_verdict.py
"""Stored retirement-plan verdicts for the since-last-visit digest (#12079).

``GET /plan-verdict/{owner}/baseline`` returns the snapshot this visit is
compared with, and the money paid into and out of each of its people's pension
pots and savings since it was taken (the ledger part of the change).
``POST /plan-verdict/{owner}`` records this visit's snapshot. Storage and the
rules for which snapshot is the baseline live in
:mod:`backend.common.plan_verdict`.

Access follows ``/plan-brief/{owner}``: the owner must exist and the caller
must pass :func:`backend.common.authz.ensure_owner_access`. A demo session
never writes (``stored: false``).
"""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Annotated, Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from backend.auth import get_active_user, is_demo_request
from backend.common import plan_verdict
from backend.common.authz import ensure_owner_access
from backend.common.errors import PermissionDeniedError, raise_owner_not_found
from backend.plan_brief.drift import load_owner_transactions
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory

router = APIRouter(prefix="/plan-verdict", tags=["plan-verdict"])

#: A saved plan's inputs are a few kilobytes; this bounds a stored snapshot.
MAX_INPUTS_BYTES = 64 * 1024

Money = Annotated[float, Field(allow_inf_nan=False)]
Year = Annotated[int, Field(ge=1900, le=2300)]


class VerdictIn(BaseModel):
    """The figures behind the verdict, as ``savingsOutlook`` worked them out."""

    run_out_year: Optional[Year] = None
    end_year: Year
    #: Savings plus the pension pots that can be drawn, before any tax, at the
    #: plan's lowest point: what Pension Forecast states for it (#12119).
    #: The older ``lowest_balance_gbp`` is deliberately not accepted: it is savings
    #: alone. A page loaded before the rename gets a 422, which it only logs.
    lowest_money_gbp: Money
    lowest_year: Year
    starting_savings_gbp: Money
    pension_pots_gbp: Money


class ChangeIn(BaseModel):
    """The change from the baseline; ``parts_gbp`` is null when it could not be split."""

    previous_recorded_at: str = Field(max_length=64)
    change_gbp: Money
    parts_gbp: Optional[Dict[str, Money]] = None

    @field_validator("parts_gbp")
    @classmethod
    def _known_parts(cls, value: Optional[Dict[str, float]]) -> Optional[Dict[str, float]]:
        # Every cause, as the browser always sends them, so the stored parts add up.
        if value is not None and set(value) != set(plan_verdict.PART_KEYS):
            raise ValueError(f"parts_gbp needs exactly the keys {plan_verdict.PART_KEYS}")
        return value


class SnapshotIn(BaseModel):
    verdict: VerdictIn
    inputs: Dict[str, Any]
    change: Optional[ChangeIn] = None
    #: Keys of the plan status gaps on this visit (#12188); None when not all were checked.
    checks: Optional[Annotated[list[Annotated[str, Field(max_length=200)]], Field(max_length=200)]] = None

    @field_validator("inputs")
    @classmethod
    def _bounded(cls, value: Dict[str, Any]) -> Dict[str, Any]:
        if len(json.dumps(value, default=str)) > MAX_INPUTS_BYTES:
            raise ValueError("inputs too large")
        return value


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _resolve_owner(request: Request, owner: str, identity: Optional[str]) -> Tuple[str, Path]:
    """Canonical owner id and accounts root, after the owner-access check."""
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir is None:
        raise_owner_not_found(owner)
    assert owner_dir is not None  # raise_owner_not_found always raises; narrows the type for mypy
    ensure_owner_access(identity, owner_dir.name, accounts_root)
    return owner_dir.name, accounts_root


def _flows(
    person: str, identity: Optional[str], accounts_root: Path, after: dt.date, until: dt.date
) -> Optional[Dict[str, Any]]:
    """``person``'s flows since ``after``; None when they are gone or not the caller's to read."""
    person_dir = resolve_owner_directory(accounts_root, person)
    if person_dir is None:
        return None
    try:
        ensure_owner_access(identity, person_dir.name, accounts_root)
    except PermissionDeniedError:
        return None
    transactions = load_owner_transactions(accounts_root, person_dir.name)
    return plan_verdict.account_flows_between(transactions, after, until)


def _people(snapshot: Dict[str, Any]) -> list[str]:
    people = (snapshot.get("inputs") or {}).get("people") or []
    return [str(p["owner"]) for p in people if isinstance(p, dict) and isinstance(p.get("owner"), str)]


@router.get("/{owner}/baseline")
def get_baseline(owner: str, request: Request, identity: Optional[str] = Depends(get_active_user)) -> Dict[str, Any]:
    owner, accounts_root = _resolve_owner(request, owner, identity)
    now = _now()
    snapshot = plan_verdict.baseline(owner, accounts_root.parent, now)
    flows: Dict[str, Optional[Dict[str, Any]]] = {}
    if snapshot is not None:
        after = dt.date.fromisoformat(str(snapshot["as_of"]))
        flows = {person: _flows(person, identity, accounts_root, after, now.date()) for person in _people(snapshot)}
    return {"baseline": snapshot, "flows": flows}


@router.post("/{owner}")
def record_snapshot(
    owner: str, body: SnapshotIn, request: Request, identity: Optional[str] = Depends(get_active_user)
) -> Dict[str, Any]:
    owner, accounts_root = _resolve_owner(request, owner, identity)
    if is_demo_request():
        return {"stored": False, "recorded_at": None}
    try:
        stored = plan_verdict.save_snapshot(owner, accounts_root.parent, body.model_dump(), _now())
    except plan_verdict.VerdictStoreUnavailable as exc:
        # The history is there but unreadable: storing now would replace it.
        raise HTTPException(status_code=503, detail="Stored verdicts unavailable; nothing was stored") from exc
    return {"stored": True, "recorded_at": stored["recorded_at"]}
