"""Tests for the approvals route covering success and error paths."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

import backend.common.accounts_root as account_utils
import backend.routes.approvals as approvals
from backend.app import create_app
from backend.common.data_loader import ResolvedPaths
from backend.common.errors import AppError
from backend.config import config

_DEFAULT = object()


def make_client(tmp_path: Path, accounts_root: Any = _DEFAULT) -> TestClient:
    app = FastAPI()

    @app.exception_handler(AppError)
    async def app_error_handler(request: Request, exc: AppError):
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.safe_detail})

    app.include_router(approvals.router)
    if accounts_root is _DEFAULT:
        app.state.accounts_root = tmp_path
    else:
        app.state.accounts_root = accounts_root
    return TestClient(app, raise_server_exceptions=False)


def configure_accounts_root_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[Path, Path, Path, list[tuple[object, object]]]:
    fallback_root = tmp_path / "fallback"
    owner_dir = fallback_root / "bob"
    owner_dir.mkdir(parents=True)
    state_root = tmp_path / "state_configured"
    state_root.mkdir()
    default_missing = tmp_path / "default_missing"

    calls: list[tuple[object, object]] = []

    def fake_resolve_paths(repo_root: object, accounts_root: object) -> ResolvedPaths:
        calls.append((repo_root, accounts_root))
        if repo_root is None and accounts_root is None:
            return ResolvedPaths(
                repo_root=tmp_path / "fallback_repo",
                accounts_root=fallback_root,
                virtual_pf_root=tmp_path / "virtual_final",
            )
        return ResolvedPaths(
            repo_root=tmp_path / "initial_repo",
            accounts_root=default_missing,
            virtual_pf_root=tmp_path / "virtual_initial",
        )

    monkeypatch.setattr(config, "repo_root", Path("/configured-root"))
    monkeypatch.setattr(config, "accounts_root", Path("configured-accounts"))
    monkeypatch.setattr(account_utils.data_loader, "resolve_paths", fake_resolve_paths)

    return state_root, default_missing, owner_dir, calls


def test_get_approvals_success(tmp_path: Path) -> None:
    (tmp_path / "bob").mkdir()
    (tmp_path / "bob" / "approvals.json").write_text(
        json.dumps({"approvals": [{"ticker": "ADM.L", "approved_on": "2024-06-04"}]}, indent=2)
    )
    client = make_client(tmp_path)
    resp = client.get("/accounts/bob/approvals")
    assert resp.status_code == 200
    assert resp.json() == {"approvals": [{"ticker": "ADM.L", "approved_on": "2024-06-04"}]}


def test_post_approval_request_success(tmp_path: Path) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)
    resp = client.post("/accounts/bob/approval-requests", json={"ticker": "adm.l"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["requests"][0]["ticker"] == "ADM.L"
    assert "requested_on" in data["requests"][0]
    saved = json.loads((tmp_path / "bob" / "approval_requests.json").read_text())
    assert saved["requests"][0]["ticker"] == "ADM.L"


def test_post_approval_request_missing_ticker(tmp_path: Path) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)
    resp = client.post("/accounts/bob/approval-requests", json={})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "ticker is required"


def test_post_approval_request_missing_owner(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    resp = client.post("/accounts/missing/approval-requests", json={"ticker": "ADM.L"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Owner not found"}


def test_post_approval_request_write_failure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)

    def bad_write(self: Path, *args, **kwargs):
        raise OSError("no space left")

    monkeypatch.setattr(Path, "write_text", bad_write)
    resp = client.post("/accounts/bob/approval-requests", json={"ticker": "ADM.L"})
    assert resp.status_code == 500
    assert resp.json()["detail"] == "no space left"


@pytest.mark.skipif(os.name != "nt", reason="requires Windows case-insensitive paths")
def test_post_approval_request_owner_dir_case_insensitive(tmp_path: Path) -> None:
    owner_dir = tmp_path / "MiXeDCaSe" / "bob"
    owner_dir.mkdir(parents=True)
    mixed_case_root = Path(str(owner_dir.parent).lower())
    client = make_client(tmp_path, accounts_root=mixed_case_root)
    resp = client.post("/accounts/bob/approval-requests", json={"ticker": "ADM.L"})
    assert resp.status_code == 200


def test_post_approval_request_accounts_root_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    state_root, default_missing, owner_dir, calls = configure_accounts_root_fallback(tmp_path, monkeypatch)

    client = make_client(tmp_path, accounts_root=state_root)
    resp = client.post("/accounts/bob/approval-requests", json={"ticker": "adm.l"})

    assert resp.status_code == 200
    saved_path = owner_dir / "approval_requests.json"
    assert saved_path.exists()
    assert not (state_root / "bob" / "approval_requests.json").exists()
    assert not (default_missing / "bob" / "approval_requests.json").exists()
    assert calls == [(None, None)]


@pytest.mark.parametrize(
    "payload, detail",
    [
        ({}, "approved_on is required"),
        ({"approved_on": "not-a-date"}, "invalid approved_on"),
    ],
)
def test_post_approval_invalid_or_missing_approved_on(tmp_path: Path, payload: dict[str, str], detail: str) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)
    data = {"ticker": "ADM.L", **payload}
    resp = client.post("/accounts/bob/approvals", json=data)
    assert resp.status_code == 400
    assert resp.json()["detail"] == detail


def test_post_approval_success(tmp_path: Path) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)
    resp = client.post("/accounts/bob/approvals", json={"ticker": "adm.l", "approved_on": "2024-06-04"})
    assert resp.status_code == 200
    assert resp.json()["approvals"] == [{"ticker": "ADM.L", "approved_on": "2024-06-04"}]


def test_post_approval_accounts_root_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    state_root, default_missing, owner_dir, calls = configure_accounts_root_fallback(tmp_path, monkeypatch)

    client = make_client(tmp_path, accounts_root=state_root)
    resp = client.post("/accounts/bob/approvals", json={"ticker": "adm.l", "approved_on": "2024-06-04"})

    assert resp.status_code == 200
    saved_path = owner_dir / "approvals.json"
    data = json.loads(saved_path.read_text())
    assert data["approvals"][0]["ticker"] == "ADM.L"
    assert not (state_root / "bob").exists()
    assert not (default_missing / "bob").exists()
    assert calls == [(None, None)]


def test_post_approval_missing_owner(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    resp = client.post("/accounts/missing/approvals", json={"ticker": "ADM.L", "approved_on": "2024-06-04"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Owner not found"}


def test_post_approval_write_failure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)

    def boom(*args, **kwargs):
        raise OSError("db down")

    monkeypatch.setattr(approvals, "upsert_approval", boom)
    resp = client.post("/accounts/bob/approvals", json={"ticker": "ADM.L", "approved_on": "2024-06-04"})
    assert resp.status_code == 500
    assert "Internal Server Error" in resp.text


def test_delete_approval_route_success(tmp_path: Path) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)
    client.post("/accounts/bob/approvals", json={"ticker": "ADM.L", "approved_on": "2024-06-04"})
    resp = client.request("DELETE", "/accounts/bob/approvals", json={"ticker": "ADM.L"})
    assert resp.status_code == 200
    assert resp.json()["approvals"] == []


def test_delete_approval_route_nonexistent_ticker(tmp_path: Path) -> None:
    (tmp_path / "bob").mkdir()
    client = make_client(tmp_path)
    client.post("/accounts/bob/approvals", json={"ticker": "ADM.L", "approved_on": "2024-06-04"})
    resp = client.request("DELETE", "/accounts/bob/approvals", json={"ticker": "XYZ"})
    assert resp.status_code == 200
    assert resp.json()["approvals"] == [{"ticker": "ADM.L", "approved_on": "2024-06-04"}]


def test_delete_approval_accounts_root_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    state_root, default_missing, owner_dir, calls = configure_accounts_root_fallback(tmp_path, monkeypatch)
    saved_path = owner_dir / "approvals.json"
    saved_path.write_text(
        json.dumps(
            {"approvals": [{"ticker": "ADM.L", "approved_on": "2024-06-04"}]},
            indent=2,
        )
    )

    client = make_client(tmp_path, accounts_root=state_root)
    resp = client.request("DELETE", "/accounts/bob/approvals", json={"ticker": "ADM.L"})

    assert resp.status_code == 200
    data = json.loads(saved_path.read_text())
    assert data["approvals"] == []
    assert resp.json()["approvals"] == []
    assert not (state_root / "bob").exists()
    assert not (default_missing / "bob").exists()
    assert calls == [(None, None)]


def test_delete_approval_missing_owner(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    resp = client.request("DELETE", "/accounts/missing/approvals", json={"ticker": "ADM.L"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Owner not found"}


def test_delete_approval_through_full_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """``DELETE /accounts/{owner}/{account}`` must not shadow the approvals route.

    Only the assembled app can catch this: a bare app holding just the approvals
    router has no competing path.
    """
    owner_dir = tmp_path / "bob"
    owner_dir.mkdir()
    (owner_dir / "approvals.json").write_text(
        json.dumps({"approvals": [{"ticker": "PFE", "approved_on": "2024-06-04"}]})
    )
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    client = TestClient(create_app())

    resp = client.request("DELETE", "/accounts/bob/approvals", json={"ticker": "PFE"})

    assert resp.status_code == 200, resp.text
    assert resp.json() == {"approvals": []}
    assert json.loads((owner_dir / "approvals.json").read_text()) == {"approvals": []}
