"""Read-only import run history (#11769).

``GET /import-runs?owner=&account=&source=&limit=`` returns the summaries
:mod:`backend.common.import_runs` recorded for ``owner``'s imports, newest
first. It only reads stored records: it never re-runs an import.

Owner access is checked as on every per-owner route
(:func:`backend.common.authz.ensure_owner_access`).
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, Query, Request

from backend.auth import get_owner_check_identity
from backend.common.authz import ensure_owner_access
from backend.common.errors import raise_owner_not_found
from backend.common.import_runs import list_import_runs
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory

router = APIRouter(tags=["import-runs"])


@router.get("/import-runs")
def get_import_runs(
    request: Request,
    owner: str = Query(..., min_length=1),
    account: Optional[str] = Query(None),
    source: Optional[str] = Query(None, description="Provider or source file name, case-insensitive"),
    limit: int = Query(20, ge=1, le=50),
    identity: Optional[str] = Depends(get_owner_check_identity),
) -> Dict[str, Any]:
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir is None:
        raise_owner_not_found(owner)
    assert owner_dir is not None  # raise_owner_not_found always raises; narrows the type for mypy
    ensure_owner_access(identity, owner_dir.name, accounts_root)
    runs = list_import_runs(owner_dir.name, account=account, source=source, limit=limit)
    return {"owner": owner_dir.name, "runs": [run.model_dump(mode="json") for run in runs]}
