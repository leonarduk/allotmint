"""The public, request-free accounts root helpers (``backend.common.accounts_root``).

allotmint-pro's MCP server resolves the accounts root without a request
(leonarduk/allotmint-pro#1005, #1008, #874); these pin that entry point and
the backwards-compatible ``backend.routes._accounts`` names.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from backend.common import accounts_root, data_loader
from backend.common.accounts_root import resolve_accounts_root_from_state, resolve_owner_directory
from backend.common.data_loader import ResolvedPaths
from backend.config import config
from backend.retirement import readiness
from backend.routes import _accounts


@pytest.fixture
def configured_root(tmp_path, monkeypatch) -> Path:
    root = tmp_path / "accounts"
    root.mkdir()
    monkeypatch.setattr(config, "accounts_root", root)
    return root


def test_without_state_resolves_from_configuration(configured_root):
    assert resolve_accounts_root_from_state() == configured_root.resolve()
    assert resolve_accounts_root_from_state(None) == configured_root.resolve()


def test_without_state_falls_back_to_the_standard_data_directory(tmp_path, monkeypatch):
    fallback = tmp_path / "fallback"

    def fake_resolve_paths(repo_root, accounts):
        if repo_root is None and accounts is None:
            return ResolvedPaths(repo_root=tmp_path, accounts_root=fallback, virtual_pf_root=tmp_path / "v")
        return ResolvedPaths(repo_root=tmp_path, accounts_root=tmp_path / "missing", virtual_pf_root=tmp_path / "v")

    monkeypatch.setattr(data_loader, "resolve_paths", fake_resolve_paths)

    # The fallback is returned even though it does not exist yet.
    assert resolve_accounts_root_from_state() == fallback.resolve()


def test_state_root_is_preferred_and_cached_back(tmp_path, configured_root):
    preferred = tmp_path / "preferred"
    preferred.mkdir()
    state = SimpleNamespace(accounts_root=str(preferred), accounts_root_is_global=True)

    assert resolve_accounts_root_from_state(state) == preferred.resolve()
    assert (state.accounts_root, state.accounts_root_is_global) == (preferred.resolve(), False)


def test_missing_state_root_needs_allow_missing(tmp_path, configured_root):
    missing = tmp_path / "not-yet"

    assert resolve_accounts_root_from_state(SimpleNamespace(accounts_root=missing)) == configured_root.resolve()
    state = SimpleNamespace(accounts_root=missing)
    assert resolve_accounts_root_from_state(state, allow_missing=True) == missing.resolve()
    # A cached hit only updates the global flag when the state already has one.
    assert not hasattr(state, "accounts_root_is_global")


def test_configured_root_is_cached_on_state(configured_root):
    state = SimpleNamespace()

    assert resolve_accounts_root_from_state(state) == configured_root.resolve()
    assert (state.accounts_root, state.accounts_root_is_global) == (configured_root.resolve(), False)


def test_request_wrapper_delegates_to_the_state_helper(tmp_path, configured_root):
    preferred = tmp_path / "preferred"
    preferred.mkdir()
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(accounts_root=preferred)))

    assert _accounts.resolve_accounts_root(request) == resolve_accounts_root_from_state(request.app.state)


def test_private_route_names_still_work():
    assert _accounts.resolve_owner_directory is resolve_owner_directory
    assert set(_accounts.__all__) == {"resolve_accounts_root", "resolve_owner_directory"}
    assert set(accounts_root.__all__) == {"resolve_accounts_root_from_state", "resolve_owner_directory"}


def test_owner_directory_is_case_insensitive_and_none_when_missing(configured_root):
    (configured_root / "Alice").mkdir()
    root = resolve_accounts_root_from_state()

    found = resolve_owner_directory(root, "alice")
    assert found is not None and found.name == "Alice"
    assert resolve_owner_directory(root, "nobody") is None
    assert resolve_owner_directory(root, "../escape") is None
    assert resolve_owner_directory(None, "alice") is None


def test_readiness_resolves_the_root_without_a_request(configured_root):
    assert readiness._accounts_root(None) == configured_root.resolve()


def test_unusable_state_root_is_cleared_and_configuration_used(tmp_path, configured_root):
    a_file = tmp_path / "not-a-dir"
    a_file.write_text("x")
    for bad in (object(), a_file):  # not path-like; exists but is not a directory
        state = SimpleNamespace(accounts_root=bad, accounts_root_is_global=True)
        assert resolve_accounts_root_from_state(state) == configured_root.resolve()
        assert (state.accounts_root, state.accounts_root_is_global) == (configured_root.resolve(), False)


def test_unresolvable_missing_state_root_is_still_returned_with_allow_missing(tmp_path, configured_root, monkeypatch):
    missing = tmp_path / "not-yet"

    def refuse(self, strict=False):
        raise OSError("cannot resolve")

    monkeypatch.setattr(Path, "resolve", refuse)
    assert resolve_accounts_root_from_state(SimpleNamespace(accounts_root=missing), allow_missing=True) == missing


def test_request_wrapper_passes_allow_missing_through(tmp_path, configured_root):
    missing = tmp_path / "signup-target"
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(accounts_root=missing)))

    assert _accounts.resolve_accounts_root(request, allow_missing=True) == missing.resolve()
    assert request.app.state.accounts_root == missing.resolve()


def test_owner_directory_is_none_when_root_does_not_exist(tmp_path):
    assert resolve_owner_directory(tmp_path / "missing", "alice") is None
