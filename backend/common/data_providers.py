from __future__ import annotations

import json
import logging
import os
import threading
from dataclasses import dataclass
from pathlib import Path, PurePath, PurePosixPath
from typing import Any, Dict, List, Optional

from botocore.exceptions import BotoCoreError, ClientError

from backend.common.account_models import is_account_file_stem
from backend.common.path_utils import safe_join

logger = logging.getLogger(__name__)

DATA_BUCKET_ENV = "DATA_BUCKET"
PLOTS_PREFIX = "accounts/"
# Prefix (relative to the data bucket) under which per-owner writable account
# documents live.  Kept distinct from the read-only ``accounts/`` demo prefix
# so writes can never mutate the shared dataset.
WRITABLE_ACCOUNTS_PREFIX = (os.getenv("WRITABLE_ACCOUNTS_PREFIX") or "writable-accounts").strip("/")
WRITABLE_PLOTS_PREFIX = f"{WRITABLE_ACCOUNTS_PREFIX}/"
# Every prefix an account can be discovered under.  ``accounts/`` stays first so
# an account present in both keeps the spelling it was already listed with.
ACCOUNT_READ_PREFIXES = (PLOTS_PREFIX, WRITABLE_PLOTS_PREFIX)


class MissingData(FileNotFoundError):
    """Raised when requested data does not exist."""


class ProviderUnavailable(RuntimeError):
    """Raised when a backing provider cannot be reached or initialized."""


class InvalidPayload(ValueError):
    """Raised when provider data exists but cannot be parsed or is empty.

    ``source`` is a short, response-safe label for the file -- its immediate
    parent directory and name, which for an account file is
    ``<owner>/<file>.json``; never an absolute path -- and ``reason`` the
    parser's own message, so a route can tell the caller which file is broken
    without leaking server paths (#11428). It is the one signal for an unreadable
    data file: ``raise_group_not_found`` re-raises it and maps every other error
    to 404. It stays a ``ValueError`` because loaders catch that to skip one bad
    file.
    """

    def __init__(self, message: str, *, source: str | None = None, reason: str | None = None) -> None:
        super().__init__(message)
        self.source = source
        self.reason = reason


def person_meta_keys(owner: str) -> tuple[str, str]:
    """S3 keys of ``owner``'s ``person.json``, in the order to read them.

    ``accounts/`` wins, unlike for account documents: ``S3AccountsStore.ensure_owner``
    scaffolds a writable ``person.json`` with an empty email and viewers, which
    must not replace the identity of an owner who already has one (#11560). The
    writable copy covers owners that exist only there.
    """

    return f"{PLOTS_PREFIX}{owner}/person.json", f"{WRITABLE_PLOTS_PREFIX}{owner}/person.json"


def is_missing_key_error(exc: ClientError) -> bool:
    """True when ``exc`` says the S3 object does not exist."""

    return str(exc.response.get("Error", {}).get("Code", "")) in {"NoSuchKey", "404", "NotFound"}


def _source_label(path: PurePath) -> str:
    """Return the immediate parent directory and name of *path*.

    ``accounts/alex/isa.json`` -> ``alex/isa.json``; a file with no parent
    gives just its name. Takes a local ``Path`` or a ``PurePosixPath`` of an
    S3 URI alike.
    """

    return f"{path.parent.name}/{path.name}" if path.parent.name else path.name


@dataclass(frozen=True)
class AccountObject:
    owner: str
    account: str
    data: Dict[str, Any]


@dataclass(frozen=True)
class OwnerMetadata:
    owner: str
    metadata: Dict[str, Any]


