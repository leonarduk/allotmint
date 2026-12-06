"""Per-run import summaries (#11769).

Every import attempt -- a file upload, a holdings export or a live Moneyhub
pull -- leaves one :class:`ImportRun` per owner it touched, including failed
attempts, so "did the file load, what was dropped, which symbols had no ticker?"
can be answered after the request has returned. Before this the outcome existed
only in the HTTP response and in log lines.

Records live beside the bot run records (``<BOTS_STORAGE_URI>/import_runs/<owner>.json``),
not in the owner's account directory: much of the backend treats every
``*.json`` file in that directory as an account document, so a summary file
there would be misread as one.

Only the file *name* is kept, never its contents. Records are newest first and
trimmed to :data:`MAX_RUNS` per owner; each keeps at most :data:`MAX_REJECTS`
rejected rows and :data:`MAX_UNMAPPED` unmapped symbols (the counts stay exact).
"""

from __future__ import annotations

import logging
import re
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Literal, Mapping, Optional

from pydantic import BaseModel, Field, ValidationError, field_validator

from backend.bots.store import storage_for
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

MAX_RUNS = 50
MAX_REJECTS = 50
MAX_UNMAPPED = 50
MAX_FIELD_LENGTH = 200

RunStatus = Literal["succeeded", "partial", "failed"]
RowStatus = Literal["accepted", "rejected", "duplicate"]

_OWNER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@+-]*$")

# Serialises read-modify-write of an owner's run document within one process.
_lock = threading.Lock()


class RejectedRow(BaseModel):
    reason: str
    ticker: Optional[str] = None
    name: Optional[str] = None
    date: Optional[str] = None


class ImportRun(BaseModel):
    id: str
    owner: str
    provider: str
    source_file: Optional[str] = None
    accounts: List[str] = Field(default_factory=list)
    started_at: datetime
    finished_at: datetime
    status: RunStatus
    error: Optional[str] = None
    rows_read: int = 0
    rows_accepted: int = 0
    rows_rejected: int = 0
    rows_duplicate: int = 0
    rejects: List[RejectedRow] = Field(default_factory=list)
    unmapped_symbols: List[str] = Field(default_factory=list)

    @field_validator("started_at", "finished_at")
    @classmethod
    def _aware_utc(cls, value: datetime) -> datetime:
        """Treat naive times as UTC so records always sort and compare."""

        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


@dataclass(frozen=True)
class RowOutcome:
    """What happened to one row an importer returned.

    ``owner`` is the owner the row was bound for (``None`` when it could not be
    resolved). A row that names an instrument (``name``) but has no ``ticker`` is
    an unmapped symbol.
    """

    owner: Optional[str]
    status: RowStatus
    account: Optional[str] = None
    reason: Optional[str] = None
    ticker: Optional[str] = None
    date: Optional[str] = None
    name: Optional[str] = None

    @property
    def unmapped_symbol(self) -> Optional[str]:
        return self.name if self.name and not self.ticker else None


def outcome_from_row(
    status: RowStatus, row: Mapping[str, Any], fallback_owner: Optional[str] = None, reason: Optional[str] = None
) -> RowOutcome:
    """A :class:`RowOutcome` from a parsed or persisted row's field mapping."""

    def text(key: str) -> Optional[str]:
        value = row.get(key)
        return str(value).strip() or None if value is not None else None

    return RowOutcome(
        owner=text("owner") or fallback_owner,
        status=status,
        account=text("account"),
        reason=reason,
        ticker=text("ticker"),
        date=text("date"),
        name=text("instrument_name"),
    )


def _clip(value: Optional[str]) -> Optional[str]:
    return value[:MAX_FIELD_LENGTH] if value else value


def safe_source_name(filename: Optional[str]) -> Optional[str]:
    """The base name of an uploaded file, or ``None`` -- never a client-supplied path."""

    name = re.split(r"[\\/]", filename or "")[-1].strip()
    return _clip(name) or None


def _storage(owner: str) -> Any:
    if not _OWNER_RE.match(owner) or ".." in owner:
        raise ValueError(f"Invalid owner {owner!r}")
    return storage_for(f"import_runs/{owner}.json")


def _load(owner: str) -> List[ImportRun]:
    data = _storage(owner).load()
    rows = data.get("runs") if isinstance(data, dict) else None
    records: List[ImportRun] = []
    for row in rows or []:
        try:
            records.append(ImportRun.model_validate(row))
        except ValidationError as exc:
            logger.warning(
                "Ignoring malformed import run for %s: %s", sanitise_log_value(owner), sanitise_log_value(exc)
            )
    return records


def _save(run: ImportRun) -> None:
    with _lock:
        records = [r for r in _load(run.owner) if r.id != run.id]
        records.append(run)
        records.sort(key=lambda r: r.started_at, reverse=True)
        _storage(run.owner).save({"runs": [r.model_dump(mode="json") for r in records[:MAX_RUNS]]})


