"""Owner-scoped saved what-if portfolios for the Scenario Tester (#12206).

Access follows ``/strategies/{owner}``: the owner must exist under the
request's accounts root and the caller must pass ``ensure_owner_access``.
Saving, editing or deleting a scenario never touches holdings or transactions.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from backend.auth import get_active_user
from backend.common.portfolio_scenarios import (
    ScenarioNotFoundError,
    ScenariosUnreadableError,
    create_scenario,
    delete_scenario,
    get_scenario,
    list_scenarios,
    update_scenario,
)
from backend.routes.strategies import _resolve_owner

router = APIRouter(tags=["portfolio-scenarios"])


class ScenarioBody(BaseModel):
    name: Optional[str] = None
    holdings: Optional[List[Dict[str, Any]]] = None
    base_owners: Optional[List[str]] = None


def _http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ScenarioNotFoundError):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, ScenariosUnreadableError):
        return HTTPException(status_code=409, detail=str(exc))
    return HTTPException(status_code=400, detail=str(exc))


_ERRORS = (ScenarioNotFoundError, ScenariosUnreadableError, ValueError)


@router.get("/scenarios/{owner}")
def get_scenarios(owner: str, request: Request, identity: Optional[str] = Depends(get_active_user)):
    owner, root = _resolve_owner(request, owner, identity)
    try:
        return {"scenarios": list_scenarios(owner, root), "hypothetical": True}
    except _ERRORS as exc:
        raise _http_error(exc) from exc


@router.get("/scenarios/{owner}/{scenario_id}")
def get_one_scenario(
    owner: str, scenario_id: str, request: Request, identity: Optional[str] = Depends(get_active_user)
):
    owner, root = _resolve_owner(request, owner, identity)
    try:
        return get_scenario(owner, scenario_id, root)
    except _ERRORS as exc:
        raise _http_error(exc) from exc


@router.post("/scenarios/{owner}", status_code=201)
def post_scenario(owner: str, body: ScenarioBody, request: Request, identity: Optional[str] = Depends(get_active_user)):
    owner, root = _resolve_owner(request, owner, identity)
    try:
        return create_scenario(owner, body.model_dump(exclude_none=True), root)
    except _ERRORS as exc:
        raise _http_error(exc) from exc


@router.put("/scenarios/{owner}/{scenario_id}")
def put_scenario(
    owner: str,
    scenario_id: str,
    body: ScenarioBody,
    request: Request,
    identity: Optional[str] = Depends(get_active_user),
):
    owner, root = _resolve_owner(request, owner, identity)
    try:
        return update_scenario(owner, scenario_id, body.model_dump(exclude_none=True), root)
    except _ERRORS as exc:
        raise _http_error(exc) from exc


@router.delete("/scenarios/{owner}/{scenario_id}")
def remove_scenario(owner: str, scenario_id: str, request: Request, identity: Optional[str] = Depends(get_active_user)):
    owner, root = _resolve_owner(request, owner, identity)
    try:
        delete_scenario(owner, scenario_id, root)
    except _ERRORS as exc:
        raise _http_error(exc) from exc
    return {"status": "deleted", "id": scenario_id}
