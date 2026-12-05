from __future__ import annotations

"""Data loading helpers for AllotMint."""

import hashlib
import inspect
import json
import logging
import os
import sys
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from threading import RLock
from typing import Any, Dict, List, Optional, Tuple

from pydantic import ValidationError

from backend.common.account_models import (
    AccountRecord,
    OwnerSummaryRecord,
    PersonMetadata,
    is_account_file_stem,
)
from backend.common.data_providers import (
    DATA_BUCKET_ENV,
    InvalidPayload,
    LocalDataProvider,
    MissingData,
    ProviderUnavailable,
    S3DataProvider,
    _safe_json_load,
    is_missing_key_error,
    person_meta_keys,
)
from backend.common.path_utils import safe_join
from backend.common.virtual_portfolio import VirtualPortfolio
from backend.config import config
from backend.config import demo_identity as get_demo_identity
from backend.logging_setup import sanitise_exception_traceback, sanitise_log_value

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class _LocalOwnerRecord:
    owner: str
    accounts: Tuple[str, ...]
    meta: Dict[str, Any]


@dataclass(frozen=True)
class _LocalOwnerIndex:
    signature: Tuple[Tuple[str, int, int, str], ...]
    owners: Dict[str, _LocalOwnerRecord]


# Per-file ctime recorded on each full hash; used on POSIX to detect content-only
# rewrites that restore mtime/size via os.utime.  Cleared by
# clear_local_owner_index_cache().  The dict stays small because it tracks only
# files under the accounts directory; stale entries for removed files are
# implicitly irrelevant (they never match a live path.stat() ctime).
_LOCAL_FILE_CTIME_CACHE: dict[str, int] = {}
_LOCAL_OWNER_INDEX_CACHE: dict[str, _LocalOwnerIndex] = {}
_LOCAL_OWNER_INDEX_LOCK = RLock()
# On Windows st_ctime_ns is the file *creation* time and is not updated when
# file content changes, so the ctime guard cannot detect content-only rewrites there.
_CTIME_TRACKS_CHANGES: bool = sys.platform != "win32"


def _safe_file_signature(
    path: Path,
    cached_digest: str = "",
    cached_mtime_ns: int = 0,
    cached_size: int = 0,
) -> tuple[int, int, str]:
    cache_key = str(path.expanduser())
    cached_ctime_ns = _LOCAL_FILE_CTIME_CACHE.get(cache_key) if _CTIME_TRACKS_CHANGES else None
    # Skip re-hash when mtime and size match. On platforms where ctime tracks
    # content changes (non-Windows) also require ctime to match, catching
    # content-only rewrites that restore mtime/size via os.utime.
    if cached_digest:
        try:
            stat = path.stat()
        except OSError:
            _LOCAL_FILE_CTIME_CACHE.pop(cache_key, None)
            return (0, 0, "")
        ctime_ok = not _CTIME_TRACKS_CHANGES or (
            cached_ctime_ns is not None and int(stat.st_ctime_ns) == cached_ctime_ns
        )
        if int(stat.st_mtime_ns) == cached_mtime_ns and stat.st_size == cached_size and ctime_ok:
            return (int(stat.st_mtime_ns), stat.st_size, cached_digest)

    # Use open() + os.fstat() so that the stat and the read are on the same
    # file descriptor, eliminating the TOCTOU race between stat() and read().
    try:
        with path.open("rb") as handle:
            data = handle.read()
            stat = os.fstat(handle.fileno())
    except OSError:
        _LOCAL_FILE_CTIME_CACHE.pop(cache_key, None)
        return (0, 0, "")

    if _CTIME_TRACKS_CHANGES:
        _LOCAL_FILE_CTIME_CACHE[cache_key] = int(stat.st_ctime_ns)
    digest = hashlib.blake2b(data, digest_size=8).hexdigest()
    return (int(stat.st_mtime_ns), stat.st_size, digest)


def _safe_dir_signature(owner_key: str, owner_dir: Path) -> tuple[str, int, int, str]:
    try:
        stat = owner_dir.stat()
    except OSError:
        return (f"dir:{owner_key}", 0, 0, "")
    return (f"dir:{owner_key}", int(stat.st_mtime_ns), stat.st_size, "")


def _cached_owner_file_signatures(
    cached_signature: Tuple[Tuple[str, int, int, str], ...] | None,
) -> dict[str, dict[str, tuple[int, int, str]]]:
    cached_files: dict[str, dict[str, tuple[int, int, str]]] = {}
    owner_key = ""
    for entry_key, mtime_ns, size, digest in cached_signature or ():
        if entry_key.startswith("dir:"):
            owner_key = entry_key.removeprefix("dir:")
            cached_files.setdefault(owner_key, {})
        elif owner_key and entry_key.startswith("file:"):
            cached_files[owner_key][entry_key] = (mtime_ns, size, digest)
    return cached_files


def _collect_owner_file_signatures(
    owner_dir: Path,
    cached_signatures: dict[str, tuple[int, int, str]] | None = None,
) -> list[tuple[str, int, int, str]]:
    try:
        child_entries = sorted(owner_dir.iterdir(), key=lambda entry: entry.name.casefold())
    except OSError:
        return []

    signature: list[tuple[str, int, int, str]] = []
    for child in child_entries:
        if not child.is_file() or child.suffix.lower() != ".json":
            continue
        entry_key = f"file:{child.name.casefold()}"
        cached_mtime_ns, cached_size, cached_digest = (cached_signatures or {}).get(entry_key, (0, 0, ""))
        signature.append(
            (
                entry_key,
                *_safe_file_signature(child, cached_digest, cached_mtime_ns, cached_size),
            )
        )
    return signature