class LocalDataProvider:
    def load_account(self, owner: str, account: str, root: Path) -> AccountObject:
        # safe_join rejects path traversal sequences (e.g. "../", absolute paths) by
        # resolving the candidate path and verifying it remains under *root*.  A
        # ValueError from safe_join is re-raised as MissingData so callers receive a
        # FileNotFoundError subclass and route handlers can translate it to HTTP 404
        # without leaking that a traversal attempt was blocked.
        try:
            path = safe_join(root, owner, f"{account}.json")
        except ValueError as exc:
            raise MissingData(f"Invalid path for owner={owner!r} account={account!r}") from exc
        # _safe_json_load raises InvalidPayload carrying the path and a source label.
        data = _safe_json_load(path)
        return AccountObject(owner=owner, account=account, data=data)

    def load_person_meta(self, owner: str, root: Path) -> OwnerMetadata:
        # Same traversal guard as load_account: safe_join rejects "../" and absolute
        # paths; ValueError is re-raised as MissingData for consistent caller handling.
        try:
            path = safe_join(root, owner, "person.json")
        except ValueError as exc:
            raise MissingData(f"Invalid path for owner={owner!r}") from exc
        if not path.exists():
            raise MissingData(str(path))
        data = _safe_json_load(path)
        return OwnerMetadata(owner=owner, metadata=_extract_person_meta(data))

    def list_plots(self, current_user: Optional[str] = None) -> List[Dict[str, Any]]:
        raise NotImplementedError("Local plot discovery remains in data_loader")


class S3DataProvider:
    _client_lock = threading.Lock()

    def __init__(self, bucket: Optional[str] = None) -> None:
        self.bucket = bucket or os.getenv(DATA_BUCKET_ENV)
        if not self.bucket:
            raise ProviderUnavailable(f"Missing {DATA_BUCKET_ENV} env var for AWS account loading")
        self._cached_client: Optional[Any] = None

    def _client(self) -> Any:
        """Return a cached boto3 S3 client, reusing it across calls.

        boto3 clients are thread-safe and can be reused; creating a new
        client per call adds ~100-200ms of cold-start overhead each time
        (credential resolution, endpoint discovery). Reusing a single
        client eliminates this overhead on every account/person-meta load.

        Uses double-checked locking so concurrent callers on the same
        instance (e.g. Lambda execution environment reuse) can't both pass
        the initial None check and race to create duplicate clients.
        """
        if self._cached_client is not None:
            return self._cached_client
        with self._client_lock:
            if self._cached_client is not None:
                return self._cached_client
            try:
                import boto3  # type: ignore
            except Exception as exc:  # pragma: no cover - import failure is environment-specific
                raise ProviderUnavailable("boto3 is not available") from exc
            try:
                client = boto3.client("s3")
            except Exception as exc:  # pragma: no cover - client creation is environment-specific
                raise ProviderUnavailable("Unable to create S3 client") from exc
            self._cached_client = client
            return client

    def load_account(self, owner: str, account: str) -> AccountObject:
        """Load one account document; a writable copy replaces the ``accounts/`` one."""
        # The writable store names holdings files in lower case.
        writable = [f"{WRITABLE_PLOTS_PREFIX}{owner}/{name}.json" for name in dict.fromkeys((account, account.lower()))]
        data = self._load_first_json([*writable, f"{PLOTS_PREFIX}{owner}/{account}.json"])
        return AccountObject(owner=owner, account=account, data=data)

    def load_person_meta(self, owner: str) -> OwnerMetadata:
        data = self._load_first_json(list(person_meta_keys(owner)))
        return OwnerMetadata(owner=owner, metadata=_extract_person_meta(data))

    def list_plots(self, current_user: Optional[str] = None) -> List[Dict[str, Any]]:
        owners: Dict[str, List[str]] = {}
        for prefix in ACCOUNT_READ_PREFIXES:
            self._collect_accounts(prefix, owners)
        return [{"owner": owner, "accounts": accounts} for owner, accounts in sorted(owners.items())]

    def _collect_accounts(self, prefix: str, owners: Dict[str, List[str]]) -> None:
        """Add the accounts under ``prefix`` to ``owners``, de-duplicated case-insensitively."""
        client = self._client()
        token: str | None = None

        while True:
            params = {"Bucket": self.bucket, "Prefix": prefix}
            if token:
                params["ContinuationToken"] = token
            try:
                resp = client.list_objects_v2(**params)
            except Exception as exc:
                raise ProviderUnavailable(f"Unable to list objects in s3://{self.bucket}/{prefix}") from exc
            for item in resp.get("Contents", []):
                key = item.get("Key", "")
                if not key.lower().endswith(".json") or not key.startswith(prefix):
                    continue
                parts = key[len(prefix) :].split("/")
                if len(parts) != 2:
                    continue
                owner, filename = parts
                stem = Path(filename).stem
                if not is_account_file_stem(stem):
                    continue
                accounts = owners.setdefault(owner, [])
                if all(existing.lower() != stem.lower() for existing in accounts):
                    accounts.append(stem)
            if resp.get("IsTruncated"):
                token = resp.get("NextContinuationToken")
            else:
                break

    def _load_first_json(self, keys: List[str]) -> Dict[str, Any]:
        """Parse the first of ``keys`` that exists; ``MissingData`` when none does."""
        for key in keys[:-1]:
            try:
                return self._load_json(key)
            except MissingData:
                continue
        return self._load_json(keys[-1])

    def _load_json(self, key: str) -> Dict[str, Any]:
        obj = self._get_object(key)
        return _parse_json_body(obj.get("Body"), f"s3://{self.bucket}/{key}")

    def _get_object(self, key: str) -> Dict[str, Any]:
        client = self._client()
        try:
            return client.get_object(Bucket=self.bucket, Key=key)
        except ClientError as exc:
            if is_missing_key_error(exc):
                raise MissingData(f"s3://{self.bucket}/{key}") from exc
            raise ProviderUnavailable(f"Unable to load s3://{self.bucket}/{key}") from exc
        except BotoCoreError as exc:
            raise ProviderUnavailable(f"Unable to load s3://{self.bucket}/{key}") from exc
        except Exception as exc:
            raise ProviderUnavailable(f"Unable to load s3://{self.bucket}/{key}") from exc


