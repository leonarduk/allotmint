"""Change log, undo data and lock for an owner's saved Pension Forecast inputs (#12123).

Kept in ``pension_history.json`` beside the owner's ``settings.json``, so it
follows the same owner access checks and is bounded to :data:`MAX_ENTRIES`.
"""

from __future__ import annotations

import json
import os
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from pydantic import BaseModel, Field, ValidationError

from backend.common.settings_file import SettingsUnreadableError, read_settings, settings_path

HISTORY_FILE = "pension_history.json"
MAX_ENTRIES = 50
#: Autosave fires on every pause, so one slipped slider or typed figure makes
#: several saves. Saves to the same fields this close together are one change.
COALESCE_WINDOW = timedelta(seconds=60)


class FieldChange(BaseModel):
    """One input's value before and after; ``None`` means the page default."""

    field: str
    old: Any = None
    new: Any = None


class LinkChange(BaseModel):
    """What a save did to another person's saved partner."""

    owner: str
    old: Optional[str] = None
    new: Optional[str] = None


class HistoryEntry(BaseModel):
    id: str
    at: datetime
    changes: list[FieldChange]
    links: list[LinkChange] = Field(default_factory=list)
    undone: bool = False


class PlanHistory(BaseModel):
    locked: bool = False
    #: Oldest first.
    entries: list[HistoryEntry] = Field(default_factory=list)

    def latest_undoable(self) -> Optional[HistoryEntry]:
        return next((entry for entry in reversed(self.entries) if not entry.undone), None)

    def record(self, changes: list[FieldChange], links: Optional[list[LinkChange]] = None) -> None:
        """Add ``changes``, folding them into the last entry when they continue it."""
        if not changes:
            return
        now = datetime.now(timezone.utc)
        links = links or []
        last = self.entries[-1] if self.entries else None
        merged = _merge_changes(last, changes, now)
        if last is None or merged is None:
            self.entries.append(HistoryEntry(id=uuid.uuid4().hex, at=now, changes=changes, links=links))
            del self.entries[:-MAX_ENTRIES]
            return
        last.at, last.changes, last.links = now, merged, _merge_links(last.links, links)

    def view(self) -> dict[str, Any]:
        """What the page shows: newest first, without the partner bookkeeping."""
        entries = [entry.model_dump(mode="json", exclude={"links"}) for entry in reversed(self.entries)]
        return {"locked": self.locked, "entries": entries}


def _merge_changes(
    last: Optional[HistoryEntry], changes: list[FieldChange], now: datetime
) -> Optional[list[FieldChange]]:
    """``changes`` folded into ``last``, or ``None`` when they are a separate change."""
    if last is None or last.undone or now - last.at > COALESCE_WINDOW:
        return None
    earlier = {change.field: change for change in last.changes}
    if set(earlier) != {change.field for change in changes}:
        return None
    merged = [FieldChange(field=c.field, old=earlier[c.field].old, new=c.new) for c in changes]
    # A change straight back is kept as its own entry, so "Undo" still means "the last save".
    return None if all(c.old == c.new for c in merged) else merged


def _merge_links(earlier: list[LinkChange], later: list[LinkChange]) -> list[LinkChange]:
    """One entry per person: where they started and where they ended up."""
    merged = {link.owner: link for link in earlier}
    for link in later:
        first = merged.get(link.owner)
        merged[link.owner] = LinkChange(owner=link.owner, old=first.old if first else link.old, new=link.new)
    return [link for link in merged.values() if link.old != link.new]


def diff_settings(old: dict[str, Any], new: dict[str, Any]) -> list[FieldChange]:
    return [
        FieldChange(field=key, old=old.get(key), new=new.get(key))
        for key in sorted(old.keys() | new.keys())
        if old.get(key) != new.get(key)
    ]


def history_path(owner: str, accounts_root: Optional[Path] = None) -> Path:
    return settings_path(owner, accounts_root).with_name(HISTORY_FILE)


def load_history(owner: str, accounts_root: Optional[Path] = None) -> PlanHistory:
    """The owner's history; raises :class:`SettingsUnreadableError` if it cannot be read.

    An unreadable file hides whether the plan is locked, so callers refuse to write.
    """
    path = history_path(owner, accounts_root)
    data = read_settings(path)
    try:
        return PlanHistory.model_validate(data)
    except ValidationError as exc:
        raise SettingsUnreadableError(f"Invalid pension history in {path.name}: {exc}") from exc


def save_history(owner: str, history: PlanHistory, accounts_root: Optional[Path] = None) -> None:
    """Replace the file in one step: a half-written one would block every later save."""
    path = history_path(owner, accounts_root)
    payload = json.dumps(history.model_dump(mode="json"), indent=2)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".pension_history.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
