"""Every kind of per-owner object a backup holds, and how to read, check, write and remove it (#12101).

Each object is read and written through the store the app itself uses for it,
so a backup taken from local files restores into S3 and the other way round:

* ``account/<file>.json``: every JSON document in the owner's folder (person,
  accounts, ledgers, ``settings.json``, approvals, legacy files) through the
  writable accounts store. On AWS the read-only ``accounts/`` prefix is read
  too, in the order the app reads: a writable copy wins, except for
  ``person.json``, whose read-only copy wins (``data_loader.person_meta_keys``).
* ``investment_plan.json``, ``decision_journal.json``,
  ``contribution_schedule.json``: :class:`~backend.common.owner_documents.OwnerDocumentStore`.
* ``retirement_readiness.json``, ``plan_briefs.json``: the owner's history documents.
* ``pension_snapshot.json``: the owner's entry in the shared snapshots document.

What a backup leaves out, and why, is :data:`NOT_INCLUDED`.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

from botocore.exceptions import BotoCoreError, ClientError
from pydantic import BaseModel, ConfigDict, Field

from backend.allowance_guardian.schedule import SCHEDULE_DOCUMENTS, parse_schedule
from backend.common.account_models import ACCOUNT_METADATA_STEMS, AccountRecord, PersonMetadata
from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
from backend.common.allocation_policy import POLICY_KEY, parse_policy
from backend.common.conditional_store import PreconditionFailed
from backend.common.investment_plan import PLAN_DOCUMENTS, parse_plan
from backend.common.pension_settings import NOTE_KEY as PLAN_NOTE_KEY
from backend.common.pension_settings import SETTINGS_KEY as PENSION_SETTINGS_KEY
from backend.common.pension_settings import PensionForecastSettings, PlanNote
from backend.common.pension_snapshots import snapshots_storage
from backend.common.storage import FileJSONStorage, JSONStorage
from backend.common.user_config import validate_stored_user_config
from backend.data_backup.archive import NotIncluded
from backend.data_backup.problems import NOT_AN_OBJECT, model_problem, owner_mismatch, parse_problem
from backend.decision_journal.store import JOURNAL_DOCUMENTS, Journal
from backend.logging_setup import sanitise_log_value
from backend.plan_brief import store as plan_brief_store
from backend.retirement import history as readiness_history

logger = logging.getLogger(__name__)

AccountsStore = LocalAccountsStore | S3AccountsStore
Validator = Callable[[str, Any], Optional[str]]

ACCOUNT_DIR = "account/"
PERSON_FILE = "person.json"
_FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}\.json$")
_TRANSACTIONS_SUFFIX = "_transactions.json"


@dataclass(frozen=True)
class BackupStores:
    """Where one deployment keeps its owners' objects."""

    #: The writable accounts store (local folder, or S3 ``writable-accounts/``).
    accounts: AccountsStore
    #: Local data root (``accounts_root.parent``), as the per-owner routes use.
    data_root: Path
    #: AWS only: the read-only ``accounts/`` prefix, read beneath ``accounts``.
    shared_accounts: Optional[S3AccountsStore] = None


class PensionSnapshot(BaseModel):
    """An owner's entry in the snapshots document (see ``record_snapshot``)."""

    model_config = ConfigDict(extra="allow")

    year: int = Field(ge=1900, le=2200)
    start_of_year_pot_gbp: float = Field(allow_inf_nan=False)
    last_pot_gbp: float = Field(allow_inf_nan=False)
    last_as_of: str


# --- owner-folder documents -------------------------------------------------


def account_file_names(stores: BackupStores, owner: str) -> tuple[list[str], set[str]]:
    """``owner``'s JSON documents, and those a restore cannot change.

    A restore cannot change a document only the read-only shared prefix holds,
    nor a shared ``person.json``: the app reads that copy before any writable one.
    """
    writable = {name for name in stores.accounts.list_owner_files(owner) if _FILE_RE.match(name)}
    shared: set[str] = set()
    if stores.shared_accounts is not None:
        shared = {name for name in stores.shared_accounts.list_owner_files(owner) if _FILE_RE.match(name)}
    return sorted(writable | shared), (shared - writable) | (shared & {PERSON_FILE})


