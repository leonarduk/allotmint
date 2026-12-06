"""Request-based wrappers for resolving account directories.

The logic lives in :mod:`backend.common.accounts_root`, which is the public,
request-free entry point (use it from code that has no ``Request``, such as
the allotmint-pro MCP server). These names are kept so existing route
imports keep working unchanged.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import Request

from backend.common.accounts_root import resolve_accounts_root_from_state, resolve_owner_directory


def resolve_accounts_root(request: Request, *, allow_missing: bool = False) -> Path:
    """Determine the accounts root directory for the current request.

    Thin wrapper over :func:`resolve_accounts_root_from_state` with
    ``request.app.state``: the state's ``accounts_root`` is preferred when
    usable and the result is cached back onto it. See that function for the
    full contract, including ``allow_missing``.
    """

    return resolve_accounts_root_from_state(request.app.state, allow_missing=allow_missing)


__all__ = ["resolve_accounts_root", "resolve_owner_directory"]
