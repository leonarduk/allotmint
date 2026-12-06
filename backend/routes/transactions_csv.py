"""Export and import one account's transactions as CSV (#11641).

The file format and the duplicate and validation rules live in
:mod:`backend.common.ledger_csv`; storage, access checks and the holdings
rebuild are those of :mod:`backend.routes.transactions`.
"""

from __future__ import annotations

import json
import logging
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, Response, UploadFile
from pydantic import ValidationError

from backend.auth import get_active_user
from backend.common import ledger_csv
from backend.common.account_holdings import normalise_account_file_name
from backend.common.ledger_transfers import find_transactions_account
from backend.logging_setup import sanitise_log_value
from backend.routes import transactions as ledger_routes

router = APIRouter(tags=["transactions"])
logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
_PREVIEW_FIELDS = ("date", "type", "ticker", "units", "price_gbp", "amount_minor", "fees", "reason")


def _target(request: Request, identity: Optional[str], owner: str, account: str) -> Tuple[Any, str, str]:
    """``(store, owner, account)`` for an existing account the caller may access."""
    owner = ledger_routes._validate_component(owner, "owner")
    ledger_routes._ensure_owners_access(request, identity, [owner])
    account = ledger_routes._validate_component(account, "account")
    store, _ = ledger_routes.resolve_writable_store(request)
    exists = ledger_routes._account_document(store, owner, account) is not None
    if not exists and find_transactions_account(store, owner, account) is None:
        raise HTTPException(status_code=404, detail="Account not found")
    return store, owner, account


def _rows_of(document: Any) -> List[Dict[str, Any]]:
    rows = document.get("transactions") if isinstance(document, dict) else None
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def _global_document(owner: str, account: str) -> Dict[str, Any]:
    """The read-only dataset's ledger for ``account``; empty if it has none."""
    root = ledger_routes._global_accounts_root()
    if root is None:
        return {}
    wanted = f"{account}_transactions.json".casefold()
    for path in (root / owner).glob("*_transactions.json"):
        if path.name.casefold() != wanted:
            continue
        try:
            document = json.loads(path.read_text(encoding="utf-8-sig"))
            return document if isinstance(document, dict) else {}
        except (OSError, ValueError) as exc:
            logger.error("Unreadable ledger %s: %s", sanitise_log_value(path), sanitise_log_value(exc))
            raise HTTPException(status_code=409, detail="Transactions file could not be read") from None
    return {}


def _ledger_rows(store: Any, owner: str, account: str) -> List[Dict[str, Any]]:
    """The stored rows the app shows for ``account``: the writable ledger, else the read-only one.

    409 for a ledger that exists but cannot be read, which an import would
    otherwise overwrite.
    """
    ledger = find_transactions_account(store, owner, account)
    if ledger is None:
        return _rows_of(_global_document(owner, account))
    document = store.read_document(owner, f"{ledger}_transactions.json")
    if document is None:
        raise HTTPException(status_code=409, detail="Transactions file could not be read")
    return _rows_of(document)


