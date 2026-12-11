"""Every kind of per-owner object a backup holds, and how to read, check, write and remove it (#12101).

Each object is read and written through the store the app itself uses for it,
so a backup taken from local files restores into S3 and the other way round:

* ``account/<file>.json``: every JSON document in the owner's folder (person,
  accounts, ledgers, ``settings.json``, approvals, legacy files) through the
  writable accounts store. On AWS the read-only ``accounts/`` prefix is read
  too; a writable copy wins, as it does when the app reads.
* ``investment_plan.json``, ``decision_journal.json``,
  ``contribution_schedule.json``: :class:`~backend.common.owner_documents.OwnerDocumentStore`.
* ``retirement_readiness.json``, ``plan_briefs.json``: the owner's history documents.
* ``pension_snapshot.json``: the owner's entry in the shared snapshots document.

What a backup leaves out, and why, is :data:`NOT_INCLUDED`.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

from botocore.exceptions import BotoCoreError, ClientError
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.allowance_guardian.schedule import SCHEDULE_DOCUMENTS, parse_schedule
from backend.common.account_models import ACCOUNT_METADATA_STEMS, AccountRecord, PersonMetadata
from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
from backend.common.allocation_policy import POLICY_KEY, parse_policy
from backend.common.investment_plan import PLAN_DOCUMENTS, parse_plan
from backend.common.pension_settings import SETTINGS_KEY as PENSION_SETTINGS_KEY
from backend.common.pension_settings import PensionForecastSettings
from backend.common.pension_snapshots import snapshots_storage
from backend.common.storage import FileJSONStorage, JSONStorage
from backend.common.user_config import validate_stored_user_config
from backend.data_backup.archive import NotIncluded
from backend.decision_journal.store import JOURNAL_DOCUMENTS, Journal
from backend.plan_brief import store as plan_brief_store
from backend.retirement import history as readiness_history

AccountsStore = LocalAccountsStore | S3AccountsStore

ACCOUNT_DIR = "account/"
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
    """``owner``'s JSON documents, and those only the read-only shared prefix holds."""
    writable = {name for name in stores.accounts.list_owner_files(owner) if _FILE_RE.match(name)}
    shared: set[str] = set()
    if stores.shared_accounts is not None:
        shared = {name for name in stores.shared_accounts.list_owner_files(owner) if _FILE_RE.match(name)}
    return sorted(writable | shared), shared - writable


def read_account_file(stores: BackupStores, owner: str, name: str) -> Optional[dict[str, Any]]:
    """One owner-folder document, the writable copy first; ``None`` when unreadable or absent."""
    document = stores.accounts.read_document(owner, name)
    if document is None and stores.shared_accounts is not None:
        document = stores.shared_accounts.read_document(owner, name)
    return document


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
    validate: Callable[[str, Any], None]


def _load_existing(storage: JSONStorage) -> Optional[dict[str, Any]]:
    """The stored document, ``None`` when there is none; a failed read raises.

    ``FileJSONStorage.load`` reads a corrupt file as ``{}``, which a backup must not
    mistake for "no document", so local files are read strictly here. It is done here
    rather than as ``FileJSONStorage.load_existing``, because other stores probe for
    that method by name and would change behaviour.
    """
    if isinstance(storage, FileJSONStorage):
        return json.loads(storage.path.read_text()) if storage.path.exists() else None
    loader = getattr(storage, "load_existing", None)
    if loader is not None:
        return loader()
    return storage.load() or None


def _delete(storage: JSONStorage) -> None:
    storage.delete()  # type: ignore[attr-defined]


def _owner_matches(owner: str, document: Mapping[str, Any]) -> None:
    """Refuse a document naming another owner: the app would file it under that owner."""
    stored = document.get("owner")
    if stored is not None and (not isinstance(stored, str) or stored.strip().casefold() != owner.casefold()):
        raise ValueError(f"owner is {stored!r}, not {owner!r}")


def _validate_list_document(key: str) -> Callable[[str, Any], None]:
    def validate(owner: str, document: Any) -> None:
        if not isinstance(document, dict):
            raise ValueError("expected a JSON object")
        _owner_matches(owner, document)
        items = document.get(key, [])
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            raise ValueError(f"{key} must be a list of objects")

    return validate


def _validate_journal(owner: str, document: Any) -> None:
    journal = Journal.model_validate(document)
    if journal.owner != owner:
        raise ValueError(f"owner is {journal.owner!r}, not {owner!r}")


def _snapshot_entry(stores: BackupStores, owner: str) -> Optional[Any]:
    del stores
    return (_load_existing(snapshots_storage()) or {}).get(owner)


def _write_snapshot_entry(stores: BackupStores, owner: str, entry: dict[str, Any]) -> None:
    del stores
    storage = snapshots_storage()
    data = _load_existing(storage) or {}
    data[owner] = entry
    storage.save(data)


def _delete_snapshot_entry(stores: BackupStores, owner: str) -> None:
    del stores
    storage = snapshots_storage()
    data = _load_existing(storage) or {}
    if owner in data:
        del data[owner]
        storage.save(data)