def _collect_local_owner_signature(
    root: Path,
    cached_signature: Tuple[Tuple[str, int, int, str], ...] | None = None,
) -> Tuple[Tuple[str, int, int, str], ...]:
    signature: list[tuple[str, int, int, str]] = []
    cached_files = _cached_owner_file_signatures(cached_signature)

    try:
        owner_entries = sorted(root.iterdir(), key=lambda entry: entry.name.casefold())
    except OSError:
        owner_entries = []

    for owner_dir in owner_entries:
        if not owner_dir.is_dir():
            continue
        owner_key = owner_dir.name.casefold()
        signature.append(_safe_dir_signature(owner_key, owner_dir))
        signature.extend(_collect_owner_file_signatures(owner_dir, cached_files.get(owner_key)))

    return tuple(signature)


def _build_local_owner_index(
    root: Path, signature: Tuple[Tuple[str, int, int, str], ...] | None = None
) -> _LocalOwnerIndex:
    owners: Dict[str, _LocalOwnerRecord] = {}

    try:
        owner_entries = sorted(root.iterdir(), key=lambda entry: entry.name.casefold())
    except OSError:
        owner_entries = []

    for owner_dir in owner_entries:
        if not owner_dir.is_dir():
            continue
        owner = owner_dir.name
        owner_key = owner.casefold()

        person_path = owner_dir / "person.json"
        accounts = tuple(_normalise_local_account_name(name) for name in _extract_account_names(owner_dir))
        meta = {}
        if person_path.exists():
            try:
                meta = _safe_json_load(person_path)
            except Exception:
                meta = {}
        owners[owner_key] = _LocalOwnerRecord(owner=owner, accounts=accounts, meta=meta)

    return _LocalOwnerIndex(signature=signature or _collect_local_owner_signature(root), owners=owners)


def _get_local_owner_index(root: Path) -> _LocalOwnerIndex:
    cache_key = str(root.expanduser())
    with _LOCAL_OWNER_INDEX_LOCK:
        cached = _LOCAL_OWNER_INDEX_CACHE.get(cache_key)

    # Signature collection and index build happen outside the lock so that
    # file I/O does not serialise concurrent callers.
    #
    # Safety of the lock-free window: if clear_local_owner_index_cache() runs
    # after we release the lock above, it also clears _LOCAL_FILE_CTIME_CACHE.
    # When _safe_file_signature then looks up cached_ctime_ns it gets None,
    # making ctime_ok=False on POSIX, so every file is re-read from disk.
    # The stale mtime/size/digest values from cached_sig are therefore never
    # used to skip I/O — they are only passed as hints that get ignored.
    # On Windows (_CTIME_TRACKS_CHANGES=False) ctime_ok is always True, so a
    # stale cached_sig could let a content-only change slip through for one
    # call; this is the same known limitation as the rest of the Windows path.
    cached_sig = cached.signature if cached else None
    signature = _collect_local_owner_signature(root, cached_sig)

    if cached is not None and cached.signature == signature:
        return cached

    fresh_index = _build_local_owner_index(root, signature)

    with _LOCAL_OWNER_INDEX_LOCK:
        # Double-check: only write if the cache is empty or still holds the same
        # signature we computed.  This prevents overwriting a newer entry placed
        # by a concurrent clear_local_owner_index_cache() + rebuild.
        current = _LOCAL_OWNER_INDEX_CACHE.get(cache_key)
        if current is None or current.signature == signature:
            _LOCAL_OWNER_INDEX_CACHE[cache_key] = fresh_index
    return fresh_index


def clear_local_owner_index_cache() -> None:
    with _LOCAL_OWNER_INDEX_LOCK:
        _LOCAL_OWNER_INDEX_CACHE.clear()
        _LOCAL_FILE_CTIME_CACHE.clear()


# ------------------------------------------------------------------
# Paths
# ------------------------------------------------------------------
@dataclass(frozen=True)
class ResolvedPaths:
    repo_root: Path
    accounts_root: Path
    virtual_pf_root: Path


def resolve_paths(
    repo_root: Optional[Path | str] = None,
    accounts_root: Optional[Path | str] = None,
) -> ResolvedPaths:
    """Return fully resolved repository and accounts paths.

    ``repo_root`` is treated as the base of the repository. If ``None`` or the
    supplied path does not exist the function falls back to the actual
    repository root relative to this file. ``accounts_root`` may be an absolute
    path or a path relative to ``repo_root``. Windows-style absolute paths are
    handled even when running on a POSIX platform.
    """

    repo_path = Path(repo_root).expanduser() if repo_root else Path(__file__).resolve().parents[2]
    if not repo_path.exists():
        repo_path = Path(__file__).resolve().parents[2]

    data_root = repo_path / "data"

    if accounts_root:
        acct_str = str(accounts_root)
        if Path(acct_str).is_absolute() or PureWindowsPath(acct_str).is_absolute():
            accounts_path = Path(acct_str).expanduser()
        else:
            accounts_path = (repo_path / acct_str).resolve()
        data_root = accounts_path.parent
    else:
        accounts_path = data_root / "accounts"

    virtual_root = data_root / "virtual_portfolios"
    return ResolvedPaths(repo_path, accounts_path, virtual_root)


