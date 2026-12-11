"""Export every object of the owners a caller may see, and restore them owner by owner (#12101).

Restore is two calls with the same file. :func:`preview_restore` checks the
whole archive against the app's current models and says, per owner, what a
restore would add, change and remove. :func:`restore_backup` checks it all
again, confirms it is the archive that was previewed (by its SHA-256), and
only then writes. Each chosen owner's objects become exactly the archive's;
other owners are not touched. If any write fails, every owner already written
is put back from the copy read just before writing.
"""

from __future__ import annotations

import csv
import io
import json
import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

from pydantic import BaseModel

from backend.common.account_models import is_account_file_stem
from backend.common.authz import ensure_owner_access
from backend.common.csv_safety import escape_cell
from backend.common.errors import PermissionDeniedError
from backend.common.ledger_csv import export_csv
from backend.data_backup.archive import (
    ArchiveEntry,
    ArchiveError,
    Manifest,
    ManifestUnreadable,
    NotIncluded,
    ParsedArchive,
    build_archive,
    document_bytes,
    read_archive,
)
from backend.data_backup.kinds import (
    ACCOUNT_DIR,
    NOT_INCLUDED,
    PERSON_FILE,
    BackupStores,
    account_file_names,
    delete_document,
    read_account_file,
    read_owner_documents,
    same_document,
    validate_document,
    write_document,
)
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

PERSON_PATH = f"{ACCOUNT_DIR}{PERSON_FILE}"

Change = Literal["added", "changed", "removed", "unchanged", "kept_read_only", "kept_not_in_backup"]
BlockedReason = Literal["not_allowed", "needs_admin"]


@dataclass(frozen=True)
class Caller:
    """Who is asking, as the owner-access rules see them."""

    identity: Optional[str]
    is_admin: bool
    accounts_root: Path


@dataclass(frozen=True)
class ExportResult:
    archive: bytes
    owners: list[str]
    problems: list[str]


class DocumentChange(BaseModel):
    path: str
    change: Change


class OwnerPreview(BaseModel):
    owner: str
    restorable: bool
    #: Why the caller cannot restore this owner; the same for an owner they
    #: cannot see and one that does not exist, so a preview reveals neither.
    blocked: Optional[BlockedReason] = None
    new_owner: bool = False
    changes: list[DocumentChange] = []


class RestorePreview(BaseModel):
    archive_sha256: str
    created_at: datetime
    schema_version: int
    owners: list[OwnerPreview]
    not_included: list[NotIncluded]


class OwnerResult(BaseModel):
    owner: str
    written: list[str]
    removed: list[str]
    kept_read_only: list[str]
    #: Documents the export could not read, so the backup does not have them: kept as they are.
    kept_not_in_backup: list[str] = []


class RestoreConflict(ValueError):
    """The upload is not the archive that was previewed."""


class RestoreForbidden(PermissionError):
    """The caller may not restore one of the owners asked for; nothing was written."""


class RestoreBlocked(RuntimeError):
    """An owner's current data cannot be read, so it could not be put back; nothing was written."""


class RestoreFailed(RuntimeError):
    """A write failed part-way; ``rollback_problems`` lists anything that could not be put back."""

    def __init__(self, owner: str, cause: BaseException, rollback_problems: list[str]) -> None:
        super().__init__(f"Restoring {owner} failed: {type(cause).__name__}")
        self.owner = owner
        self.rollback_problems = rollback_problems


# --- export -------------------------------------------------------------------