OWNER_DOCUMENT_KINDS: tuple[OwnerDocumentKind, ...] = (
    OwnerDocumentKind(
        rel="investment_plan.json",
        read=lambda s, o: PLAN_DOCUMENTS.read(o, s.data_root),
        write=lambda s, o, d: _ignore_path(PLAN_DOCUMENTS.write(o, d, s.data_root)),
        delete=lambda s, o: PLAN_DOCUMENTS.delete(o, s.data_root),
        validate=lambda o, d: _ignore_path(parse_plan(d, o)),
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
        validate=lambda o, d: _ignore_path(parse_schedule(d, o)),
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
        validate=lambda o, d: _ignore_path(PensionSnapshot.model_validate(d)),
    ),
)
KINDS_BY_REL = {kind.rel: kind for kind in OWNER_DOCUMENT_KINDS}


def _ignore_path(_: Any) -> None:
    """Drop a value only returned for the caller's information (a written path, a parsed model)."""


# --- validation of owner-folder documents ------------------------------------


def _validate_settings(owner: str, document: Any) -> None:
    del owner
    if not isinstance(document, dict):
        raise ValueError("expected a JSON object")
    PensionForecastSettings.model_validate(document.get(PENSION_SETTINGS_KEY) or {})
    policy = document.get(POLICY_KEY)
    if policy is not None:
        if not isinstance(policy, dict):
            raise ValueError(f"{POLICY_KEY} must be an object")
        parse_policy(policy)
    validate_stored_user_config(document)


def _validate_person(owner: str, document: Any) -> None:
    if not isinstance(document, dict):
        raise ValueError("expected a JSON object")
    _owner_matches(owner, document)
    PersonMetadata.model_validate(document)


def _validate_ledger(owner: str, account: str, document: Any) -> None:
    from backend.routes.transactions import Transaction

    if not isinstance(document, dict):
        raise ValueError("expected a JSON object")
    _owner_matches(owner, document)
    rows = document.get("transactions", [])
    if not isinstance(rows, list):
        raise ValueError("transactions must be a list")
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            raise ValueError(f"transaction {index + 1} is not an object")
        try:
            Transaction.model_validate({**row, "owner": owner, "account": account})
        except ValidationError as exc:
            raise ValueError(f"transaction {index + 1}: {_first_error(exc)}") from exc


def _validate_dated_list(key: str, date_key: str) -> Callable[[str, Any], None]:
    def validate(owner: str, document: Any) -> None:
        del owner
        items = document.get(key) if isinstance(document, dict) else document
        if not isinstance(items, list):
            raise ValueError(f"expected a list of {key}")
        for index, item in enumerate(items):
            if not isinstance(item, dict) or not isinstance(item.get("ticker"), str):
                raise ValueError(f"{key} entry {index + 1} needs a ticker")
            if not isinstance(item.get(date_key, item.get("date")), str):
                raise ValueError(f"{key} entry {index + 1} needs {date_key}")

    return validate


def _validate_object(owner: str, document: Any) -> None:
    del owner
    if not isinstance(document, dict):
        raise ValueError("expected a JSON object")


def _validate_account(owner: str, document: Any) -> None:
    if not isinstance(document, dict):
        raise ValueError("expected a JSON object")
    _owner_matches(owner, document)
    AccountRecord.model_validate(document)


_FOLDER_VALIDATORS: dict[str, Callable[[str, Any], None]] = {
    "person.json": _validate_person,
    "settings.json": _validate_settings,
    "approvals.json": _validate_dated_list("approvals", "approved_on"),
    "approval_requests.json": _validate_dated_list("requests", "requested_on"),
}


def _first_error(exc: ValidationError) -> str:
    err = exc.errors()[0]
    location = ".".join(str(part) for part in err["loc"])
    return f"{location}: {err['msg']}" if location else err["msg"]


def _validate_folder_document(owner: str, name: str, document: Any) -> None:
    if not _FILE_RE.match(name):
        raise ValueError("not a file name an owner folder uses")
    if name in _FOLDER_VALIDATORS:
        _FOLDER_VALIDATORS[name](owner, document)
    elif name.endswith(_TRANSACTIONS_SUFFIX):
        _validate_ledger(owner, name.removesuffix(_TRANSACTIONS_SUFFIX), document)
    elif name.removesuffix(".json").lower() in ACCOUNT_METADATA_STEMS:
        _validate_object(owner, document)
    else:
        _validate_account(owner, document)


def validate_document(owner: str, rel: str, document: Any) -> Optional[str]:
    """Why ``document`` cannot be restored as ``owner``'s ``rel``, or ``None`` when it can."""
    try:
        if rel.startswith(ACCOUNT_DIR):
            _validate_folder_document(owner, rel[len(ACCOUNT_DIR) :], document)
        elif rel in KINDS_BY_REL:
            KINDS_BY_REL[rel].validate(owner, document)
        else:
            return "not something a backup holds"
    except ValidationError as exc:
        return _first_error(exc)
    except ValueError as exc:
        return str(exc)
    return None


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
            unreadable.append(f"{kind.rel} ({type(exc).__name__})")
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