def resolve_default_accounts_root() -> Path:
    """Resolve the process-default accounts root.

    Falls back to the repo-local ``data/accounts`` tree when
    ``config.accounts_root`` doesn't exist on disk, mirroring the fallback
    already applied by ``list_plots`` and ``resolve_accounts_root``. Without
    this, helpers that resolve their root lazily from ``config`` (rather than
    being handed an explicit, existence-checked root by the caller) would
    raise ``FileNotFoundError`` for valid owners whenever the configured root
    is missing in the current environment.
    """

    primary = resolve_paths(config.repo_root, config.accounts_root).accounts_root
    if primary.exists():
        return primary
    fallback = resolve_paths(None, None).accounts_root
    return fallback if fallback.exists() else primary


def resolve_owner_dir(owner: str, accounts_root: Optional[Path] = None) -> Path:
    """Return ``owner``'s directory, falling back to the repo-local accounts root.

    Raises ``FileNotFoundError`` if the owner isn't found.
    """

    root = Path(accounts_root) if accounts_root else resolve_default_accounts_root()
    try:
        owner_dir = safe_join(root, owner)
    except ValueError as exc:
        raise FileNotFoundError("invalid owner") from exc
    if not owner_dir.exists():
        raise FileNotFoundError(owner)
    return owner_dir


# ------------------------------------------------------------------
# Local discovery
# ------------------------------------------------------------------

_ACCOUNT_CANONICAL_UPPER = {
    "isa",
    "sipp",
    "gia",
    "jisa",
    "lisa",
}


def _canonicalise_account_variant(name: str) -> str:
    """Return the preferred casing for ``name`` when known."""

    lowered = name.lower()
    if lowered in _ACCOUNT_CANONICAL_UPPER:
        return lowered.upper()
    return name


def _normalise_local_account_name(name: str) -> str:
    """Normalise account names for local listings."""

    lowered = name.lower()
    if lowered in _ACCOUNT_CANONICAL_UPPER:
        return lowered
    return name


def demo_identity_aliases() -> List[str]:
    """Return configured demo identity aliases including the default."""

    aliases: List[str] = []
    seen: set[str] = set()
    for candidate in (get_demo_identity(), "demo"):
        if not isinstance(candidate, str):
            continue
        normalised = candidate.strip()
        if not normalised:
            continue
        lowered = normalised.lower()
        if lowered in seen:
            continue
        aliases.append(normalised)
        seen.add(lowered)
    if not aliases:
        aliases.append("demo")
    return aliases


def _skip_owners() -> set[str]:
    """Return owner identifiers that should be ignored when listing data."""

    skipped = {".idea"}
    for alias in demo_identity_aliases():
        skipped.add(alias.lower())
    return skipped


def _extract_account_names(owner_dir: Path) -> List[str]:
    """Return de-duplicated account names for ``owner_dir``."""

    def _score_variant(value: str) -> tuple[int, str]:
        """Return a score for ``value`` to prefer canonical capitalisation."""

        if value.isupper():
            return (3, value)
        if any(ch.isupper() for ch in value):
            return (2, value)
        return (1, value)

    acct_names: List[str] = []
    try:
        entries = sorted(owner_dir.iterdir())
    except OSError:
        entries = []

    for path in entries:
        if not path.is_file() or path.suffix.lower() != ".json":
            continue
        if is_account_file_stem(path.stem):
            acct_names.append(path.stem)

    seen: dict[str, int] = {}
    dedup: List[str] = []
    for name in acct_names:
        lowered = name.lower()
        canonical = _canonicalise_account_variant(name)
        if lowered in seen:
            idx = seen[lowered]
            if _score_variant(canonical) > _score_variant(dedup[idx]):
                dedup[idx] = canonical
            continue
        seen[lowered] = len(dedup)
        dedup.append(canonical)
    return dedup