def export_backup(stores: BackupStores, owners: list[str], *, created_at: Optional[datetime] = None) -> ExportResult:
    """An archive of every object ``owners`` have stored. The caller has checked access."""
    entries: list[ArchiveEntry] = []
    problems: list[str] = []
    skipped: list[ManifestUnreadable] = []
    included: list[str] = []
    for owner in sorted(owners):
        documents, unreadable = read_owner_documents(stores, owner)
        if not documents and not unreadable:
            # Listing them would make the file unusable: a restore refuses an owner it holds nothing for.
            problems.append(f"{owner}: they have nothing a backup holds, so they are not in this one")
            continue
        included.append(owner)
        problems.extend(f"{owner}/{path}: could not be read, so it is not in this backup" for path in unreadable)
        skipped.extend(ManifestUnreadable(owner=owner, path=path) for path in unreadable)
        for rel, document in sorted(documents.items()):
            entries.append(ArchiveEntry(owner=owner, rel=rel, data=document_bytes(document)))
            reason = validate_document(owner, rel, document)
            if reason:
                problems.append(f"{owner}/{rel}: {reason}")
        copies, copy_problems = _csv_copies(owner, documents)
        entries.extend(copies)
        problems.extend(copy_problems)
    archive = build_archive(
        entries,
        owners=included,
        not_included=list(NOT_INCLUDED),
        problems=problems,
        unreadable=skipped,
        created_at=created_at or datetime.now(timezone.utc),
    )
    return ExportResult(archive=archive, owners=included, problems=problems)


def _csv_copies(owner: str, documents: dict[str, Any]) -> tuple[list[ArchiveEntry], list[str]]:
    """Spreadsheet copies of each ledger and holdings list; never read back on restore."""
    entries: list[ArchiveEntry] = []
    problems: list[str] = []
    for rel, document in sorted(documents.items()):
        if not rel.startswith(ACCOUNT_DIR) or not isinstance(document, dict):
            continue
        stem = rel[len(ACCOUNT_DIR) :].removesuffix(".json")
        rows = document.get("transactions") if stem.endswith("_transactions") else document.get("holdings")
        if not isinstance(rows, list) or not rows:
            continue  # nothing to copy: an empty list makes an empty sheet
        if not (stem.endswith("_transactions") or is_account_file_stem(stem)):
            continue
        try:
            text = export_csv(rows) if stem.endswith("_transactions") else _holdings_csv(rows)
        except Exception as exc:  # a copy is only a reading aid: reported, never a failed download
            _log_failure("make a CSV copy of", owner, rel, exc)
            problems.append(f"{owner}/{rel}: no CSV copy could be made")
            continue
        name = f"csv/{stem}.csv" if stem.endswith("_transactions") else f"csv/{stem}_holdings.csv"
        entries.append(ArchiveEntry(owner=owner, rel=name, data=text.encode("utf-8"), kind="csv_copy"))
    return entries, problems


def _holdings_csv(rows: list[Any]) -> str:
    holdings = [row for row in rows if isinstance(row, dict)]
    columns = list(dict.fromkeys(key for row in holdings for key in row))
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(columns)
    for row in holdings:
        writer.writerow([_cell(row.get(column)) for column in columns])
    return buffer.getvalue()


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return escape_cell(json.dumps(value, ensure_ascii=False))
    return escape_cell(str(value))


# --- checking an upload -----------------------------------------------------------


def check_archive(blob: bytes) -> ParsedArchive:
    """Read ``blob`` and check every document in it; :class:`ArchiveError` lists all problems."""
    parsed = read_archive(blob)
    problems = [
        f"{owner}/{rel}: {reason}"
        for owner, documents in sorted(parsed.documents.items())
        for rel, document in sorted(documents.items())
        if (reason := validate_document(owner, rel, document))
    ]
    if problems:
        raise ArchiveError(problems)
    return parsed


def _acl(person: Any) -> Optional[tuple[str, frozenset[str]]]:
    """Who ``person.json`` lets see the owner (and sign in): its email and viewers."""
    if not isinstance(person, dict):
        return None
    email = person.get("email")
    listed = person.get("viewers")
    viewers: list[Any] = listed if isinstance(listed, list) else []
    return (
        email.strip().lower() if isinstance(email, str) else "",
        frozenset(v.strip().lower() for v in viewers if isinstance(v, str) and v.strip()),
    )


def _owner_exists(stores: BackupStores, owner: str) -> bool:
    names, _ = account_file_names(stores, owner)
    return bool(names) or stores.accounts.owner_exists(owner)


