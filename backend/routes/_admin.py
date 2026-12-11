"""The deployment-admin gate shared by operator routes (#11624).

Viewing logs, the Support page's actions, saving the configuration and
managing bots all belong to whoever runs the deployment. The AWS Lambda runs
with ``disable_auth`` because API Gateway does the Cognito check, and that
admits any signed-in user, so ``disable_auth`` alone never grants admin. The
identity comes from :func:`backend.auth.get_active_user`, which resolves the
Cognito email even with ``disable_auth`` set.
"""

from __future__ import annotations

import os
from typing import Optional

from fastapi import Depends, HTTPException, Request

from backend.auth import decode_demo_token, get_active_user, is_demo_request, oauth2_scheme
from backend.config import config

_FORBIDDEN_DETAIL = "Admin access required"


def _admin_emails() -> set[str]:
    """``ADMIN_EMAILS`` when set (as ``backend.common.admin``), else ``allowed_emails``.

    This only picks admins among callers who may already sign in:
    :func:`backend.auth.get_active_user` refuses an unprovisioned email first.
    """

    raw = os.getenv("ADMIN_EMAILS", "")
    admins = {e.strip().lower() for e in raw.split(",") if e.strip()}
    if admins:
        return admins
    return {e.strip().lower() for e in (config.allowed_emails or []) if isinstance(e, str) and e.strip()}


def _is_local_without_sign_in() -> bool:
    return bool(config.disable_auth) and config.app_env == "local"


def is_deployment_admin(identity: Optional[str]) -> bool:
    """Whether ``identity`` may perform operator actions.

    Demo tokens never. Local dev with auth off (the usual single-user setup)
    always. Anywhere else -- including the AWS Lambda, which runs with
    ``disable_auth`` -- only a caller on the admin allowlist; with no
    allowlist configured, nobody.
    """

    if is_demo_request():
        return False
    if _is_local_without_sign_in():
        return True
    return isinstance(identity, str) and identity.strip().lower() in _admin_emails()


async def require_deployment_admin(request: Request, token: Optional[str] = Depends(oauth2_scheme)) -> None:
    """Reject callers who are not the deployment's admin: 401 signed out, else 403.

    A local run without sign-in does not read the token at all (demo tokens
    aside), so a stale or foreign token left in the browser cannot lock a
    single-user install out of routes that never resolved identity there.
    """

    if _is_local_without_sign_in() and not (isinstance(token, str) and decode_demo_token(token) is not None):
        return
    if not is_deployment_admin(await get_active_user(request, token)):
        raise HTTPException(status_code=403, detail=_FORBIDDEN_DETAIL)


async def request_is_deployment_admin(request: Request, token: Optional[str] = Depends(oauth2_scheme)) -> bool:
    """:func:`require_deployment_admin` as a yes/no, for the SPA's menu."""

    try:
        await require_deployment_admin(request, token)
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        return False
    return True