def _build_owner_summary(
    owner: str,
    accounts: List[str],
    meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Construct an owner summary including a display name."""

    summary: Dict[str, Any] = {"owner": owner, "accounts": accounts}

    display_name: Optional[str] = None
    email: Optional[str] = None
    if isinstance(meta, dict):
        meta_email = meta.get("email")
        if isinstance(meta_email, str) and meta_email.strip():
            email = meta_email.strip()
        for key in ("full_name", "display_name", "preferred_name", "name"):
            value = meta.get(key)
            if isinstance(value, str) and value.strip():
                display_name = value.strip()
                if key == "full_name":
                    break
    if display_name:
        summary["full_name"] = display_name
    if email:
        summary["email"] = email

    return OwnerSummaryRecord.model_validate(summary).model_dump(exclude_none=True, exclude_defaults=True)


def _load_demo_owner(root: Path) -> Optional[Dict[str, Any]]:
    """Return the bundled demo owner description if available."""

    base_root = (root or Path()).expanduser()

    for identity in demo_identity_aliases():
        try:
            demo_dir = base_root / identity
        except Exception:
            continue

        try:
            exists = demo_dir.exists() and demo_dir.is_dir()
        except Exception:
            continue

        if not exists:
            continue

        owner_index = _get_local_owner_index(base_root)
        record = owner_index.owners.get(identity.casefold())
        if record is None:
            continue
        accounts = list(record.accounts)
        meta = _extract_person_meta(record.meta)
        summary = _build_owner_summary(identity, accounts, meta)
        if summary:
            return summary

    return None


def load_hidden_demo_owner(owner: str, root: Path) -> Optional[OwnerSummaryRecord]:
    """The demo owner stored as ``root/<owner>``, which ``list_plots`` may leave out (#11640).

    ``list_plots`` hides demo owners beside real ones so aggregates skip them,
    yet ``/owners`` still offers one for selection. ``None`` for any other
    owner. It does no access check: the caller must.
    """

    if owner.lower() not in {alias.lower() for alias in demo_identity_aliases()}:
        return None
    record = _get_local_owner_index(root).owners.get(owner.casefold())
    if record is None or record.owner != owner:
        return None
    summary = _build_owner_summary(owner, list(record.accounts), _extract_person_meta(record.meta))
    return OwnerSummaryRecord.model_validate(summary)


def _merge_accounts(base: Dict[str, Any], extra: Optional[Dict[str, Any]]) -> None:
    """Merge account names from ``extra`` into ``base`` in-place."""

    if not base or not extra:
        return

    if "full_name" not in base:
        extra_name = extra.get("full_name")
        if isinstance(extra_name, str) and extra_name:
            base["full_name"] = extra_name

    existing = base.setdefault("accounts", [])
    if not isinstance(existing, list):
        return

    seen = {str(name).lower() for name in existing}
    for name in extra.get("accounts", []):
        if not isinstance(name, str):
            continue
        lowered = name.lower()
        if lowered in seen:
            continue
        existing.append(name)
        seen.add(lowered)

    validated = OwnerSummaryRecord.model_validate(base)
    base.clear()
    base.update(validated.model_dump(exclude_none=True, exclude_defaults=True))


def _owner_access_enforced() -> bool:
    """Return whether owner listings filter by viewer under ``disable_auth`` (#11087).

    Imported lazily because ``backend.auth`` imports back into this module.
    """

    from backend.auth import owner_access_enforced_under_disable_auth

    return owner_access_enforced_under_disable_auth()


def _request_identity() -> Optional[str]:
    """Return the identity bound to the current request (see ``backend.auth.request_identity``)."""

    from backend.auth import request_identity

    return request_identity()


def request_listing_user() -> Optional[str]:
    """Return the ``current_user`` that makes ``list_plots`` list what this request may see.

    With auth enabled ``list_plots`` needs the user passed in: with none it
    lists nobody. So this is the identity ``get_current_user``/
    ``get_active_user`` bound to the request (#11358, #10531). In every other
    mode it is ``None`` and ``list_plots`` applies its own rule: under
    ``disable_auth`` the request's identity while ``ENFORCE_OWNER_ACCESS`` is
    on and everyone while it is off, the demo owner alone for a demo token,
    and everyone for a ``system_job_context`` job with no identity. Callers
    that pass ``None`` on as "no argument" keep exactly their old listing in
    those modes.
    """

    if config.disable_auth is False:
        return _request_identity()
    return None


def _list_local_plots(
    data_root: Optional[Path] = None,
    current_user: Optional[str] = None,
    *,
    apply_default_full_name: bool = False,
) -> List[Dict[str, Any]]:
    """List available plots from the local filesystem.

    Parameters
    ----------
    data_root:
        Optional base directory containing account data. If ``None`` the
        configured accounts root is used.
    current_user:
        Username of the authenticated user or ``None`` when unauthenticated.
    """

    user = current_user.get(None) if hasattr(current_user, "get") else current_user
    enforce_owner_access = _owner_access_enforced()
    if user is None and enforce_owner_access:
        user = _request_identity()

    demo_aliases = demo_identity_aliases()
    demo_identity = get_demo_identity()
    demo_lower = demo_identity.lower() if isinstance(demo_identity, str) else "demo"
    demo_lower_aliases = {alias.lower() for alias in demo_aliases}
    demo_lower = demo_aliases[0].lower() if demo_aliases else "demo"

    def _is_authorized(owner: str, meta: Dict[str, Any]) -> bool:
        # Demo-scoped requests are checked first, independently of
        # disable_auth: a demo request may see exactly the configured demo
        # owner and nothing else. This must not fall through to the
        # disable_auth branch below (which would expose every owner) nor to
        # the viewers-based checks further down (which read person.json data
        # a demo token must never widen access via). See #7408.
        from backend.auth import is_demo_request, is_system_job

        if is_demo_request():
            demo_owner = config.demo_link_owner
            return isinstance(demo_owner, str) and owner.strip().lower() == demo_owner.strip().lower()

        # A trusted, user-less system job (the scheduled price refresh) sees
        # every owner even with auth enabled (#8805).
        if user is None and is_system_job():
            return True

        if config.disable_auth and not enforce_owner_access:
            if user is None:
                return True
            # Fall back to the identity checks below when a caller supplies a
            # specific user.  This allows local "disable_auth" environments to
            # emulate logged-in views and still respect per-account viewer
            # permissions.

        # With ENFORCE_OWNER_ACCESS on (#11087) a request with no identity sees
        # nobody, exactly as with auth enabled.
        if (config.disable_auth is False or enforce_owner_access) and user is None:
            return False

        if isinstance(user, str):
            from backend.common.authz import identity_can_access_owner

            return identity_can_access_owner(user, owner, meta if isinstance(meta, dict) else {})

        viewers = meta.get("viewers", []) if isinstance(meta, dict) else []
        if not isinstance(viewers, list):
            viewers = []
        if user and user != owner and user not in viewers:
            return False

        return True

    def _discover(
        root: Path,
        *,
        include_demo: bool = False,
        apply_default_full_name_flag: bool = False,
    ) -> List[Dict[str, Any]]:
        results: List[Dict[str, Any]] = []
        if not root.exists():
            return results

        skip_owners = _skip_owners()
        if include_demo:
            for alias in demo_identity_aliases():
                skip_owners.discard(alias.lower())

        owner_index = _get_local_owner_index(root)
        for owner_key in sorted(owner_index.owners):
            if owner_key in skip_owners:
                continue
            record = owner_index.owners[owner_key]
            owner = record.owner
            meta = _extract_person_meta(record.meta)
            if not _is_authorized(owner, meta):
                continue

            summary = _build_owner_summary(owner, list(record.accounts), meta)

            if apply_default_full_name_flag and "full_name" not in summary:
                summary["full_name"] = owner

            results.append(summary)

        return results

    paths = resolve_paths(config.repo_root, config.accounts_root)
    primary_root = Path(data_root) if data_root else paths.accounts_root

    fallback_paths = resolve_paths(None, None)
    fallback_root = fallback_paths.accounts_root

    explicit_root = data_root is not None

    try:
        explicit_matches_fallback = explicit_root and Path(data_root).expanduser().resolve() == fallback_root.resolve()
    except Exception:
        explicit_matches_fallback = False

    try:
        explicit_matches_config = (
            explicit_root
            and getattr(config, "accounts_root", None)
            and Path(config.accounts_root).expanduser().resolve() == Path(data_root).expanduser().resolve()
        )
    except Exception:
        explicit_matches_config = False

    try:
        config_repo_matches_fallback = (
            getattr(config, "repo_root", None)
            and Path(config.repo_root).expanduser().resolve() == fallback_paths.repo_root.resolve()
        )
    except Exception:
        config_repo_matches_fallback = False

    explicit_is_global = explicit_matches_fallback or (explicit_matches_config and config_repo_matches_fallback)

    include_demo_primary = bool(config.disable_auth) and (not explicit_root or explicit_is_global)

    default_primary_full_name = bool(apply_default_full_name and not explicit_root)

    if not explicit_root and not include_demo_primary:
        try:
            include_demo_primary = primary_root.resolve() == fallback_root.resolve()
        except Exception:
            include_demo_primary = False

    results = _discover(
        primary_root,
        include_demo=False,
        apply_default_full_name_flag=default_primary_full_name,
    )

    if include_demo_primary and not results:
        results = _discover(
            primary_root,
            include_demo=True,
            apply_default_full_name_flag=default_primary_full_name,
        )

    try:
        same_root = fallback_root.resolve() == primary_root.resolve()
    except OSError:
        same_root = False

    # When an explicit ``data_root`` is provided treat it as authoritative and
    # avoid blending in accounts from the repository fallback tree.  This keeps
    # unit tests (which use temporary roots) isolated from the real repository
    # data and mirrors the expectation that callers passing a custom root only
    # see data from that location.
    if not explicit_root and not results:
        fallback_results = _discover(
            fallback_root,
            include_demo=False,
            apply_default_full_name_flag=apply_default_full_name,
        )
        if config.disable_auth and not fallback_results:
            fallback_results = _discover(
                fallback_root,
                include_demo=True,
                apply_default_full_name_flag=apply_default_full_name,
            )
        results.extend(fallback_results)

    owners_index = {str(entry.get("owner", "")).lower(): entry for entry in results}

    if explicit_root and not explicit_is_global:
        allow_fallback_demo = False
    else:
        allow_fallback_demo = bool(config.disable_auth) or not results

    has_non_demo_owner = any(owner and owner != demo_lower for owner in owners_index)
    demo_variant = f"{demo_lower}-owner"
    has_demo_variant = demo_variant in owners_index
    if has_demo_variant:
        suppress_demo = has_non_demo_owner
    else:
        suppress_demo = has_non_demo_owner and (
            (not explicit_root) or explicit_matches_fallback or (not allow_fallback_demo)
        )
    if not allow_fallback_demo and suppress_demo:
        return results

    def _attach_demo_from(root: Optional[Path]) -> bool:
        if not root:
            return False
        demo_entry = _load_demo_owner(root)
        if not demo_entry:
            return False
        owner_value = str(demo_entry.get("owner", "")).strip()
        if not owner_value:
            return False
        if owner_value.lower() in _skip_owners():
            return False
        meta = load_person_meta(owner_value, root)
        if not _is_authorized(owner_value, meta):
            return False
        results.append(demo_entry)
        owners_index[owner_value.lower()] = demo_entry
        return True

    existing_demo_key = next((alias for alias in demo_lower_aliases if alias in owners_index), None)

    if existing_demo_key:
        if allow_fallback_demo:
            fallback_demo = _load_demo_owner(fallback_root)
            if (
                fallback_demo
                and isinstance(fallback_demo.get("owner"), str)
                and fallback_demo["owner"].strip().lower() == existing_demo_key
            ):
                _merge_accounts(owners_index[existing_demo_key], fallback_demo)
    else:
        if allow_fallback_demo and config.disable_auth and not suppress_demo:
            if _attach_demo_from(fallback_root):
                allow_fallback_demo = False

        include_demo = config.disable_auth or include_demo_primary
        demo_missing = not any(alias in owners_index for alias in demo_lower_aliases)
        if include_demo and demo_missing and not suppress_demo:
            target_root: Optional[Path]
            if include_demo_primary:
                target_root = primary_root
            elif allow_fallback_demo:
                target_root = fallback_root
            else:
                target_root = None
            if target_root:
                _attach_demo_from(target_root)

    def _lookup_meta(owner: str) -> Dict[str, Any]:
        """Load metadata for ``owner`` from known search roots."""

        # Prefer the primary root so callers overriding ``data_root`` can
        # specify bespoke metadata for tests. Fall back to the repository data
        # directory if the owner does not exist in the primary location.
        for root in (primary_root, fallback_root):
            try:
                person_file = root / owner / "person.json"
            except TypeError:
                continue
            if person_file.exists():
                return load_person_meta(owner, root)
        return {}

    if same_root:
        filtered_results: List[Dict[str, Any]] = []
        skip_aliases = _skip_owners()
        for entry in results:
            owner = str(entry.get("owner", ""))
            if not owner:
                continue
            if owner.strip().lower() in skip_aliases:
                continue
            if _is_authorized(owner, _lookup_meta(owner)):
                filtered_results.append(entry)
        return filtered_results

    if (
        (include_demo_primary or allow_fallback_demo)
        and not any(alias in owners_index for alias in demo_lower_aliases)
        and demo_lower not in owners_index
        and config.disable_auth
        and not suppress_demo
        and not any(alias in owners_index for alias in demo_lower_aliases)
        and demo_lower not in owners_index
    ):
        primary_demo = _load_demo_owner(primary_root)

        if primary_demo:
            owner_value = str(primary_demo.get("owner", "")).strip()
            if owner_value:
                primary_meta = load_person_meta(owner_value, primary_root)
                if _is_authorized(owner_value, primary_meta):
                    owners_index[owner_value.lower()] = primary_demo
                    results.append(primary_demo)

    filtered_results: List[Dict[str, Any]] = []
    for entry in results:
        owner = str(entry.get("owner", ""))
        if not owner:
            continue
        if not _is_authorized(owner, _lookup_meta(owner)):
            continue
        filtered_results.append(entry)

    skip_aliases = _skip_owners()
    filtered_results = [
        entry for entry in filtered_results if str(entry.get("owner", "")).strip().lower() not in skip_aliases
    ]

    return filtered_results


# ------------------------------------------------------------------
# AWS discovery
# ------------------------------------------------------------------
def _list_aws_plots(current_user: Optional[str] = None) -> List[Dict[str, Any]]:
    """List available plots from an S3 bucket.

    Parameters
    ----------
    current_user:
        Username of the authenticated user or ``None`` when unauthenticated.

    The bucket name is read from the ``DATA_BUCKET`` environment variable and
    objects are expected under ``accounts/<owner>/<account>.json``, plus the
    accounts written by the app under ``writable-accounts/``. Metadata
    files like ``person.json`` are ignored and account names are de-duplicated
    case-insensitively. When authentication is enabled and no user is
    authenticated, no owners are exposed, mirroring the behaviour of the local
    loader.
    """

    try:
        owners = {entry["owner"]: entry["accounts"] for entry in S3DataProvider().list_plots(current_user=current_user)}
    except ProviderUnavailable as exc:
        if "boto3 is not available" in str(exc):
            return []
        raise

    for skip_owner in _skip_owners():
        owners.pop(skip_owner, None)

    user = current_user.get(None) if hasattr(current_user, "get") else current_user

    # Demo-scoped requests (the deployed AWS Lambda's own /owners path) may
    # see exactly the configured demo owner and nothing else, checked before
    # -- and independently of -- the disable_auth/current_user filtering
    # below. See #7408.
    from backend.auth import is_demo_request, is_system_job

    if is_demo_request():
        demo_owner = config.demo_link_owner
        if not isinstance(demo_owner, str) or demo_owner not in owners:
            return []
        return [_build_owner_summary(demo_owner, owners[demo_owner], load_person_meta(demo_owner))]

    # With ENFORCE_OWNER_ACCESS on (#11087) a caller that passed no user is
    # filtered as the identity bound to the request, and sees nobody without one.
    enforce_owner_access = _owner_access_enforced()
    if current_user is None and enforce_owner_access:
        current_user = _request_identity()
        user = current_user

    system_job = current_user is None and is_system_job()
    results: List[Dict[str, Any]] = []
    for owner, accounts in sorted(owners.items()):
        # When authentication is enabled (``disable_auth`` explicitly ``False``)
        # and no user is authenticated, do not expose any accounts.  If the
        # configuration failed to load ``disable_auth`` will be ``None``;
        # treating that as "auth disabled" avoids filtering everything.
        # Trusted system jobs are the exception: they have no user but must
        # see every owner (#8805).
        if (config.disable_auth is False or enforce_owner_access) and current_user is None and not system_job:
            continue
        meta = load_person_meta(owner)
        if current_user:
            from backend.common.authz import identity_can_access_owner

            if not isinstance(user, str) or not identity_can_access_owner(
                user, owner, meta if isinstance(meta, dict) else {}
            ):
                continue
        results.append(_build_owner_summary(owner, accounts, meta))
    return results


# ------------------------------------------------------------------
# Public discovery API
# ------------------------------------------------------------------
def _call_local_loader(data_root: Optional[Path], current_user: Optional[str]) -> List[Dict[str, Any]]:
    """Invoke ``_list_local_plots``, tolerating simplified test doubles."""

    local_loader = _list_local_plots
    try:
        params = inspect.signature(local_loader).parameters
    except (TypeError, ValueError):  # pragma: no cover - defensive
        params = {}
    if "apply_default_full_name" in params:
        return local_loader(
            data_root,
            current_user,
            apply_default_full_name=False,
        )
    return local_loader(data_root, current_user)


def _validate_owner_summaries(raw_results: List[Dict[str, Any]]) -> List[OwnerSummaryRecord]:
    """Validate raw owner-summary dicts, dropping (and logging) invalid entries.

    A single malformed entry (e.g. a missing ``owner``) should not take down
    the whole listing for every other owner, so validation failures are
    skipped individually rather than raised.
    """

    validated: List[OwnerSummaryRecord] = []
    for entry in raw_results:
        try:
            validated.append(OwnerSummaryRecord.model_validate(entry))
        except ValidationError:
            logger.warning(
                "data_loader.list_plots_invalid_entry",
                extra={"event": "data_loader.list_plots_invalid_entry"},
                exc_info=True,
            )
    return validated


def list_plots(
    data_root: Optional[Path] = None,
    current_user: Optional[str] = None,
) -> List[OwnerSummaryRecord]:
    """Public helper to list available account plots.

    Parameters
    ----------
    data_root:
        Optional base directory containing account data when running locally.
    current_user:
        Username of the authenticated user or ``None`` if unauthenticated.

    Returns
    -------
    List[OwnerSummaryRecord]
        A typed owner summary for each discovered plot, each containing an
        ``owner`` identifier, a human-friendly ``full_name`` (if available)
        and their available ``accounts``.
    """

    raw_results: List[Dict[str, Any]]

    if config.app_env == "aws":
        try:
            aws_results = _list_aws_plots(current_user)
            if data_root is None or aws_results:
                return _validate_owner_summaries(aws_results)
        except ProviderUnavailable:
            logger.warning(
                "data_loader.list_plots_provider_unavailable",
                extra={
                    "event": "data_loader.list_plots_provider_unavailable",
                    "current_user": sanitise_log_value(current_user),
                    "fallback_to_local": data_root is not None,
                    "provider": "s3",
                },
                exc_info=True,
            )
            if data_root is None:
                raise
        raw_results = _call_local_loader(data_root, current_user)
    else:
        raw_results = _call_local_loader(data_root, current_user)

    return _validate_owner_summaries(raw_results)


def load_account_record(
    owner: str,
    account: str,
    data_root: Optional[Path] = None,
) -> AccountRecord:
    """Load and validate an account document, returning a typed AccountRecord."""

    data = load_account(owner, account, data_root)
    return AccountRecord.model_validate(data)


def load_person_metadata(owner: str, data_root: Optional[Path] = None) -> PersonMetadata:
    """Load owner metadata validated into a typed model.

    Unlike ``load_person_meta``, this helper is intentionally strict: malformed
    metadata should raise validation/parsing errors so callers can fail fast at
    the boundary when they opt into typed access.
    """

    local_root: Optional[Path] = data_root
    if local_root is None:
        try:
            local_root = resolve_default_accounts_root()
        except Exception:  # pragma: no cover - extremely defensive
            local_root = None

    bucket = os.getenv(DATA_BUCKET_ENV)
    if config.app_env == "aws" and bucket:
        key, obj = _get_s3_person_object(bucket, owner)
        body = obj.get("Body")
        txt = body.read().decode("utf-8-sig").strip() if body else ""
        if not txt:
            raise ValueError(f"Empty JSON file: s3://{bucket}/{key}")
        return PersonMetadata.model_validate(json.loads(txt))

    if not local_root:
        raise FileNotFoundError(f"No person metadata available for owner {owner!r}")

    path = local_root / owner / "person.json"
    data = _safe_json_load(path)
    return PersonMetadata.model_validate(data)


def _get_s3_person_object(bucket: str, owner: str) -> Tuple[str, Dict[str, Any]]:
    """``(key, S3 response)`` for ``owner``'s ``person.json``, see :func:`person_meta_keys`."""

    import boto3  # type: ignore
    from botocore.exceptions import ClientError

    client = boto3.client("s3")
    primary, writable = person_meta_keys(owner)
    try:
        return primary, client.get_object(Bucket=bucket, Key=primary)
    except ClientError as exc:
        if not is_missing_key_error(exc):
            raise
        try:
            return writable, client.get_object(Bucket=bucket, Key=writable)
        except ClientError as writable_exc:
            if not is_missing_key_error(writable_exc):
                raise
            raise exc from writable_exc


def _extract_person_meta(data: Dict[str, Any]) -> Dict[str, Any]:
    """Extract allowed person metadata keys from ``data``.

    Only keys that are actually present in ``data`` are copied into the result;
    missing keys (including ``viewers``) are NOT synthesised.  When ``viewers``
    is present it must be a list — if it is not, an empty dict is returned so
    callers treat the entry as having no usable metadata (consistent with the
    graceful-degradation contract of ``load_person_meta``).
    """
    allowed_keys = {
        "owner",
        "full_name",
        "display_name",
        "preferred_name",
        "dob",
        "email",
        "holdings",
        "viewers",
    }
    meta: Dict[str, Any] = {}
    for key in allowed_keys:
        if key in data:
            meta[key] = data[key]
    # Validate viewers type: a non-list value is a data error; return {} so
    # the caller degrades gracefully rather than passing bad data downstream.
    if "viewers" in meta and not isinstance(meta["viewers"], list):
        return {}
    return meta


# ------------------------------------------------------------------
# Account loaders
# ------------------------------------------------------------------
def load_account(
    owner: str,
    account: str,
    data_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """Load an account document and return the raw dict unchanged.

    Validation is performed internally to catch schema drift at the boundary,
    but the return value is the original raw dict so callers continue to
    receive exactly what the JSON file contains.
    """
    local_root: Optional[Path] = data_root
    if local_root is None:
        try:
            local_root = resolve_default_accounts_root()
        except Exception:  # pragma: no cover - extremely defensive
            local_root = None

    if config.app_env == "aws":
        try:
            return S3DataProvider().load_account(owner, account).data
        except MissingData:
            raise
        except InvalidPayload:
            raise
        except ProviderUnavailable as exc:
            if not os.getenv(DATA_BUCKET_ENV):
                raise MissingData(str(exc)) from exc
            logger.warning(
                "Failed to load account data: %s; falling back to local file; traceback: %s",
                sanitise_log_value(str(exc)),
                sanitise_exception_traceback(exc),
                extra={
                    "event": "data_loader.account_provider_unavailable",
                    "owner": sanitise_log_value(owner),
                    "account": sanitise_log_value(account),
                    "fallback_to_local": bool(local_root),
                    "provider": "s3",
                },
            )
            if not local_root:
                raise
            return LocalDataProvider().load_account(owner, account, local_root).data

    if not local_root:
        raise MissingData(f"No account data available for owner '{owner}'")

    root = local_root
    # safe_join guards against path traversal in the request-derived owner/account
    # values before any filesystem access.  ValueError (traversal detected) is
    # converted to MissingData so the route handler sees a consistent FileNotFoundError
    # subclass and returns HTTP 404 without revealing that traversal was attempted.
    try:
        path = safe_join(root, owner, f"{account}.json")
    except ValueError as exc:
        raise MissingData(f"Invalid account path: owner={owner!r}, account={account!r}") from exc
    data = _safe_json_load(path)
    # Validate to catch schema drift, then return the raw dict.
    AccountRecord.model_validate(data)
    return data


def load_person_meta(owner: str, data_root: Optional[Path] = None) -> Dict[str, Any]:
    """Load per-owner metadata including optional email.

    Returns an empty dict if no metadata exists or parsing fails.
    Person metadata is always optional; provider and payload failures
    degrade gracefully to an empty dict rather than propagating.
    """

    def _extract(data: Dict[str, Any]) -> Dict[str, Any]:
        """Validate ``data`` through PersonMetadata and return a normalised dict.

        Returns exactly the keys present in the original ``data`` dict, with
        values normalised by the model (strings stripped, dob coerced, etc).
        None-valued keys are dropped. Raises ValidationError on bad data so
        callers can catch it and return {}.
        """
        validated = PersonMetadata.model_validate(data)
        all_values = validated.model_dump()
        return {k: v for k, v in all_values.items() if k in data and v is not None}

    local_root: Optional[Path] = data_root
    if local_root is None:
        try:
            local_root = resolve_default_accounts_root()
        except Exception:  # pragma: no cover - extremely defensive
            local_root = None

    explicit_local_fallback = data_root is not None
    bucket = os.getenv(DATA_BUCKET_ENV)

    if config.app_env == "aws" or bucket:
        if not bucket and not explicit_local_fallback:
            # AWS mode with no bucket configured and no explicit local root: nothing to load.
            # Silently return {} to match pre-PR behaviour (no warning noise on misconfigured envs).
            return {}
        try:
            return S3DataProvider().load_person_meta(owner).metadata
        except MissingData:
            logger.debug(
                "data_loader.person_meta_missing",
                extra={
                    "event": "data_loader.person_meta_missing",
                    "owner": sanitise_log_value(owner),
                    "provider": "s3",
                },
            )
            if not explicit_local_fallback:
                return {}
        except InvalidPayload:
            # person.json is optional metadata — a malformed file degrades gracefully.
            logger.warning(
                "data_loader.person_meta_invalid_payload",
                extra={
                    "event": "data_loader.person_meta_invalid_payload",
                    "owner": sanitise_log_value(owner),
                    "provider": "s3",
                },
                exc_info=True,
            )
            return {}
        except ProviderUnavailable:
            logger.warning(
                "data_loader.person_meta_provider_unavailable",
                extra={
                    "event": "data_loader.person_meta_provider_unavailable",
                    "owner": sanitise_log_value(owner),
                    "fallback_to_local": explicit_local_fallback,
                    "provider": "s3",
                },
                exc_info=True,
            )
            if not explicit_local_fallback:
                return {}

    # The S3 branch above has already returned unless an explicit data_root
    # asked for local fallback, so reaching here means local data is wanted:
    # local mode reads the default accounts root even without data_root.
    if not local_root:
        return {}

    try:
        return LocalDataProvider().load_person_meta(owner, local_root).metadata
    except MissingData:
        return {}
    except InvalidPayload:
        logger.debug(
            "data_loader.person_meta_invalid_payload_local",
            extra={
                "event": "data_loader.person_meta_invalid_payload_local",
                "owner": sanitise_log_value(owner),
                "provider": "local",
            },
        )
        return {}


# ------------------------------------------------------------------
# Virtual portfolio helpers
# ------------------------------------------------------------------


def _virtual_portfolio_path(name: str, root: Optional[Path] = None) -> Path:
    paths = resolve_paths(config.repo_root, config.accounts_root)
    vf_root = root or paths.virtual_pf_root
    return vf_root / f"{name}.json"


def list_virtual_portfolios(root: Optional[Path] = None) -> list[str]:
    paths = resolve_paths(config.repo_root, config.accounts_root)
    vf_root = root or paths.virtual_pf_root
    if not vf_root.exists():
        return []
    return sorted(p.stem for p in vf_root.glob("*.json"))


def load_virtual_portfolio(name: str, root: Optional[Path] = None) -> VirtualPortfolio:
    path = _virtual_portfolio_path(name, root)
    data = _safe_json_load(path)
    return VirtualPortfolio.model_validate(data)


def save_virtual_portfolio(pf: VirtualPortfolio, root: Optional[Path] = None) -> None:
    paths = resolve_paths(config.repo_root, config.accounts_root)
    vf_root = root or paths.virtual_pf_root
    vf_root.mkdir(parents=True, exist_ok=True)
    path = vf_root / f"{pf.name}.json"
    path.write_text(pf.model_dump_json(indent=2))
