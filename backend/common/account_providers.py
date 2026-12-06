"""Account providers: the bank, platform or pension company holding an account (#11643).

One list, shared by every household user, lives in ``providers.json`` at the
root of the writable accounts store (``accounts/providers.json`` locally,
``writable-accounts/providers.json`` in S3)::

    {"providers": [{"id": "acme-bank", "name": "Acme Bank", "url": "https://acme.example"}]}

``<account>.json`` refers to a provider by ``provider_id``, which never changes,
so renaming a provider or editing its URL applies to every account using it.

Every write to the list is conditional on it not having changed since it was
read (:mod:`backend.common.conditional_store`), so concurrent writers, on S3
too, cannot drop each other's changes. ``revision`` rises with each write so
that even a write leaving the list as it was counts as a change.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Callable, Collection, Dict, List, Mapping, Optional, Tuple, TypeVar
from urllib.parse import urlsplit

from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
from backend.common.conditional_store import ConditionalStore, FileStore, PreconditionFailed, S3Store
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

AccountsStore = LocalAccountsStore | S3AccountsStore
_Result = TypeVar("_Result")
_WRITE_ATTEMPTS = 10

PROVIDERS_FILE = "providers.json"
PROVIDER_NAME_MAX_LENGTH = 60
PROVIDER_URL_MAX_LENGTH = 2048
_URL_SCHEMES = frozenset({"http", "https"})


class ProvidersUnreadableError(RuntimeError):
    """``providers.json`` exists but does not hold a provider list; it is left untouched."""


class ProvidersBusyError(RuntimeError):
    """The list kept changing under a write, which was therefore not made."""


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


def _documents(store: AccountsStore) -> ConditionalStore:
    """Conditional access to the files at ``store``'s root."""
    if isinstance(store, S3AccountsStore):
        return S3Store(bucket=store.bucket, prefix=store.prefix, client=store.client)
    if store.root is None:
        raise ProvidersUnreadableError("accounts root not configured")
    return FileStore(root=store.root)


def _load(documents: ConditionalStore) -> Tuple[Dict[str, Any], Optional[str]]:
    """``(document, tag)``; an empty list and no tag when nothing is saved yet."""
    stored = documents.read(PROVIDERS_FILE)
    if stored is None:
        return {"providers": []}, None
    unreadable = ProvidersUnreadableError(f"{PROVIDERS_FILE} could not be read")
    try:
        document = json.loads(stored.data.decode("utf-8-sig"))
    except ValueError as exc:
        raise unreadable from exc
    if not isinstance(document, dict) or not isinstance(document.get("providers"), list):
        raise unreadable
    return document, stored.tag


def read_providers(store: AccountsStore) -> List[Dict[str, str]]:
    """Every provider, ordered by name; empty when none has been saved or the file is not a list."""
    try:
        entries = _load(_documents(store))[0]["providers"]
    except ProvidersUnreadableError as exc:
        logger.warning("No providers: %s", sanitise_log_value(exc))
        return []
    return sorted((public_provider(e) for e in entries if _is_entry(e)), key=lambda p: p["name"].casefold())


def update_providers(store: AccountsStore, change: Callable[[List[Any]], _Result]) -> _Result:
    """Apply ``change`` to the stored list and save it, returning what ``change`` did.

    If someone else saved meanwhile, ``change`` runs again on their list. An
    exception from it saves nothing. Raises :class:`ProvidersUnreadableError`
    rather than replacing a file that cannot be read: every account's
    ``provider_id`` depends on it.
    """
    documents = _documents(store)
    for _ in range(_WRITE_ATTEMPTS):
        document, tag = _load(documents)
        result = change(document["providers"])
        revision = document.get("revision")
        document["revision"] = revision + 1 if isinstance(revision, int) else 1
        data = (json.dumps(document, indent=2) + "\n").encode("utf-8")
        try:
            documents.write(PROVIDERS_FILE, data, expect_tag=tag)
        except PreconditionFailed:
            continue
        return result
    raise ProvidersBusyError("The provider list is being changed; try again")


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


def ensure_provider_with_status(store: AccountsStore, name: str) -> Tuple[Dict[str, str], bool]:
    """``(provider, created)``: the provider called ``name`` (ignoring case), added if there is none.

    ``created`` is true only when this call added it. Once the account referring
    to it is saved, call :func:`confirm_provider`; if that account is not saved,
    :func:`discard_unused_provider` removes a provider that was ``created``.
    """
    cleaned = clean_provider_name(name)
    existing = find_by_name(read_providers(store), cleaned)
    if existing:
        return existing, False
    created = False

    def add(entries: List[Any]) -> Dict[str, Any]:
        nonlocal created
        found = find_by_name(entries, cleaned)
        created = found is None  # reset on each retry: the list may have changed
        return dict(found or append_provider(entries, cleaned))

    return update_providers(store, add), created


def ensure_provider(store: AccountsStore, name: str) -> Dict[str, str]:
    """The provider called ``name`` (ignoring case), adding it if there is none.

    Once the account referring to it is saved, call :func:`confirm_provider`.
    """
    return ensure_provider_with_status(store, name)[0]


def discard_unused_provider(
    store: AccountsStore, provider: Mapping[str, str], accounts_using: Callable[[AccountsStore, str], int]
) -> None:
    """Remove ``provider`` after the account meant to use it failed to save.

    Only removed if ``accounts_using`` finds no account referring to it, counted
    inside the update so a concurrent account save is recounted. A failure here
    is logged, not raised: it must not hide the error that led to it.
    """

    def drop(entries: List[Any]) -> None:
        entry = find_by_id(entries, provider["id"])
        if entry is not None and not accounts_using(store, provider["id"]):
            entries.remove(entry)

    try:
        update_providers(store, drop)
    except Exception as exc:  # noqa: BLE001 - best effort; the caller re-raises the original error
        logger.warning(
            "Could not remove unused provider %s: %s", sanitise_log_value(provider["id"]), sanitise_log_value(exc)
        )


def confirm_provider(store: AccountsStore, provider: Mapping[str, str]) -> None:
    """Settle a race with removal, after an account referring to ``provider`` is saved.

    A removal counts the accounts using a provider and then writes the list.
    Writing it here makes a removal that counted before the account was saved
    lose that write and count again; one that has already landed is undone.
    """

    def keep(entries: List[Any]) -> None:
        if find_by_id(entries, provider["id"]) is None:
            entries.append(dict(provider))

    update_providers(store, keep)