def _status(outcomes: List[RowOutcome], error: Optional[str]) -> RunStatus:
    if error:
        return "failed"
    return "partial" if any(o.status == "rejected" for o in outcomes) else "succeeded"


def _build_run(
    owner: str,
    outcomes: List[RowOutcome],
    *,
    provider: str,
    source_file: Optional[str],
    started_at: datetime,
    error: Optional[str],
) -> ImportRun:
    rejects = [
        RejectedRow(
            reason=_clip(o.reason) or "rejected", ticker=_clip(o.ticker), name=_clip(o.name), date=_clip(o.date)
        )
        for o in outcomes
        if o.status == "rejected"
    ]
    symbols = list(dict.fromkeys(_clip(o.unmapped_symbol) for o in outcomes if o.unmapped_symbol))
    return ImportRun(
        id=f"{started_at.strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:8]}",
        owner=owner,
        provider=_clip(provider) or "",
        source_file=source_file,
        accounts=sorted({o.account for o in outcomes if o.account}),
        started_at=started_at,
        finished_at=datetime.now(timezone.utc),
        status=_status(outcomes, error),
        error=_clip(error),
        rows_read=len(outcomes),
        rows_accepted=sum(o.status == "accepted" for o in outcomes),
        rows_rejected=len(rejects),
        rows_duplicate=sum(o.status == "duplicate" for o in outcomes),
        rejects=rejects[:MAX_REJECTS],
        unmapped_symbols=[s for s in symbols if s][:MAX_UNMAPPED],
    )


def record_import_run(
    *,
    provider: str,
    source_file: Optional[str],
    outcomes: Iterable[RowOutcome],
    started_at: datetime,
    fallback_owner: Optional[str] = None,
    error: Optional[str] = None,
) -> List[ImportRun]:
    """Persist one run per owner the import touched and return them.

    Rows are grouped by their own owner, so an owner's record never describes
    another owner's rows. Outcomes with no owner, and a failed import that has
    no outcomes at all, fall back to ``fallback_owner`` (the form's ``owner`` or
    the signed-in caller). With no owner to file the run under, nothing is
    written and a warning is logged, since a record no one may read helps nobody.

    A failure to save is logged and swallowed: the import itself has already
    happened and must not be reported as failed because its summary was not.
    """

    rows = list(outcomes)
    by_owner: Dict[str, List[RowOutcome]] = {}
    for outcome in rows:
        owner = outcome.owner or fallback_owner
        if owner:
            by_owner.setdefault(owner, []).append(outcome)
    if not by_owner and fallback_owner:
        by_owner[fallback_owner] = []
    if not by_owner:
        logger.warning("Import run for %s not recorded: no owner to file it under", sanitise_log_value(provider))
        return []

    runs: List[ImportRun] = []
    for owner, owned in by_owner.items():
        try:
            run = _build_run(
                owner,
                owned,
                provider=provider,
                source_file=source_file,
                started_at=started_at,
                error=error,
            )
            _save(run)
        except Exception:  # noqa: BLE001 - the import already happened; see docstring
            logger.exception("Could not record import run for %s", sanitise_log_value(owner))
            continue
        runs.append(run)
    return runs


def list_import_runs(
    owner: str,
    *,
    account: Optional[str] = None,
    source: Optional[str] = None,
    limit: Optional[int] = None,
) -> List[ImportRun]:
    """``owner``'s runs, newest first, optionally filtered and capped at ``limit``.

    Both filters are exact matches compared case-insensitively (``str.casefold``),
    never substrings; an empty or ``None`` filter is ignored:

    - ``account`` keeps runs where any entry of ``ImportRun.accounts`` equals it
      (``"SIPP"`` matches ``"sipp"``; ``"isa"`` does not match ``"isa2"``).
    - ``source`` keeps runs whose ``provider`` *or* ``source_file`` equals it
      (``"Hargreaves"`` matches provider ``"hargreaves"``, ``"B.CSV"`` matches
      file ``"b.csv"``). A run matching on both is still returned once.

    allotmint-pro's ``get_ingest_status`` MCP tool relies on this contract.
    """

    records = _load(owner)
    if account:
        wanted = account.casefold()
        records = [r for r in records if any(a.casefold() == wanted for a in r.accounts)]
    if source:
        wanted = source.casefold()
        records = [r for r in records if wanted in (r.provider.casefold(), (r.source_file or "").casefold())]
    return records[:limit] if limit is not None else records


__all__ = [
    "MAX_RUNS",
    "ImportRun",
    "RejectedRow",
    "RowOutcome",
    "list_import_runs",
    "outcome_from_row",
    "record_import_run",
    "safe_source_name",
]
