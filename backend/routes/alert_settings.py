"""Alert Settings for the signed-in identity (#12080).

``GET``/``POST /alert-thresholds/{user}`` read and save, under the resolved
identity, the two alert settings the daily price refresh applies to that
identity's own portfolios (``owners`` in the response; see
:func:`backend.alerts.owners_for_identity`):

* ``threshold``: a holding at least this far above or below its cost is
  flagged (:mod:`backend.common.cost_basis_alerts`). A fraction; 0 turns it off.
* ``drawdown_threshold``: the portfolio at least this far below its 12-month
  high is reported (:mod:`backend.common.portfolio_drawdown_alerts`). A
  fraction; ``null`` or 0 turns it off.

A ``POST`` changes only the fields it sends.
"""

from __future__ import annotations

import inspect
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field, model_validator

from backend import alerts as alert_utils
from backend.auth import get_active_user, get_current_user
from backend.common import alert_trigger_store
from backend.config import demo_identity
from backend.logging_setup import sanitise_log_value

router = APIRouter(prefix="/alert-thresholds", tags=["alerts"])
logger = logging.getLogger(__name__)

DEMO_IDENTITY = demo_identity()


class ThresholdPayload(BaseModel):
    threshold: Optional[float] = Field(
        default=None,
        ge=0,
        le=1,
        allow_inf_nan=False,
        description="Cost-basis alert threshold as a fraction (0.1 is 10%); 0 turns it off.",
    )
    drawdown_threshold: Optional[float] = Field(
        default=None,
        ge=0,
        le=alert_trigger_store.MAX_DRAWDOWN_THRESHOLD,
        allow_inf_nan=False,
        description="Portfolio fall-from-high threshold as a fraction; null or 0 turns it off.",
    )

    @model_validator(mode="after")
    def _something_to_save(self) -> "ThresholdPayload":
        if self.threshold is None and "drawdown_threshold" not in self.model_fields_set:
            raise ValueError("send threshold, drawdown_threshold or both")
        return self


def _validate_owner(user: str, current_user: str) -> None:
    """Ensure requests only act on the authenticated user's settings."""
    if user != current_user:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Owner mismatch")


async def _resolve_identity(request: Request, current_user: str | None) -> str:
    """Return the identity for the current request.

    The alert routes primarily rely on :func:`backend.auth.get_active_user` so
    that authentication can be disabled for demo environments.  The route
    tests, however, override :func:`backend.auth.get_current_user` directly.
    FastAPI's dependency override system only applies when the dependency is
    referenced explicitly in the signature, so ``get_current_user`` overrides
    would otherwise be ignored when auth is disabled and ``get_active_user``
    returns ``None``.  To support both behaviours we detect an override at
    runtime and defer to it when present.  This keeps the production behaviour
    unchanged while allowing the tests to inject an authenticated user without
    reconfiguring the app.
    """

    if current_user is not None:
        return current_user

    override = request.app.dependency_overrides.get(get_current_user)
    if override is not None:
        overridden = override()
        if inspect.isawaitable(overridden):
            overridden = await overridden
        if overridden is not None:
            return overridden

    return DEMO_IDENTITY


def _owners(identity: str) -> Optional[List[str]]:
    """The identity's own owners, or ``None`` when the owner list cannot be read."""
    try:
        return alert_utils.owners_for_identity(identity)
    except Exception as exc:  # the settings still load; the page just cannot say whose alerts they change
        logger.warning("Owners for alert settings unavailable: %s", sanitise_log_value(exc))
        return None


def _settings(identity: str, payload: Optional[ThresholdPayload] = None) -> Dict[str, Any]:
    """The identity's settings: those just sent in ``payload``, the saved ones for the rest."""
    sent = payload.model_fields_set if payload is not None else set()
    if payload is not None and payload.threshold is not None:
        threshold = alert_utils.normalise_threshold(payload.threshold)
    else:
        threshold = alert_utils.normalise_threshold(alert_utils.get_user_threshold(identity))
    if payload is not None and "drawdown_threshold" in sent:
        drawdown = alert_trigger_store.clean_drawdown_threshold(payload.drawdown_threshold)
    else:
        drawdown = alert_trigger_store.get_drawdown_threshold(identity)
    return {
        "threshold": alert_utils.DEFAULT_THRESHOLD_PCT if threshold is None else threshold,
        "drawdown_threshold": drawdown,
        "owners": _owners(identity),
    }


@router.get("/{user}")
async def get_threshold(
    user: str,
    request: Request,
    current_user: str | None = Depends(get_active_user),
):
    """Return the alert settings saved for ``user`` and the owners they apply to."""
    identity = await _resolve_identity(request, current_user)
    _validate_owner(user, identity)
    return _settings(identity)


@router.post("/{user}")
async def set_threshold(
    user: str,
    payload: ThresholdPayload,
    request: Request,
    current_user: str | None = Depends(get_active_user),
):
    """Save the alert settings sent for ``user``; return all of them."""
    identity = await _resolve_identity(request, current_user)
    _validate_owner(user, identity)
    if payload.threshold is not None:
        alert_utils.set_user_threshold(identity, payload.threshold)
    if "drawdown_threshold" in payload.model_fields_set:
        alert_trigger_store.set_drawdown_threshold(identity, payload.drawdown_threshold)
    return _settings(identity, payload)
