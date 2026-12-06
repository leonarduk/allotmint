"""Resolve the accounts root and an owner's directory, with or without a request.

This is the public, request-free home of the logic behind
``backend.routes._accounts.resolve_accounts_root``. HTTP routes keep calling
that wrapper with their ``Request``; code that has no request (the
allotmint-pro MCP server, background jobs, scripts) calls
:func:`resolve_accounts_root_from_state` directly instead of fabricating one.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Optional

from backend.common import data_loader
from backend.common.path_utils import safe_join
from backend.config import config


def _usable_cached_root(value: Any, *, allow_missing: bool) -> Optional[Path]:
    """``value`` as a resolved directory path, or ``None`` if it can't be used.

    A path that exists but is not a directory is never usable. A path that
    does not exist is usable only with ``allow_missing``.
    """

    try:
        cached_path = Path(os.fspath(value)).expanduser()
    except (TypeError, ValueError, OSError):
        return None
    try:
        resolved: Optional[Path] = cached_path.resolve(strict=False)
    except OSError:
        resolved = None
    if cached_path.exists():
        return cached_path.resolve() if cached_path.is_dir() else None
    if allow_missing:
        return resolved or cached_path
    return None


def _remember(state: Any, root: Optional[Path], *, is_global: bool, always_set_flag: bool) -> None:
    """Cache ``root`` on ``state`` (no-op when there is no state to cache on).

    ``accounts_root_is_global`` is only written when ``always_set_flag`` is
    true or ``state`` already has the attribute, matching the original
    request-based behaviour exactly.
    """

    if state is None:
        return
    state.accounts_root = root
    if always_set_flag or hasattr(state, "accounts_root_is_global"):
        state.accounts_root_is_global = is_global


def resolve_accounts_root_from_state(state: Any = None, *, allow_missing: bool = False) -> Path:
    """Determine the accounts root directory, without needing a request.

    ``state`` is an application state object (``app.state`` for a FastAPI
    app) or ``None``. When given, its ``accounts_root`` is preferred if it is
    usable, and the resolved root is cached back onto it (``accounts_root``
    and ``accounts_root_is_global``), exactly as
    ``backend.routes._accounts.resolve_accounts_root(request)`` does with
    ``request.app.state``. With ``state=None`` nothing is read or cached and
    the root comes from configuration alone: ``config.repo_root`` /
    ``config.accounts_root`` via :func:`data_loader.resolve_paths`, falling
    back to the standard data directory.

    This function always returns a ``Path`` -- it never returns ``None`` and
    never raises for a missing directory. ``allow_missing`` only controls
    whether a cached ``state.accounts_root`` that doesn't exist on disk is
    accepted as-is:

    - ``allow_missing=False`` (default): a non-existent cached path is
      discarded, and resolution falls through to the configured paths.
    - ``allow_missing=True``: a non-existent cached path is returned
      unchanged. Callers that pass this (e.g. account-creation/signup routes)
      need the directory a new account *will* live in before it exists.

    The configured-path and fallback branches are unconditional and always
    return a ``Path`` whether or not that directory currently exists --
    callers must check existence themselves if it matters for their use case.
    """

    cached_value = getattr(state, "accounts_root", None) if state is not None else None
    if cached_value is not None:
        cached = _usable_cached_root(cached_value, allow_missing=allow_missing)
        _remember(state, cached, is_global=False, always_set_flag=False)
        if cached is not None:
            return cached

    primary_root = data_loader.resolve_paths(config.repo_root, config.accounts_root).accounts_root
    if primary_root.exists():
        resolved_primary = primary_root.expanduser().resolve()
        _remember(state, resolved_primary, is_global=False, always_set_flag=True)
        return resolved_primary

    resolved_fallback = data_loader.resolve_paths(None, None).accounts_root.expanduser().resolve()
    _remember(state, resolved_fallback, is_global=True, always_set_flag=True)
    return resolved_fallback


def resolve_owner_directory(accounts_root: Optional[Path], owner: str) -> Optional[Path]:
    """Return the directory for ``owner`` if it exists under ``accounts_root``.

    The lookup is case-insensitive: the first matching directory name is
    returned even if the provided ``owner`` casing differs from the on-disk
    representation. Returns ``None`` when ``accounts_root`` or ``owner`` is
    empty, the root does not exist, ``owner`` would escape the root, or no
    directory matches.
    """

    if not accounts_root or not owner:
        return None

    root = Path(accounts_root)
    if not root.exists():
        return None

    try:
        direct = safe_join(root, owner)
    except ValueError:
        return None
    if direct.exists():
        return direct

    owner_casefold = owner.casefold()
    try:
        for candidate in root.iterdir():
            if candidate.is_dir() and candidate.name.casefold() == owner_casefold:
                return candidate
    except OSError:
        return None

    return None


__all__ = ["resolve_accounts_root_from_state", "resolve_owner_directory"]