def read_account_file(stores: BackupStores, owner: str, name: str) -> Optional[dict[str, Any]]:
    """One owner-folder document as the app reads it; ``None`` when unreadable or absent.

    The writable copy comes first, except for ``person.json``, whose read-only
    shared copy the app reads first (``data_loader.person_meta_keys``).
    """
    stores_in_order = [stores.accounts, stores.shared_accounts]
    if name == PERSON_FILE:
        stores_in_order.reverse()
    for store in stores_in_order:
        document = store.read_document(owner, name) if store is not None else None
        if document is not None:
            return document
    return None


def write_account_file(stores: BackupStores, owner: str, name: str, document: Mapping[str, Any]) -> None:
    with stores.accounts.edit_document(owner, name, default={}) as data:
        data.clear()
        data.update(document)


def delete_account_file(stores: BackupStores, owner: str, name: str) -> None:
    # ``False`` means there was nothing to delete, which is the outcome wanted.
    _ = stores.accounts.delete_document(owner, name)


# --- single documents per owner ---------------------------------------------


@dataclass(frozen=True)
class OwnerDocumentKind:
    """One document per owner, held outside the owner's folder."""

    rel: str
    read: Callable[[BackupStores, str], Optional[Any]]
    write: Callable[[BackupStores, str, dict[str, Any]], None]
    delete: Callable[[BackupStores, str], None]
    validate: Validator


def _load_existing(storage: JSONStorage) -> Optional[dict[str, Any]]:
    """The stored document, ``None`` when there is none; a failed read raises.

    ``FileJSONStorage.load`` reads a corrupt file as ``{}``, which a backup must not
    mistake for "no document", so local files are read strictly here. It is done here
    rather than as ``FileJSONStorage.load_existing``, because other stores probe for
    that method by name and would change behaviour.
    """
    if isinstance(storage, FileJSONStorage):
        return json.loads(storage.path.read_text(encoding="utf-8")) if storage.path.exists() else None
    loader = getattr(storage, "load_existing", None)
    if loader is not None:
        return loader()
    return storage.load() or None


def _delete(storage: JSONStorage) -> None:
    storage.delete()  # type: ignore[attr-defined]


def _validate_list_document(key: str) -> Validator:
    def validate(owner: str, document: Any) -> Optional[str]:
        if not isinstance(document, dict):
            return NOT_AN_OBJECT
        items = document.get(key, [])
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            return f"{key} must be a list of objects"
        return owner_mismatch(owner, document.get("owner"))

    return validate


def _validate_journal(owner: str, document: Any) -> Optional[str]:
    if not isinstance(document, dict):
        return NOT_AN_OBJECT
    return model_problem(Journal, document) or owner_mismatch(owner, document.get("owner"))


_SNAPSHOT_WRITE_ATTEMPTS = 3


class SnapshotWriteConflict(RuntimeError):
    """The shared snapshots document kept changing while a restore tried to write it."""


def _snapshot_entry(stores: BackupStores, owner: str) -> Optional[Any]:
    del stores
    return (_load_existing(snapshots_storage()) or {}).get(owner)


def _update_snapshots(change: Callable[[dict[str, Any]], bool]) -> None:
    """Apply ``change`` to the shared snapshots document, saving it if ``change`` returns ``True``.

    The document holds every owner's entry. On S3 the write lands only if
    nobody wrote it since the read (``save_if_match``), so another owner's
    snapshot recorded meanwhile is never lost; a lost race reads again. The
    file and SSM stores have no conditional write, as for
    ``pension_snapshots.record_snapshot``.
    """
    storage = snapshots_storage()
    load_versioned = getattr(storage, "load_versioned", None)
    save_if_match = getattr(storage, "save_if_match", None)
    if load_versioned is None or save_if_match is None:
        data = _load_existing(storage) or {}
        if change(data):
            storage.save(data)
        return
    for _ in range(_SNAPSHOT_WRITE_ATTEMPTS):
        raw, etag = load_versioned()
        data = raw or {}
        if not change(data):
            return
        try:
            save_if_match(data, etag)
        except PreconditionFailed:
            continue
        return
    raise SnapshotWriteConflict(f"gave up after {_SNAPSHOT_WRITE_ATTEMPTS} attempts")


