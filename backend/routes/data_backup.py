"""Download all of your data, and restore it from that download (#12101).

* ``GET /data-backup/summary``: what a backup would hold, for the page.
* ``GET /data-backup/export``: the backup zip (see :mod:`backend.data_backup.archive`).
* ``POST /data-backup/preview``: check an uploaded backup and say what restoring it would change.
* ``POST /data-backup/restore``: restore the chosen owners from it, once confirmed.

Every owner in an export is one the caller may see (``list_plots``, the
``/owners`` rule). A restore writes only owners the caller may see, and needs
an admin to add a household user or change who may see one. Demo links never
reach the POST routes: the demo gate refuses every write.
"""

from __future__ import annotations

import logging
from datetime import date
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse, Response

from backend.auth import get_owner_check_identity
from backend.common import data_loader
from backend.common.accounts_store import S3AccountsStore
from backend.common.admin import is_admin_identity
from backend.common.data_providers import PLOTS_PREFIX, ProviderUnavailable
from backend.data_backup.archive import MAX_ARCHIVE_BYTES, ArchiveError
from backend.data_backup.kinds import NOT_INCLUDED, BackupStores, read_owner_documents, validate_document
from backend.data_backup.service import (
    Caller,
    RestoreBlocked,
    RestoreConflict,
    RestoreFailed,
    RestoreForbidden,
    export_backup,
    preview_restore,
    restore_backup,
)
from backend.logging_setup import sanitise_log_value
from backend.routes._accounts import resolve_accounts_root
from backend.routes.transactions import resolve_writable_store

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/data-backup", tags=["data-backup"])

_READ_ONLY_DETAIL = "This deployment's data is read-only, so a backup cannot be restored into it"


def _accounts_root(request: Request) -> Path:
    return resolve_accounts_root(request, allow_missing=True)


def _stores(request: Request, *, writable: bool) -> BackupStores:
    store, _ = resolve_writable_store(request)
    if writable and getattr(store, "is_global", False):
        raise HTTPException(status_code=400, detail=_READ_ONLY_DETAIL)
    shared = None
    if isinstance(store, S3AccountsStore):
        s3_store: S3AccountsStore = store
        shared = S3AccountsStore(bucket=s3_store.bucket, prefix=PLOTS_PREFIX.strip("/"), client=s3_store.client)
    return BackupStores(accounts=store, data_root=_accounts_root(request).parent, shared_accounts=shared)


def _visible_owners(request: Request, identity: Optional[str], requested: Optional[list[str]]) -> list[str]:
    """The owners to export: those the caller may see, narrowed to ``requested``."""
    try:
        visible = sorted({plot.owner for plot in data_loader.list_plots(_accounts_root(request), identity)})
    except ProviderUnavailable as exc:
        raise HTTPException(status_code=503, detail="Account data provider unavailable") from exc
    if not requested:
        return visible
    if not set(requested) <= set(visible):
        raise HTTPException(status_code=403, detail="Not authorized for this owner")
    return sorted(set(requested))


def _caller(request: Request, identity: Optional[str]) -> Caller:
    return Caller(identity=identity, is_admin=is_admin_identity(identity), accounts_root=_accounts_root(request))


async def _read_upload(file: UploadFile) -> bytes:
    data = await file.read(MAX_ARCHIVE_BYTES + 1)
    if len(data) > MAX_ARCHIVE_BYTES:
        raise HTTPException(status_code=413, detail="The backup file is too large")
    if not data:
        raise HTTPException(status_code=400, detail="The backup file is empty")
    return data


def _invalid(exc: ArchiveError) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={"detail": "This backup cannot be restored; nothing was changed", "problems": exc.problems},
    )