@router.get("/accounts/{owner}/{account}/transactions.csv")
def export_transactions_csv(
    request: Request, owner: str, account: str, identity: str | None = Depends(get_active_user)
) -> Response:
    """``account``'s ledger as CSV, in a form ``import-csv`` reads back.

    Allowed in demo read-only mode (#11658): export never writes, so it needs no
    writable store. ``resolve_writable_store`` only resolves the store and
    does not refuse a read-only one; ``_ledger_rows`` then reads the read-only
    dataset's ledger. Access is still checked by ``_ensure_owners_access``,
    which confines a demo token to the demo owner. The import path, which does
    write, keeps its own writable-store requirement.
    """
    store, owner, account = _target(request, identity, owner, account)
    filename = f"{owner}-{normalise_account_file_name(account)}-transactions.csv"
    return Response(
        content=ledger_csv.export_csv(_ledger_rows(store, owner, account)),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _external_ids_elsewhere(store: Any, owner: str, account: str) -> Dict[str, str]:
    """``{external_id: account}`` over the owner's other accounts."""
    return {
        row.external_id: row.account
        for row in ledger_routes.load_all_transactions(store)
        if row.external_id and row.owner.lower() == owner.lower() and row.account.lower() != account.lower()
    }


def _reject_unservable(rows: List[ledger_csv.ImportRow], owner: str, account: str) -> None:
    """Reject rows ``GET /transactions`` could not return, which would break every listing."""
    for item in rows:
        if item.status != ledger_csv.NEW:
            continue
        try:
            ledger_routes.Transaction(owner=owner, account=account, **item.row)
        except (ValidationError, TypeError) as exc:
            fields = (
                ", ".join(str(error["loc"][0]) for error in exc.errors()) if isinstance(exc, ValidationError) else ""
            )
            item.status, item.message = ledger_csv.ERROR, f"Invalid value for {fields or 'a field'}"


def _plan(
    store: Any, owner: str, account: str, data: bytes, existing: List[Dict[str, Any]]
) -> List[ledger_csv.ImportRow]:
    try:
        parsed = ledger_csv.parse_csv(data)
    except ledger_csv.LedgerCsvError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    planned = ledger_csv.plan_import(
        parsed,
        existing,
        elsewhere=_external_ids_elsewhere(store, owner, account),
        # One day of slack, as on every other write (see ``_is_future_date``).
        latest=date.today() + timedelta(days=1),
        cash_only=ledger_routes._is_cash_isa(store, owner, account),
    )
    _reject_unservable(planned, owner, account)
    return planned


def _seed(document: Dict[str, Any], inherited: Dict[str, Any]) -> None:
    """Copy the read-only ledger into a new writable one, which replaces it on every read."""
    document.update({key: value for key, value in inherited.items() if key not in ("owner", "account_type")})
    if not isinstance(document.get("transactions"), list):
        document["transactions"] = []


def _write(store: Any, owner: str, account: str, data: bytes) -> List[ledger_csv.ImportRow]:
    """Append the file's new rows and rebuild once; planned under the ledger's lock."""
    planned = _plan(store, owner, account, data, _ledger_rows(store, owner, account))
    if not any(item.status == ledger_csv.NEW for item in planned):
        return planned
    ledger = ledger_routes._transactions_account_name(owner, account, store)
    had_ledger = find_transactions_account(store, owner, account) is not None
    # Read before locking: locally the read-only root can be the file being locked.
    inherited = {} if had_ledger else _global_document(owner, account)
    store.ensure_owner(owner)
    with ledger_routes._locked_transactions_data(owner, ledger, store) as (document, _file):
        if not had_ledger and not document["transactions"]:
            _seed(document, inherited)
        stored = document["transactions"]
        # Re-planned against what is there now, so a concurrent write is not duplicated.
        planned = _plan(store, owner, account, data, _rows_of(document))
        additions = [item.row for item in planned if item.status == ledger_csv.NEW]
        start = len(stored)
        stored.extend(additions)
    try:
        store.rebuild_portfolio(owner, ledger)
    except Exception:
        ledger_routes._remove_appended(store, owner, ledger, start, additions)
        store.rebuild_portfolio(owner, ledger)
        raise
    return planned


def _row_report(item: ledger_csv.ImportRow) -> Dict[str, Any]:
    return {
        "line": item.line,
        "status": item.status,
        "message": item.message,
        "warning": item.warning,
        **{field: item.row.get(field) for field in _PREVIEW_FIELDS},
    }


def _report(rows: List[ledger_csv.ImportRow], dry_run: bool) -> Dict[str, Any]:
    counts = {status: 0 for status in (ledger_csv.NEW, ledger_csv.DUPLICATE, ledger_csv.ERROR)}
    for item in rows:
        counts[item.status] += 1
    return {"dry_run": dry_run, "counts": counts, "rows": [_row_report(item) for item in rows]}


@router.post("/accounts/{owner}/{account}/transactions/import-csv")
def import_transactions_csv(
    request: Request,
    background_tasks: BackgroundTasks,
    owner: str,
    account: str,
    file: UploadFile = File(...),
    dry_run: bool = Form(default=True),
    identity: str | None = Depends(get_active_user),
) -> Dict[str, Any]:
    """Preview (the default) or import a transactions CSV into one account.

    Every row comes back as ``new``, ``duplicate`` or ``error``. With
    ``dry_run=false`` the new rows are appended and holdings and cash are
    rebuilt; the others are never written.
    """
    store, owner, account = _target(request, identity, owner, account)
    ledger_routes._reject_ledger_write_on_non_sterling(store, owner, account)
    data = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="The file is larger than 5 MB")
    if dry_run:
        return _report(_plan(store, owner, account, data, _ledger_rows(store, owner, account)), True)
    ledger_routes._require_writable_store(request)
    planned = _write(store, owner, account, data)
    added = [item.row for item in planned if item.status == ledger_csv.NEW]
    ledger_routes._schedule_guardian_run(background_tasks, added, None)
    return _report(planned, False)
