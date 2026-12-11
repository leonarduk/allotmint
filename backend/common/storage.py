"""Simple JSON storage abstraction.

The alerts module persists user thresholds and push subscription metadata as
JSON.  This file provides a tiny pluggable interface that can back the data
with a local file (for tests), an S3 object or an AWS Systems Manager
Parameter Store entry.  The storage is selected via URI scheme:

``file:///path/to/file.json``      -> local file
``s3://bucket/key.json``          -> S3 object
``ssm://parameter-name``          -> Parameter Store

Each backend quietly returns an empty dictionary on read failures to keep the
application resilient in environments where the store has not been
provisioned yet.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Optional, Protocol, Tuple
from urllib.parse import urlparse

from botocore.exceptions import BotoCoreError, ClientError

from backend.common.conditional_store import PreconditionFailed
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)


class JSONStorage(Protocol):
    """Protocol for simple JSON key-value storage."""

    def load(self) -> Dict[str, Any]:
        """Return the stored JSON object or an empty dict."""

    def save(self, data: Dict[str, Any]) -> None:
        """Persist ``data``."""


@dataclass
class FileJSONStorage:
    path: Path

    def load(self) -> Dict[str, Any]:
        if not self.path.exists():
            return {}
        try:
            return json.loads(self.path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("Failed to read %s: %s", self.path, sanitise_log_value(exc))
            return {}

    def save(self, data: Dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(data))

    def load_existing(self) -> Optional[Dict[str, Any]]:
        """The stored object, ``None`` when the file does not exist; an unreadable file raises.

        Unlike :meth:`load`, a corrupt file is never an empty document, so a
        backup cannot silently leave it out (#12101).
        """
        if not self.path.exists():
            return None
        return json.loads(self.path.read_text())

    def delete(self) -> None:
        """Remove the file; nothing to do when it does not exist."""
        self.path.unlink(missing_ok=True)


@dataclass
class S3JSONStorage:
    bucket: str
    key: str
    client: Any | None = None

    def _client(self):
        if self.client is None:
            import boto3  # type: ignore

            self.client = boto3.client("s3")
        return self.client

    def load(self) -> Dict[str, Any]:
        try:
            obj = self._client().get_object(Bucket=self.bucket, Key=self.key)
            return json.loads(obj["Body"].read())
        except (ClientError, BotoCoreError, json.JSONDecodeError) as exc:
            logger.warning("S3 load failed for %s/%s: %s", self.bucket, self.key, sanitise_log_value(exc))
            return {}

    def load_existing(self) -> Optional[Dict[str, Any]]:
        """The stored object, or ``None`` when the key does not exist; any other failure raises.

        Unlike :meth:`load`, a failed read is never an empty document. Callers
        that read, modify and write back (plans, the decision journal, #11159)
        would otherwise overwrite real data after a transient error. A missing
        key reads as ``NoSuchKey`` only when the caller has ``s3:ListBucket``
        on the prefix; without it S3 answers 403, which raises here.
        """
        return self.load_versioned()[0]

    def load_versioned(self) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        """:meth:`load_existing` plus the object's ETag (``None`` when the key does not exist).

        Pass the ETag to :meth:`save_if_match` to write back only if nobody
        else has written the object since this read (#11291).
        """
        try:
            obj = self._client().get_object(Bucket=self.bucket, Key=self.key)
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") in _MISSING_KEY_CODES:
                return None, None
            raise
        return json.loads(obj["Body"].read()), obj.get("ETag")

    def save(self, data: Dict[str, Any]) -> None:
        body = json.dumps(data).encode("utf-8")
        self._client().put_object(Bucket=self.bucket, Key=self.key, Body=body)

    def delete(self) -> None:
        """Remove the object; S3 treats deleting a missing key as success."""
        self._client().delete_object(Bucket=self.bucket, Key=self.key)

    def save_if_match(self, data: Dict[str, Any], etag: Optional[str]) -> None:
        """Write ``data`` only if the object's ETag is still ``etag`` (``None``: it must not exist).

        S3 checks the condition atomically (``IfMatch``/``IfNoneMatch``), so a
        concurrent write between :meth:`load_versioned` and this call raises
        :class:`~backend.common.conditional_store.PreconditionFailed` instead
        of being overwritten. Any other failure propagates.
        """
        body = json.dumps(data).encode("utf-8")
        condition = {"IfMatch": etag} if etag else {"IfNoneMatch": "*"}
        try:
            self._client().put_object(Bucket=self.bucket, Key=self.key, Body=body, **condition)
        except ClientError as exc:
            # 412: the object changed since it was read. 409: S3 reports a
            # conditional write racing another write to the same key.
            if exc.response.get("Error", {}).get("Code") in _PRECONDITION_CODES:
                raise PreconditionFailed() from exc
            raise


_MISSING_KEY_CODES = frozenset({"NoSuchKey", "404", "NotFound"})
_PRECONDITION_CODES = frozenset({"PreconditionFailed", "ConditionalRequestConflict"})


def list_s3_json_stems(bucket: str, prefix: str, client: Any | None = None) -> list[str]:
    """Names of the ``<prefix>/<name>.json`` objects directly under ``prefix``, without ``.json``.

    Errors propagate: an empty list must mean "nothing stored", not "could not list".
    """
    if client is None:
        import boto3  # type: ignore

        client = boto3.client("s3")
    base = f"{prefix.strip('/')}/" if prefix.strip("/") else ""
    stems: list[str] = []
    for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=base):
        for item in page.get("Contents") or []:
            name = str(item.get("Key", ""))[len(base) :]
            if "/" not in name and name.endswith(".json") and len(name) > len(".json"):
                stems.append(name.removesuffix(".json"))
    return sorted(stems)


@dataclass
class ParameterStoreJSONStorage:
    """Parameter Store backed JSON storage.

    Defaults to ``SecureString`` since the JSON payloads persisted through
    this class (alert thresholds, push subscription secrets, etc.) are
    treated as secrets. Pass ``type="String"`` explicitly for parameters
    that must remain readable in plaintext.
    """

    name: str
    client: Any | None = None
    type: str = "SecureString"

    def _client(self):
        if self.client is None:
            import boto3  # type: ignore

            self.client = boto3.client("ssm")
        return self.client

    def load(self) -> Dict[str, Any]:
        try:
            resp = self._client().get_parameter(Name=self.name, WithDecryption=True)
            return json.loads(resp["Parameter"]["Value"])
        except (ClientError, BotoCoreError, json.JSONDecodeError) as exc:
            logger.warning("Parameter Store load failed for %s: %s", self.name, sanitise_log_value(exc))
            return {}

    def save(self, data: Dict[str, Any]) -> None:
        self._client().put_parameter(
            Name=self.name,
            Value=json.dumps(data),
            Type=self.type,
            Overwrite=True,
        )

    def delete(self) -> None:
        """Remove the parameter; nothing to do when it does not exist."""
        try:
            self._client().delete_parameter(Name=self.name)
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "ParameterNotFound":
                raise


def get_storage(uri: str, *, param_type: str = "SecureString") -> JSONStorage:
    """Return a :class:`JSONStorage` for ``uri``.

    Parameters
    ----------
    uri:
        Storage location specified as ``file://``, ``s3://`` or ``ssm://``.
    param_type:
        SSM parameter type used when ``uri`` resolves to a
        :class:`ParameterStoreJSONStorage`. Defaults to ``SecureString``;
        pass ``"String"`` for non-secret config so it isn't needlessly
        encrypted. Ignored for other schemes.
    """

    parsed = urlparse(uri)
    scheme = parsed.scheme or "file"

    if scheme == "s3":
        return S3JSONStorage(bucket=parsed.netloc, key=parsed.path.lstrip("/"))

    if scheme in {"ssm", "ssm-param", "parameter"}:
        name = parsed.netloc + parsed.path
        # Preserve the leading slash for hierarchical names written as
        # ``ssm:///allotmint/...``. The two-slash legacy form
        # ``ssm://parameter/name`` has a netloc and remains relative.
        if parsed.netloc:
            name = name.lstrip("/")
        return ParameterStoreJSONStorage(name=name, type=param_type)

    # default to file-based storage
    if scheme in {"file", ""}:
        path = parsed.path
        if parsed.netloc:
            path = os.path.join(parsed.netloc, path.lstrip("/"))
        if not os.path.isabs(path):
            path = os.path.join(os.getcwd(), path)
        return FileJSONStorage(path=Path(path))

    raise ValueError(f"Unsupported storage scheme: {scheme}")


__all__ = [
    "JSONStorage",
    "FileJSONStorage",
    "S3JSONStorage",
    "ParameterStoreJSONStorage",
    "get_storage",
    "list_s3_json_stems",
]
