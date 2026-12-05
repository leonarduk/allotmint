"""``GET /trading-costs/{owner}`` (#11670): a read-only report over the owner's ledger.

Cached prices only, no fetching, nothing stored.
"""

from __future__ import annotations

import logging
from datetime import date
from typing import Any, Dict, List, Mapping, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Request

from backend.common import portfolio as portfolio_mod
from backend.common.account_providers import read_providers
from backend.common.authz import ensure_owner_access
from backend.common.errors import log_owner_not_found
from backend.common.instruments import get_instrument_meta, resolve_instrument_ticker
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY
from backend.logging_setup import sanitise_log_value
from backend.routes import get_active_user
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory
from backend.routes.transactions import load_all_transactions, resolve_writable_store
from backend.timeseries.cache import cache_only
from backend.trading_costs.report import build_report
from backend.trading_costs.tariffs import TariffBook, TariffError, load_tariff_book
from backend.trading_costs.trades import Account, supported_account_type

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/trading-costs", tags=["trading-costs"])


def _instrument_record(ticker: str) -> Tuple[str, Mapping[str, Any]]:
    try:
        resolved = ticker if "." in ticker else resolve_instrument_ticker(ticker) or ticker
        return resolved, get_instrument_meta(resolved)
    except ValueError as exc:
        logger.warning("No instrument record for %s: %s", sanitise_log_value(ticker), sanitise_log_value(exc))
        return ticker, {}


def _accounts(
    portfolio: Mapping[str, Any], providers: Mapping[str, str]
) -> Tuple[Dict[str, Account], Dict[str, List[Mapping[str, Any]]]]:
    """The owner's accounts and their holdings, keyed as ledger rows name an account."""
    accounts: Dict[str, Account] = {}
    holdings: Dict[str, List[Mapping[str, Any]]] = {}
    for item in portfolio.get("accounts") or []:
        raw_type = str(item.get("account_type") or "")
        # Ledger rows name an account by its file stem, which ``account_type`` may not match.
        key = str(item[ACCOUNT_STEM_KEY]).lower()
        accounts[key] = Account(
            key=key,
            account_type=supported_account_type(raw_type),
            currency=str(item.get("currency") or "GBP").upper(),
            label=str(item.get("display_name") or raw_type),
            provider_name=providers.get(str(item.get("provider_id") or "")),
        )
        holdings[key] = list(item.get("holdings") or [])
    return accounts, holdings


def _tariffs() -> TariffBook:
    try:
        return load_tariff_book()
    except TariffError as exc:
        logger.error("Trading-cost tariffs unusable: %s", sanitise_log_value(exc))
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.get("/{owner}")
def owner_trading_costs(owner: str, request: Request, user: Optional[str] = Depends(get_active_user)):
    """Per-trade and total costs with coverage counts, and the cross-platform replay."""
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(user, owner, accounts_root)
    book = _tariffs()
    store, _ = resolve_writable_store(request)
    providers = {p["id"]: p["name"] for p in read_providers(store)}
    with cache_only():
        try:
            portfolio = portfolio_mod.build_owner_portfolio(owner, accounts_root, include_account_stem=True)
        except FileNotFoundError as exc:
            log_owner_not_found(owner)
            raise HTTPException(status_code=404, detail="Owner not found") from exc
        accounts, holdings = _accounts(portfolio, providers)
        rows = [t.model_dump() for t in load_all_transactions(store) if t.owner.lower() == owner.lower()]
        report = build_report(rows, accounts, holdings, book, _instrument_record, today=date.today())
    return {"owner": owner, **report}
