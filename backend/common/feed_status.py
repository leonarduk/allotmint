"""Last attempt, success and failure of each external data feed (#11621).

Provider modules call :func:`record_success` or :func:`record_failure` at the
point where they talk to a provider; ``GET /data-sources`` reads the records
back with :func:`load_record`. Each feed is one JSON document under
``FEED_STATUS_URI`` (default ``<BOTS_STORAGE_URI>/feed-status``, which the
deployed Lambdas that fetch can already write), so status survives restarts
and is shared between Lambda instances.

Recording is best effort and cheap: the price chain records once per ticker, so
a feed is written at most once per :data:`FLUSH_INTERVAL_SECONDS` and the rest
is held in memory until the next write or :func:`flush`. A failed read or write
is logged and never reaches the fetch that recorded it.
"""

from __future__ import annotations

import logging
import os
import re
import threading
import time
from contextlib import contextmanager
from dataclasses import asdict, dataclass, fields
from datetime import datetime, timezone
from typing import Any, Dict, Iterator, Optional

import requests
from botocore.exceptions import BotoCoreError, ClientError

from backend.bots.store import storage_base
from backend.common.storage import JSONStorage, get_storage
from backend.config import config
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

FEED_STATUS_ENV = "FEED_STATUS_URI"
FLUSH_INTERVAL_SECONDS = 60.0
MAX_ERROR_CHARS = 300

# Environment variables whose values must never appear in a stored error.
SECRET_ENV_VARS = (
    "ALPHA_VANTAGE_KEY",
    "ALLOTMINT_MCP_BRAVE_API_KEY",
    "MONEYHUB_CLIENT_ID",
    "MONEYHUB_CLIENT_SECRET",
    "ALPACA_KEY",
    "ALPACA_SECRET",
    "DATA_SYNC_GITHUB_TOKEN",
    "DEEPSEEK_API_KEY",
    "TELEGRAM_BOT_TOKEN",
)

_URL_RE = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+", re.IGNORECASE)
# urllib3 reports a failed request as "... with url: /path?query".
_PATH_QUERY_RE = re.compile(r"/[^\s?'\"]*\?[^\s'\"]*")
_SECRET_PARAM_RE = re.compile(r"((?:api_?key|token|secret|password|key)[\"']?\s*[=:]\s*)[^\s&,'\")]+", re.IGNORECASE)
# Statuses that mean the provider is refusing or failing, not "unknown ticker".
_FAULT_STATUSES = frozenset({401, 403, 429})


@dataclass(frozen=True)
class FeedRecord:
    """What is known about one feed; times are ISO-8601 UTC."""

    last_attempt: Optional[str] = None
    last_success: Optional[str] = None
    last_failure: Optional[str] = None
    last_error: Optional[str] = None
    consecutive_failures: int = 0


class FeedStatusUnavailable(RuntimeError):
    """The stored record of a feed could not be read."""


@dataclass
class _Pending:
    """Events of one feed not yet written to storage."""

    record: FeedRecord
    # A success among them restarts the failure streak the stored record holds.
    succeeded: bool = False


_lock = threading.Lock()
_write_lock = threading.Lock()
_pending: Dict[str, _Pending] = {}
_written_at: Dict[str, float] = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _storage(feed_id: str) -> JSONStorage:
    base = (os.getenv(FEED_STATUS_ENV) or f"{storage_base()}/feed-status").rstrip("/\\")
    return get_storage(f"{base}/{feed_id}.json", param_type="String")


def redact_error(error: object, *extra_secrets: Optional[str]) -> str:
    """``error`` as one short line with URLs, query strings and secrets removed.

    ``extra_secrets`` are credentials the caller holds that may not be in the
    environment or config, e.g. an ``api_key`` argument.
    """
    if isinstance(error, BaseException):
        text = f"{type(error).__name__}: {error}"
    else:
        text = str(error)
    secrets = [*extra_secrets, config.alpha_vantage_key, *(os.getenv(name) for name in SECRET_ENV_VARS)]
    for secret in secrets:
        if secret and len(secret) >= 4:
            text = text.replace(secret, "<redacted>")
    text = _URL_RE.sub("<url>", text)
    text = _PATH_QUERY_RE.sub("<url>", text)
    text = _SECRET_PARAM_RE.sub(r"\1<redacted>", text)
    return " ".join(sanitise_log_value(text).split())[:MAX_ERROR_CHARS]


@contextmanager
def redacted_request_errors(*secrets: Optional[str]) -> Iterator[None]:
    """Re-raise a ``requests`` error from the block with its message redacted (#11629).

    ``requests`` puts the full URL, query string included, in its messages. The
    type and ``response`` are kept; the original is dropped from the traceback.
    Wrap only the request and ``raise_for_status``: the JSON decode error of
    ``requests`` cannot be rebuilt this way.
    """
    try:
        yield
    except requests.RequestException as exc:
        raise type(exc)(redact_error(str(exc), *secrets), response=exc.response) from None


