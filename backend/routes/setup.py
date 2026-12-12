"""First-run setup status for the packaged desktop app.

``GET /setup/status`` tells the SPA whether it must show the account-creation
screen before anything else. Only the packaged app ever answers
``needs_setup: true``; every other deployment keeps its demo/seed behaviour.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel

from backend.common import data_loader
from backend.common.packaged import is_packaged_mode
from backend.routes._accounts import resolve_accounts_root

router = APIRouter(prefix="/setup", tags=["setup"])


class SetupStatus(BaseModel):
    packaged: bool
    needs_setup: bool
    # An owner that exists but has no account yet (e.g. setup was interrupted
    # after the owner was created), so the screen can resume instead of 409ing.
    owner: Optional[str] = None
    full_name: Optional[str] = None


@router.get("/status", response_model=SetupStatus)
def setup_status(request: Request) -> SetupStatus:
    """``needs_setup`` is true while a packaged install holds no account at all."""

    if not is_packaged_mode():
        return SetupStatus(packaged=False, needs_setup=False)

    accounts_root = resolve_accounts_root(request, allow_missing=True)
    plots = data_loader.list_plots(accounts_root)
    if any(plot.accounts for plot in plots):
        return SetupStatus(packaged=True, needs_setup=False)
    first = plots[0] if plots else None
    return SetupStatus(
        packaged=True,
        needs_setup=True,
        owner=first.owner if first else None,
        full_name=(first.full_name or None) if first else None,
    )