def _write_snapshot_entry(stores: BackupStores, owner: str, entry: dict[str, Any]) -> None:
    del stores

    def put(data: dict[str, Any]) -> bool:
        data[owner] = entry
        return True

    _update_snapshots(put)


def _delete_snapshot_entry(stores: BackupStores, owner: str) -> None:
    del stores
    _update_snapshots(lambda data: data.pop(owner, None) is not None)


OWNER_DOCUMENT_KINDS: tuple[OwnerDocumentKind, ...] = (
    OwnerDocumentKind(
        rel="investment_plan.json",
        read=lambda s, o: PLAN_DOCUMENTS.read(o, s.data_root),
        write=lambda s, o, d: _ignore_path(PLAN_DOCUMENTS.write(o, d, s.data_root)),
        delete=lambda s, o: PLAN_DOCUMENTS.delete(o, s.data_root),
        validate=lambda o, d: parse_problem(lambda: parse_plan(d, o), "investment plan"),
    ),
    OwnerDocumentKind(
        rel="decision_journal.json",
        read=lambda s, o: JOURNAL_DOCUMENTS.read(o, s.data_root),
        write=lambda s, o, d: _ignore_path(JOURNAL_DOCUMENTS.write(o, d, s.data_root)),
        delete=lambda s, o: JOURNAL_DOCUMENTS.delete(o, s.data_root),
        validate=_validate_journal,
    ),
    OwnerDocumentKind(
        rel="contribution_schedule.json",
        read=lambda s, o: SCHEDULE_DOCUMENTS.read(o, s.data_root),
        write=lambda s, o, d: _ignore_path(SCHEDULE_DOCUMENTS.write(o, d, s.data_root)),
        delete=lambda s, o: SCHEDULE_DOCUMENTS.delete(o, s.data_root),
        validate=lambda o, d: parse_problem(lambda: parse_schedule(d, o), "contribution schedule"),
    ),
    OwnerDocumentKind(
        rel="retirement_readiness.json",
        read=lambda s, o: _load_existing(readiness_history.owner_storage(o)),
        write=lambda s, o, d: readiness_history.owner_storage(o).save(d),
        delete=lambda s, o: _delete(readiness_history.owner_storage(o)),
        validate=_validate_list_document("runs"),
    ),
    OwnerDocumentKind(
        rel="plan_briefs.json",
        read=lambda s, o: _load_existing(plan_brief_store.owner_storage(o, s.data_root)),
        write=lambda s, o, d: plan_brief_store.owner_storage(o, s.data_root).save(d),
        delete=lambda s, o: _delete(plan_brief_store.owner_storage(o, s.data_root)),
        validate=_validate_list_document("briefs"),
    ),
    OwnerDocumentKind(
        rel="pension_snapshot.json",
        read=_snapshot_entry,
        write=_write_snapshot_entry,
        delete=_delete_snapshot_entry,
        validate=lambda o, d: model_problem(PensionSnapshot, d),
    ),
)
KINDS_BY_REL = {kind.rel: kind for kind in OWNER_DOCUMENT_KINDS}


def _ignore_path(_: Any) -> None:
    """Drop a value only returned for the caller's information (a written path, a parsed model)."""


# --- validation of owner-folder documents ------------------------------------


def _validate_settings(owner: str, document: Any) -> Optional[str]:
    if not isinstance(document, dict):
        return NOT_AN_OBJECT
    if problem := owner_mismatch(owner, document.get("owner")):
        return problem  # the app writes none, but one naming someone else is not this owner's
    policy = document.get(POLICY_KEY)
    if policy is not None and not isinstance(policy, dict):
        return f"{POLICY_KEY} must be an object"
    pension = model_problem(PensionForecastSettings, document.get(PENSION_SETTINGS_KEY) or {})
    if pension:
        return f"{PENSION_SETTINGS_KEY}: {pension}"
    note = document.get(PLAN_NOTE_KEY)
    if note is not None and (problem := model_problem(PlanNote, note)):
        return f"{PLAN_NOTE_KEY}: {problem}"
    if policy is not None and (problem := parse_problem(lambda: parse_policy(policy), "allocation policy")):
        return f"{POLICY_KEY}: {problem}"
    return parse_problem(lambda: validate_stored_user_config(document), "settings document")