def is_provider_fault(exc: BaseException) -> bool:
    """Whether ``exc`` says the provider is broken, rather than that it lacks one ticker.

    A price fallback chain misses all the time: an unknown symbol or an empty
    answer must not mark the whole feed as failing. Connection errors,
    timeouts, rate limits, refused credentials and server errors do.
    """
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(status, int):
        return status >= 500 or status in _FAULT_STATUSES
    if "RateLimit" in type(exc).__name__:
        return True
    return isinstance(exc, (OSError, TimeoutError))


def record_success(feed_id: str) -> None:
    """The provider answered with usable data."""
    now = _now()
    _record(feed_id, lambda p: _Pending(_replace(p.record, last_attempt=now, last_success=now, failures=0), True))


def record_failure(feed_id: str, error: object) -> None:
    """A request to the provider failed; ``error`` is redacted before it is kept."""
    now = _now()
    message = redact_error(error)

    def apply(pending: _Pending) -> _Pending:
        record = pending.record
        updated = _replace(
            record, last_attempt=now, last_failure=now, last_error=message, failures=record.consecutive_failures + 1
        )
        return _Pending(updated, pending.succeeded)

    _record(feed_id, apply)


def record_if_provider_fault(feed_id: str, exc: BaseException) -> None:
    """:func:`record_failure` only when :func:`is_provider_fault` says so."""
    if is_provider_fault(exc):
        record_failure(feed_id, exc)


def _replace(record: FeedRecord, *, failures: int, **changes: Any) -> FeedRecord:
    return FeedRecord(**{**asdict(record), **changes, "consecutive_failures": failures})


def _record(feed_id: str, apply) -> None:
    with _lock:
        _pending[feed_id] = apply(_pending.get(feed_id) or _Pending(FeedRecord()))
        last = _written_at.get(feed_id)
        due = last is None or time.monotonic() - last >= FLUSH_INTERVAL_SECONDS
    if due:
        _write(feed_id)


def flush() -> None:
    """Write every feed with unwritten events (end of a refresh run, before a report)."""
    with _lock:
        feed_ids = list(_pending)
    for feed_id in feed_ids:
        _write(feed_id)


def _write(feed_id: str) -> None:
    with _write_lock:
        with _lock:
            pending = _pending.pop(feed_id, None)
            if pending is None:
                return
            _written_at[feed_id] = time.monotonic()
        try:
            storage = _storage(feed_id)
            try:
                stored = _read(storage)
            except FeedStatusUnavailable as exc:
                # A Lambda without s3:ListBucket gets 403 for a record that does
                # not exist yet; losing one old record is better than never writing.
                logger.warning(
                    "Replacing unreadable feed status %s: %s", sanitise_log_value(feed_id), sanitise_log_value(exc)
                )
                stored = FeedRecord()
            storage.save(asdict(_merge(stored, pending)))
        except Exception as exc:  # recording must never break the fetch being recorded
            logger.warning("Failed to save feed status %s: %s", sanitise_log_value(feed_id), sanitise_log_value(exc))


def _read(storage: JSONStorage) -> FeedRecord:
    # S3 ``load_existing`` tells a missing record (None) from a failed read.
    loader = getattr(storage, "load_existing", None) or storage.load
    try:
        return _parse(loader() or {})
    except (ClientError, BotoCoreError, OSError, TypeError, ValueError) as exc:
        raise FeedStatusUnavailable(str(exc)) from exc


def _parse(data: object) -> FeedRecord:
    """``data`` as a record; ``TypeError`` or ``ValueError`` when it is not a usable one."""
    if not isinstance(data, dict):
        raise ValueError("feed status is not a JSON object")
    known = {f.name for f in fields(FeedRecord)}
    record = FeedRecord(**{k: v for k, v in data.items() if k in known})
    for value in (record.last_attempt, record.last_success, record.last_failure):
        if value is not None:
            datetime.fromisoformat(value)
    if not isinstance(record.consecutive_failures, int) or not isinstance(record.last_error, (str, type(None))):
        raise ValueError("feed status has a field of the wrong type")
    return record


def _latest(first: Optional[str], second: Optional[str]) -> Optional[str]:
    return max((t for t in (first, second) if t), default=None)


def _merge(stored: FeedRecord, pending: _Pending) -> FeedRecord:
    """``stored`` brought up to date with ``pending`` (another instance may have written too)."""
    new = pending.record
    newer_failure = (new.last_failure or "") >= (stored.last_failure or "")
    streak = new.consecutive_failures + (0 if pending.succeeded else stored.consecutive_failures)
    return FeedRecord(
        last_attempt=_latest(stored.last_attempt, new.last_attempt),
        last_success=_latest(stored.last_success, new.last_success),
        last_failure=_latest(stored.last_failure, new.last_failure),
        last_error=new.last_error if new.last_error and newer_failure else stored.last_error,
        consecutive_failures=streak,
    )


def load_record(feed_id: str) -> FeedRecord:
    """The record of ``feed_id``, including events this process has not written yet.

    Raises :class:`FeedStatusUnavailable` when storage cannot be read, so a
    broken store is not reported as "never run".
    """
    stored = _read(_storage(feed_id))
    with _lock:
        pending = _pending.get(feed_id)
    return _merge(stored, pending) if pending else stored


def reset_memory() -> None:
    """Forget unwritten events and write times (tests)."""
    with _lock:
        _pending.clear()
        _written_at.clear()
