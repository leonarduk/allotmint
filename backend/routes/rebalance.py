# backend/routes/rebalance.py
from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from backend.auth import get_active_user
from backend.common import portfolio as portfolio_mod
from backend.common.account_identity import is_closed
from backend.common.allocation_policy import (
    SettingsUnreadableError,
    carry_cash_with_short_gilts,
    load_allocation_policy,
    parse_policy,
    save_allocation_policy,
)
from backend.common.authz import ensure_owner_access
from backend.common.errors import raise_owner_not_found
from backend.common.holding_age import annotate_days_held, load_account_start_dates
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY
from backend.common.rebalance_plan import build_plan, latest_price_times
from backend.common.sleeve_plan import build_sleeved_plan, sleeve_new_cash
from backend.common.sleeves import CORE_ID, load_sleeves
from backend.common.strategies import active_strategy
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory

router = APIRouter(tags=["rebalance"])


class AllocationPolicyBody(BaseModel):
    targets: Dict[str, float] = {}
    tolerance_pct: Optional[float] = None
    cash_with_short_gilts: Optional[bool] = None
    commodity_equities_as_commodity: Optional[bool] = None
    group_positions_by_ticker: Optional[bool] = None


def _resolve_owner(request: Request, owner: str, identity: Optional[str]) -> Tuple[str, Path]:
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir is None:
        raise_owner_not_found(owner)
    ensure_owner_access(identity, owner_dir.name, accounts_root)
    return owner_dir.name, accounts_root


def _load_portfolio(owner: str, accounts_root: Path) -> Dict[str, Any]:
    try:
        # Stems give each account a stable id across the plan/new-cash requests (#9496).
        return portfolio_mod.build_owner_portfolio(owner, accounts_root, include_account_stem=True)
    except FileNotFoundError:
        raise_owner_not_found(owner)


@router.get("/rebalance/{owner}/policy")
def get_policy(owner: str, request: Request, identity: Optional[str] = Depends(get_active_user)):
    owner, accounts_root = _resolve_owner(request, owner, identity)
    return load_allocation_policy(owner, accounts_root).to_dict()


@router.put("/rebalance/{owner}/policy")
def put_policy(
    owner: str,
    body: AllocationPolicyBody,
    request: Request,
    identity: Optional[str] = Depends(get_active_user),
):
    owner, accounts_root = _resolve_owner(request, owner, identity)
    data = body.model_dump(exclude_none=True)
    try:
        policy = parse_policy(data)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # A client that does not send a flag (e.g. copying plan targets) keeps the saved one (#11463, #11468, #11480).
    missing = {"cash_with_short_gilts", "commodity_equities_as_commodity", "group_positions_by_ticker"} - data.keys()
    if missing:
        saved = load_allocation_policy(owner, accounts_root)
        if "cash_with_short_gilts" in missing:
            policy = carry_cash_with_short_gilts(saved, policy)
        if "commodity_equities_as_commodity" in missing:
            policy.commodity_equities_as_commodity = saved.commodity_equities_as_commodity
        if "group_positions_by_ticker" in missing:
            policy.group_positions_by_ticker = saved.group_positions_by_ticker
    try:
        save_allocation_policy(owner, policy, accounts_root)
    except SettingsUnreadableError as exc:
        raise HTTPException(
            status_code=409, detail="Owner settings file is unreadable; fix or remove it before saving targets"
        ) from exc
    return policy.to_dict()


def _select_accounts(portfolio: Dict[str, Any], accounts: Optional[str]) -> Tuple[Dict[str, Any], list[Dict[str, str]]]:
    """Restrict ``portfolio`` to the comma-separated account stems in ``accounts``.

    Returns the (possibly narrowed) portfolio and every account the owner has,
    so the client can keep offering the full list while a subset is selected.
    """
    everything = [a for a in portfolio.get("accounts") or [] if not is_closed(a)]
    available = [
        {
            "id": str(a.get(ACCOUNT_STEM_KEY)),
            "label": str(a.get("display_name") or a.get("account_type") or a.get(ACCOUNT_STEM_KEY)),
        }
        for a in everything
    ]
    wanted = {s.strip() for s in (accounts or "").split(",") if s.strip()}
    if not wanted:
        return portfolio, available
    known = {a["id"] for a in available}
    unknown = sorted(wanted - known)
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown account(s): {', '.join(unknown)}")
    chosen = [a for a in everything if a.get(ACCOUNT_STEM_KEY) in wanted]
    narrowed = dict(portfolio)
    narrowed["accounts"] = chosen
    # build_owner_portfolio defines the total as exactly the sum of the accounts'
    # value_estimate_gbp, so recomputing it over the subset keeps the same basis.
    narrowed["total_value_estimate_gbp"] = sum(float(a.get("value_estimate_gbp") or 0.0) for a in chosen)
    return narrowed, available


def _add_days_held(plan: Dict[str, Any], portfolio: Dict[str, Any], owner: str, accounts_root: Path) -> None:
    """Add each position's days held, from the ledgers of the accounts in ``portfolio`` (#11862)."""
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir is None:
        return
    starts = {
        str(a[ACCOUNT_STEM_KEY]): load_account_start_dates(owner_dir, str(a[ACCOUNT_STEM_KEY]))
        for a in portfolio.get("accounts") or []
        if a.get(ACCOUNT_STEM_KEY)
    }
    annotate_days_held(plan, starts, date.today())


@router.get("/rebalance/{owner}/plan")
def get_plan(
    owner: str,
    request: Request,
    accounts: Optional[str] = None,
    targets_from: Optional[str] = None,
    identity: Optional[str] = Depends(get_active_user),
):
    """Drift and trades for the owner; ``accounts`` (comma-separated ids) limits it to those accounts.

    ``targets_from`` measures the whole portfolio against that owner's targets
    instead, ignoring sleeves, so two owners can be compared on one strategy.
    The caller needs access to both owners.
    """
    owner, accounts_root = _resolve_owner(request, owner, identity)
    source = _resolve_owner(request, targets_from, identity)[0] if targets_from else None
    portfolio, available = _select_accounts(_load_portfolio(owner, accounts_root), accounts)
    if source:
        plan = build_plan(portfolio, load_allocation_policy(source, accounts_root))
    else:
        policy = load_allocation_policy(owner, accounts_root)
        setup = load_sleeves(owner, accounts_root)
        core_strategy = active_strategy(owner, accounts_root) if setup.sleeves else None
        plan = build_sleeved_plan(portfolio, policy, setup, core_strategy)
    plan["available_accounts"] = available
    plan["price_times"] = latest_price_times(portfolio)
    _add_days_held(plan, portfolio, owner, accounts_root)
    return plan


@router.get("/rebalance/{owner}/new-cash")
def get_new_cash_plan(
    owner: str,
    amount: float,
    account: str,
    request: Request,
    sleeve: str = CORE_ID,
    accounts: Optional[str] = None,
    identity: Optional[str] = Depends(get_active_user),
):
    owner, accounts_root = _resolve_owner(request, owner, identity)
    policy = load_allocation_policy(owner, accounts_root)
    setup = load_sleeves(owner, accounts_root)
    portfolio, _ = _select_accounts(_load_portfolio(owner, accounts_root), accounts)
    try:
        return sleeve_new_cash(portfolio, policy, setup, sleeve, amount, account)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