def _validate_person(owner: str, document: Any) -> Optional[str]:
    if not isinstance(document, dict):
        return NOT_AN_OBJECT
    return owner_mismatch(owner, document.get("owner")) or model_problem(PersonMetadata, document)


def _transaction_problem(owner: str, account: str, number: int, row: Any) -> Optional[str]:
    """Why ledger row ``number`` cannot be restored, or ``None``.

    A row naming another owner is refused: the transactions API lets a row's own
    ``owner`` win over its file's, so it would be reported as that owner's.
    """
    from backend.routes.transactions import Transaction

    if not isinstance(row, dict):
        return f"transaction {number} is not an object"
    if problem := owner_mismatch(owner, row.get("owner")):
        return f"transaction {number}: {problem}"
    if problem := model_problem(Transaction, {**row, "owner": owner, "account": account}):
        return f"transaction {number}: {problem}"
    return None


def _validate_ledger(owner: str, account: str, document: Any) -> Optional[str]:
    if not isinstance(document, dict):
        return NOT_AN_OBJECT
    rows = document.get("transactions", [])
    if not isinstance(rows, list):
        return "transactions must be a list"
    if problem := owner_mismatch(owner, document.get("owner")):
        return problem
    for number, row in enumerate(rows, start=1):
        if problem := _transaction_problem(owner, account, number, row):
            return problem
    return None


def _is_iso_date(value: Any) -> bool:
    """Whether ``value`` is a date the approvals loader reads (``datetime.fromisoformat``)."""
    if not isinstance(value, str):
        return False
    try:
        datetime.fromisoformat(value)
    except ValueError:
        return False
    return True


def _validate_dated_list(key: str, date_keys: tuple[str, ...]) -> Validator:
    """An object holding a list under ``key``: the only shape the accounts store reads and writes.

    Each entry's date is the first of ``date_keys`` it has, as the app reads it.
    The app's loaders also take a bare list, but the store reads such a file as
    unreadable, so no export holds one and a restore could not write one.
    """

    def validate(owner: str, document: Any) -> Optional[str]:
        if not isinstance(document, dict):
            return NOT_AN_OBJECT
        if problem := owner_mismatch(owner, document.get("owner")):
            return problem
        items = document.get(key)
        if not isinstance(items, list):
            return f"expected a list of {key}"
        for number, item in enumerate(items, start=1):
            if not isinstance(item, dict) or not isinstance(item.get("ticker"), str):
                return f"{key} entry {number} needs a ticker"
            if not _is_iso_date(next((item[k] for k in date_keys if item.get(k)), None)):
                return f"{key} entry {number} needs {date_keys[0]} as a date"
        return None

    return validate


def _validate_object(owner: str, document: Any) -> Optional[str]:
    del owner
    return None if isinstance(document, dict) else NOT_AN_OBJECT


def _validate_account(owner: str, document: Any) -> Optional[str]:
    if not isinstance(document, dict):
        return NOT_AN_OBJECT
    return owner_mismatch(owner, document.get("owner")) or model_problem(AccountRecord, document)


_FOLDER_VALIDATORS: dict[str, Validator] = {
    PERSON_FILE: _validate_person,
    "settings.json": _validate_settings,
    # approvals.load_approvals reads approved_on, else date; requests are only written with requested_on.
    "approvals.json": _validate_dated_list("approvals", ("approved_on", "date")),
    "approval_requests.json": _validate_dated_list("requests", ("requested_on",)),
}


def _validate_folder_document(owner: str, name: str, document: Any) -> Optional[str]:
    if not _FILE_RE.match(name):
        return "not a file name an owner folder uses"
    if name in _FOLDER_VALIDATORS:
        return _FOLDER_VALIDATORS[name](owner, document)
    if name.endswith(_TRANSACTIONS_SUFFIX):
        return _validate_ledger(owner, name.removesuffix(_TRANSACTIONS_SUFFIX), document)
    if name.removesuffix(".json").lower() in ACCOUNT_METADATA_STEMS:
        return _validate_object(owner, document)
    return _validate_account(owner, document)