def _blocked(
    caller: Caller,
    stores: BackupStores,
    owner: str,
    archived: dict[str, Any],
    not_in_backup: frozenset[str] = frozenset(),
) -> Optional[BlockedReason]:
    """Why ``caller`` may not restore ``owner``, or ``None``.

    A new owner, or a change to who may see one, is an admin's call, as adding
    a household user is (``POST /owners``): ``person.json``'s email and viewers
    decide who may sign in and whose data they see.
    """
    if not _owner_exists(stores, owner):
        return None if caller.is_admin else "not_allowed"
    try:
        ensure_owner_access(caller.identity, owner, caller.accounts_root)
    except PermissionDeniedError:
        return "not_allowed"
    if caller.is_admin or PERSON_PATH in _read_only_paths(stores, owner) | not_in_backup:
        return None  # person.json is kept as it is, so a restore changes no access
    current = read_account_file(stores, owner, PERSON_FILE)
    return None if _acl(current) == _acl(archived.get(PERSON_PATH)) else "needs_admin"


def _change(plan: _OwnerPlan, path: str) -> Change:
    current, desired = plan.before, plan.desired
    if path not in current:
        return "added"
    if path in desired and same_document(current[path], desired[path]):
        return "unchanged"
    if path in plan.read_only:
        return "kept_read_only"  # a restore cannot change or remove it
    if path not in desired and path in plan.not_in_backup:
        return "kept_not_in_backup"  # the export could not read it, so it is not gone
    return "changed" if path in desired else "removed"


def _changes(plan: _OwnerPlan) -> list[DocumentChange]:
    paths = sorted(set(plan.before) | set(plan.desired))
    return [DocumentChange(path=path, change=_change(plan, path)) for path in paths]


def _read_only_paths(stores: BackupStores, owner: str) -> set[str]:
    _, shared_only = account_file_names(stores, owner)
    return {f"{ACCOUNT_DIR}{name}" for name in shared_only}


def _current(stores: BackupStores, owner: str) -> dict[str, Any]:
    documents, unreadable = read_owner_documents(stores, owner)
    if unreadable:
        raise RestoreBlocked(f"{owner}: cannot read {', '.join(unreadable)}")
    return documents


def preview_restore(stores: BackupStores, blob: bytes, caller: Caller) -> RestorePreview:
    """What restoring ``blob`` would change, per owner. Writes nothing."""
    parsed = check_archive(blob)
    owners = []
    for owner in parsed.manifest.owners:
        archived = parsed.documents.get(owner, {})
        blocked = _blocked(caller, stores, owner, archived, frozenset(parsed.unreadable.get(owner, ())))
        if blocked:
            owners.append(OwnerPreview(owner=owner, restorable=False, blocked=blocked))
            continue
        owners.append(
            OwnerPreview(
                owner=owner,
                restorable=True,
                new_owner=not _owner_exists(stores, owner),
                changes=_changes(_plan(stores, parsed, owner)),
            )
        )
    return _preview(parsed.manifest, parsed.sha256, owners)


def _preview(manifest: Manifest, sha256: str, owners: list[OwnerPreview]) -> RestorePreview:
    return RestorePreview(
        archive_sha256=sha256,
        created_at=manifest.created_at,
        schema_version=manifest.schema_version,
        owners=owners,
        not_included=manifest.not_included,
    )


# --- restoring ----------------------------------------------------------------------


@dataclass
class _OwnerPlan:
    owner: str
    before: dict[str, Any]
    desired: dict[str, Any]
    read_only: set[str] = field(default_factory=set)
    #: Paths the export could not read; the owner's current copies are kept.
    not_in_backup: set[str] = field(default_factory=set)

    @property
    def untouched(self) -> set[str]:
        """Paths a restore never writes or removes."""
        return self.read_only | (self.not_in_backup - set(self.desired))


def _plan(stores: BackupStores, parsed: ParsedArchive, owner: str) -> _OwnerPlan:
    return _OwnerPlan(
        owner=owner,
        before=_current(stores, owner),
        desired=parsed.documents.get(owner, {}),
        read_only=_read_only_paths(stores, owner),
        not_in_backup=set(parsed.unreadable.get(owner, ())),
    )