def _safe_json_load(path: Path) -> Dict[str, Any]:
    """Load JSON from *path*, raising MissingData if absent and InvalidPayload if unreadable."""
    if not path.exists():
        raise MissingData(str(path))
    source = _source_label(path)
    if path.stat().st_size == 0:
        raise InvalidPayload(f"Empty JSON file: {path}", source=source, reason="empty file")
    with open(path, "r", encoding="utf-8-sig") as handle:
        txt = handle.read().strip()
    if not txt:
        raise InvalidPayload(f"Empty JSON file: {path}", source=source, reason="empty file")
    try:
        return json.loads(txt)
    except json.JSONDecodeError as exc:
        reason = f"line {exc.lineno} column {exc.colno}: {exc.msg}"
        raise InvalidPayload(f"Invalid JSON in {path}: {reason}", source=source, reason=reason) from exc


def _parse_json_body(body: Any, source: str) -> Dict[str, Any]:
    label = _source_label(PurePosixPath(source))
    txt = body.read().decode("utf-8-sig").strip() if body else ""
    if not txt:
        raise InvalidPayload(f"Empty JSON file: {source}", source=label, reason="empty file")
    try:
        return json.loads(txt)
    except json.JSONDecodeError as exc:
        reason = f"line {exc.lineno} column {exc.colno}: {exc.msg}"
        raise InvalidPayload(f"Invalid JSON file: {source}", source=label, reason=reason) from exc


def _extract_person_meta(data: Dict[str, Any]) -> Dict[str, Any]:
    meta: Dict[str, Any] = {}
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
    for key in allowed_keys:
        if key in data:
            meta[key] = data[key]
    if "viewers" in meta and not isinstance(meta["viewers"], list):
        del meta["viewers"]  # drop invalid viewers field; preserve other valid keys
    return meta