def validate_document(owner: str, rel: str, document: Any) -> Optional[str]:
    """Why ``document`` cannot be restored as ``owner``'s ``rel``, or ``None`` when it can.

    The text names the problem from the document and the models alone, never from
    an exception, because it is shown to the user (see :mod:`.problems`).
    """
    if rel.startswith(ACCOUNT_DIR):
        return _validate_folder_document(owner, rel[len(ACCOUNT_DIR) :], document)
    if rel in KINDS_BY_REL:
        return KINDS_BY_REL[rel].validate(owner, document)
    return "not something a backup holds"


# --- the owner's whole set ---------------------------------------------------


def read_owner_documents(stores: BackupStores, owner: str) -> tuple[dict[str, Any], list[str]]:
    """Every object ``owner`` has stored, by archive path, and the ones that could not be read.

    A document that is listed but cannot be read is never silently treated as
    absent: it is returned in the second list, so an export can say so and a
    restore can refuse to go ahead (it could not put it back after a failure).
    """
    documents: dict[str, Any] = {}
    unreadable: list[str] = []
    names, _ = account_file_names(stores, owner)
    for name in names:
        document = read_account_file(stores, owner, name)
        if document is None:
            unreadable.append(f"{ACCOUNT_DIR}{name}")
        else:
            documents[f"{ACCOUNT_DIR}{name}"] = document
    for kind in OWNER_DOCUMENT_KINDS:
        try:
            document = kind.read(stores, owner)
        except (OSError, ValueError, RuntimeError, ClientError, BotoCoreError) as exc:
            logger.warning(
                "Backup: cannot read %s for %s: %s",
                sanitise_log_value(kind.rel),
                sanitise_log_value(owner),
                sanitise_log_value(type(exc).__name__),
            )
            unreadable.append(kind.rel)
            continue
        if document is not None:
            documents[kind.rel] = document
    return documents, unreadable


def write_document(stores: BackupStores, owner: str, rel: str, document: Any) -> None:
    if rel.startswith(ACCOUNT_DIR):
        write_account_file(stores, owner, rel[len(ACCOUNT_DIR) :], document)
    else:
        KINDS_BY_REL[rel].write(stores, owner, document)


def delete_document(stores: BackupStores, owner: str, rel: str) -> None:
    if rel.startswith(ACCOUNT_DIR):
        delete_account_file(stores, owner, rel[len(ACCOUNT_DIR) :])
    else:
        KINDS_BY_REL[rel].delete(stores, owner)


def same_document(left: Any, right: Any) -> bool:
    """Whether two documents hold the same data, whatever their key order or layout."""
    return json.dumps(left, sort_keys=True) == json.dumps(right, sort_keys=True)


NOT_INCLUDED: tuple[NotIncluded, ...] = (
    NotIncluded(
        what="Moneyhub connection tokens and push-notification subscriptions",
        reason="Secrets tied to a login or a device: link Moneyhub and turn on notifications again after a restore.",
    ),
    NotIncluded(
        what="Your own items not tied to an owner: goals, instrument notes, price triggers, watchlists, "
        "chat history, nudges, quests and the trail",
        reason="Stored under the signed-in person, not a household owner; not yet part of a backup.",
    ),
    NotIncluded(
        what="Household documents shared between owners: properties and mortgages, and the provider list",
        reason="Not owned by one owner, so they cannot be restored owner by owner; not yet part of a backup.",
    ),
    NotIncluded(
        what="Alert thresholds, digest settings and fund-upkeep thresholds",
        reason="Kept in documents shared with other owners; not yet part of a backup.",
    ),
    NotIncluded(
        what="Broker trade logs (trades.csv) and other non-JSON files in an owner's folder",
        reason="Not yet part of a backup.",
    ),
    NotIncluded(
        what="Prices, timeseries, instrument data, reports, bot runs, digests, trend-watch reports, "
        "import logs and other caches",
        reason="Shared reference data or results the app recreates; they are not yours to restore.",
    ),
)