def _write_order(path: str) -> tuple[int, str]:
    """``person.json`` first, so the owner exists before anything else of theirs is written."""
    return (0 if path == PERSON_PATH else 1 if path.startswith(ACCOUNT_DIR) else 2, path)


def _apply(stores: BackupStores, plan: _OwnerPlan) -> OwnerResult:
    written, removed = [], []
    for path in sorted(set(plan.desired) - plan.untouched, key=_write_order):
        if path not in plan.before or not same_document(plan.before[path], plan.desired[path]):
            write_document(stores, plan.owner, path, plan.desired[path])
            written.append(path)
    for path in sorted(set(plan.before) - set(plan.desired) - plan.untouched, key=_write_order, reverse=True):
        delete_document(stores, plan.owner, path)
        removed.append(path)
    changes = {change.path: change.change for change in _changes(plan)}
    return OwnerResult(
        owner=plan.owner,
        written=written,
        removed=removed,
        kept_read_only=sorted(p for p, c in changes.items() if c == "kept_read_only"),
        kept_not_in_backup=sorted(p for p, c in changes.items() if c == "kept_not_in_backup"),
    )


def _put_back(stores: BackupStores, plan: _OwnerPlan) -> list[str]:
    """Return ``plan.owner``'s objects to how they were; what could not be put back.

    As in :func:`_apply`, ``person.json`` is written first and removed last, so
    a rollback that fails part-way never leaves an owner's documents without it.
    """
    paths = (set(plan.before) | set(plan.desired)) - plan.untouched
    rewrites = sorted((p for p in paths if p in plan.before), key=_write_order)
    removals = sorted((p for p in paths if p not in plan.before), key=_write_order, reverse=True)
    problems = []
    for path in rewrites + removals:
        try:
            if path in plan.before:
                write_document(stores, plan.owner, path, plan.before[path])
            else:
                delete_document(stores, plan.owner, path)
        except Exception as exc:  # reported to the caller, never dropped
            _log_failure("put back", plan.owner, path, exc)
            problems.append(f"{plan.owner}/{path}: could not be put back")
    return problems


def _log_failure(action: str, owner: str, path: str, exc: BaseException) -> None:
    """Log what failed; the problem text a caller sees never carries exception detail."""
    logger.warning(
        "Backup: could not %s %s/%s: %s",
        sanitise_log_value(action),
        sanitise_log_value(owner),
        sanitise_log_value(path),
        sanitise_log_value(type(exc).__name__),
    )


def restore_backup(
    stores: BackupStores, blob: bytes, caller: Caller, owners: list[str], archive_sha256: str
) -> list[OwnerResult]:
    """Replace each of ``owners``' objects with the archive's, all or nothing."""
    parsed = check_archive(blob)
    if parsed.sha256 != archive_sha256:
        raise RestoreConflict("This is not the backup that was previewed; preview it again")
    unknown = sorted(set(owners) - set(parsed.manifest.owners))
    if unknown or not owners:
        raise ArchiveError([f"{owner}: not in this backup" for owner in unknown] or ["Choose at least one owner"])
    plans = []
    for owner in sorted(set(owners)):
        not_in_backup = frozenset(parsed.unreadable.get(owner, ()))
        if _blocked(caller, stores, owner, parsed.documents.get(owner, {}), not_in_backup):
            raise RestoreForbidden(owner)
        plans.append(_plan(stores, parsed, owner))
    return _apply_all(stores, plans)


def _apply_all(stores: BackupStores, plans: list[_OwnerPlan]) -> list[OwnerResult]:
    results: list[OwnerResult] = []
    started: list[_OwnerPlan] = []
    for plan in plans:
        started.append(plan)
        try:
            results.append(_apply(stores, plan))
        except Exception as exc:
            problems = [problem for done in reversed(started) for problem in _put_back(stores, done)]
            raise RestoreFailed(plan.owner, exc, problems) from exc
    return results
