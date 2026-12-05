"""Account providers: the bank, platform or pension company holding an account (#11643).

One list, shared by every household user, lives in ``providers.json`` at the
root of the writable accounts store (``accounts/providers.json`` locally,
``writable-accounts/providers.json`` in S3)::

    {"providers": [{"id": "acme-bank", "name": "Acme Bank", "url": "https://acme.example"}]}

``<account>.json`` refers to a provider by ``provider_id``, which never changes,
so renaming a provider or editing its URL applies to every account using it.
"""

from __future__ import annotations

import re
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Collection, Dict, Iterator, List, Mapping, Optional
from urllib.parse import urlsplit

if TYPE_CHECKING:  # pragma: no cover - typing only
    from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore

    AccountsStore = LocalAccountsStore | S3AccountsStore

PROVIDERS_FILE = "providers.json"
PROVIDER_NAME_MAX_LENGTH = 60
PROVIDER_URL_MAX_LENGTH = 2048
_URL_SCHEMES = frozenset({"http", "https"})


class ProvidersUnreadableError(RuntimeError):
    """``providers.json`` exists but does not hold a provider list; it is left untouched."""


def clean_provider_name(name: str) -> str:
    """``name`` trimmed; ``ValueError`` when blank or too long."""
    cleaned = name.strip()
    if not cleaned:
        raise ValueError("Provider name is required")
    if len(cleaned) > PROVIDER_NAME_MAX_LENGTH:
        raise ValueError(f"Provider name is longer than {PROVIDER_NAME_MAX_LENGTH} characters")
    return cleaned


def clean_provider_url(url: Optional[str]) -> Optional[str]:
    """``url`` trimmed, ``None`` when blank; ``ValueError`` unless it is a plain web address.

    Only ``http``/``https`` with a host is accepted: the value is rendered as a
    link, so a ``javascript:`` or ``data:`` URL must never be stored. Embedded
    credentials, spaces, control characters and backslashes (which browsers
    read as ``/``, moving the host) are refused too.
    """
    cleaned = (url or "").strip()
    if not cleaned:
        return None
    invalid = ValueError("Provider URL must be a web address starting with http:// or https://")
    if len(cleaned) > PROVIDER_URL_MAX_LENGTH or "\\" in cleaned:
        raise invalid
    if any(char.isspace() or not char.isprintable() for char in cleaned):
        raise invalid
    try:
        parts = urlsplit(cleaned)
        parts.port  # noqa: B018 - raises ValueError on a malformed port
    except ValueError as exc:
        raise invalid from exc
    if parts.scheme.lower() not in _URL_SCHEMES or not parts.hostname or "@" in parts.netloc:
        raise invalid
    return cleaned


def _is_entry(entry: Any) -> bool:
    return isinstance(entry, Mapping) and all(
        isinstance(entry.get(key), str) and entry[key].strip() for key in ("id", "name")
    )


def public_provider(entry: Mapping[str, Any]) -> Dict[str, str]:
    """``entry`` as the API returns it; a hand-edited URL that fails validation is left out."""
    found = {"id": entry["id"], "name": entry["name"]}
    raw = entry.get("url")
    try:
        url = clean_provider_url(raw) if isinstance(raw, str) else None
    except ValueError:
        url = None
    if url:
        found["url"] = url
    return found


def read_providers(store: "AccountsStore") -> List[Dict[str, str]]:
    """Every provider, ordered by name; empty when none has been saved yet."""
    document = store.read_root_document(PROVIDERS_FILE) or {}
    entries = document.get("providers")
    if not isinstance(entries, list):
        return []
    return sorted((public_provider(e) for e in entries if _is_entry(e)), key=lambda p: p["name"].casefold())


@contextmanager
def edit_providers(store: "AccountsStore") -> Iterator[List[Any]]:
    """The stored list, saved on a clean exit.

    Raises :class:`ProvidersUnreadableError` rather than replacing a file that
    cannot be read: every account's ``provider_id`` depends on it.
    """
    store.create_root_document(PROVIDERS_FILE, {"providers": []})
    with store.edit_root_document(PROVIDERS_FILE, default={}) as document:
        entries = document.get("providers")
        if not isinstance(entries, list):
            raise ProvidersUnreadableError(f"{PROVIDERS_FILE} could not be read")
        yield entries


def find_by_name(entries: List[Any], name: str) -> Optional[Dict[str, Any]]:
    wanted = name.casefold()
    return next((e for e in entries if _is_entry(e) and e["name"].strip().casefold() == wanted), None)


def find_by_id(entries: List[Any], provider_id: str) -> Optional[Dict[str, Any]]:
    return next((e for e in entries if _is_entry(e) and e["id"] == provider_id), None)


def new_provider_id(name: str, taken: Collection[str]) -> str:
    """A slug of ``name`` not in ``taken``: ``acme-bank``, then ``acme-bank-2``, ..."""
    base = re.sub(r"[^a-z0-9]+", "-", name.casefold()).strip("-") or "provider"
    candidate, number = base, 1
    while candidate in taken:
        number += 1
        candidate = f"{base}-{number}"
    return candidate


def append_provider(entries: List[Any], name: str, url: Optional[str] = None) -> Dict[str, Any]:
    """Add an already validated ``name``/``url`` to ``entries`` and return the new entry."""
    taken = {e["id"] for e in entries if _is_entry(e)}
    entry: Dict[str, Any] = {"id": new_provider_id(name, taken), "name": name}
    if url:
        entry["url"] = url
    entries.append(entry)
    return entry


def ensure_provider(store: "AccountsStore", name: str) -> str:
    """The id of the provider called ``name`` (ignoring case), adding it if there is none."""
    cleaned = clean_provider_name(name)
    existing = find_by_name(read_providers(store), cleaned)
    if existing:
        return existing["id"]
    with edit_providers(store) as entries:
        entry = find_by_name(entries, cleaned) or append_provider(entries, cleaned)
    return entry["id"]