@router.get("/summary")
def backup_summary(
    request: Request,
    owner: Optional[list[str]] = Query(default=None),
    identity: Optional[str] = Depends(get_owner_check_identity),
) -> dict[str, Any]:
    """The owners a backup would hold, how many objects each has, and what it leaves out."""
    stores = _stores(request, writable=False)
    owners = []
    problems: list[str] = []
    for name in _visible_owners(request, identity, owner):
        documents, unreadable = read_owner_documents(stores, name)
        owners.append({"owner": name, "documents": len(documents)})
        problems.extend(f"{name}/{path}: could not be read" for path in unreadable)
        for rel, document in sorted(documents.items()):
            if reason := validate_document(name, rel, document):
                problems.append(f"{name}/{rel}: {reason}")
    return {
        "owners": owners,
        "problems": problems,
        "not_included": [item.model_dump() for item in NOT_INCLUDED],
        "can_restore": not getattr(stores.accounts, "is_global", False),
    }


@router.get("/export")
def export_data(
    request: Request,
    owner: Optional[list[str]] = Query(default=None),
    identity: Optional[str] = Depends(get_owner_check_identity),
) -> Response:
    """Every object of the owners the caller may see, as one zip."""
    owners = _visible_owners(request, identity, owner)
    if not owners:
        raise HTTPException(status_code=404, detail="There is no data to back up")
    result = export_backup(_stores(request, writable=False), owners)
    logger.info("Exported a backup of %s owners", sanitise_log_value(len(result.owners)))
    filename = f"allotmint-backup-{date.today().isoformat()}.zip"
    return Response(
        content=result.archive,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/preview", response_model=None)
async def preview_backup(
    request: Request,
    file: UploadFile = File(...),
    identity: Optional[str] = Depends(get_owner_check_identity),
) -> dict[str, Any] | JSONResponse:
    """Check an uploaded backup in full and say what restoring it would change. Writes nothing."""
    blob = await _read_upload(file)
    stores = _stores(request, writable=True)
    try:
        preview = preview_restore(stores, blob, _caller(request, identity))
    except ArchiveError as exc:
        return _invalid(exc)
    except RestoreBlocked as exc:
        raise HTTPException(status_code=409, detail=f"Current data cannot be read: {exc}") from exc
    return preview.model_dump(mode="json")


@router.post("/restore", response_model=None)
async def restore_data(
    request: Request,
    file: UploadFile = File(...),
    owners: list[str] = Form(...),
    archive_sha256: str = Form(...),
    confirm: bool = Form(False),
    identity: Optional[str] = Depends(get_owner_check_identity),
) -> dict[str, Any] | JSONResponse:
    """Replace the chosen owners' objects with the backup's, after an explicit confirm."""
    if not confirm:
        raise HTTPException(status_code=400, detail="Confirm the restore to go ahead")
    blob = await _read_upload(file)
    stores = _stores(request, writable=True)
    try:
        results = restore_backup(stores, blob, _caller(request, identity), owners, archive_sha256)
    except ArchiveError as exc:
        return _invalid(exc)
    except RestoreConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except RestoreForbidden as exc:
        raise HTTPException(status_code=403, detail="You cannot restore one of the chosen owners") from exc
    except RestoreBlocked as exc:
        raise HTTPException(status_code=409, detail=f"Current data cannot be read: {exc}") from exc
    except RestoreFailed as exc:
        return _failed(exc)
    logger.info(
        "Restored a backup for owners %s",
        sanitise_log_value(", ".join(result.owner for result in results)),
    )
    return {"status": "restored", "owners": [result.model_dump() for result in results]}


def _failed(exc: RestoreFailed) -> JSONResponse:
    logger.error(
        "Backup restore failed for %s; %s objects could not be put back",
        sanitise_log_value(exc.owner),
        sanitise_log_value(len(exc.rollback_problems)),
    )
    detail = (
        "The restore failed and every change was undone"
        if not exc.rollback_problems
        else "The restore failed and some changes could not be undone"
    )
    return JSONResponse(status_code=500, content={"detail": detail, "problems": exc.rollback_problems})


__all__ = ["router"]
