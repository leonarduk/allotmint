"""Alert trigger settings per identity, and what each owner was last alerted about (#12080).

Two small JSON documents, through the storage abstraction the other alert
stores use (:mod:`backend.common.storage`):

* settings, saved from Alert Settings under the signed-in identity:
  ``{identity: {"drawdown_threshold": 0.15}}``. ``ALERT_TRIGGERS_URI`` when
  set, else ``s3://$DATA_BUCKET/alerts/alert_triggers.json``, else
  ``data/alert_triggers.json``.
* state, written by the daily checks so that a trigger fires once when its
  condition starts, not on every price refresh while it lasts:
  ``{"cost_basis": {owner: {ticker: {"side": "above" | "below", "threshold": t}}},
  "portfolio_drawdown": {owner: {"peak_date": d, "threshold": t}}}``, owners
  lower-cased. ``ALERT_TRIGGER_STATE_URI`` when set, else
  ``s3://$DATA_BUCKET/alerts/alert_trigger_state.json``, else
  ``data/alerts/alert_trigger_state.json``.

They are separate documents so the daily check never rewrites a setting saved
meanwhile. Across processes writes are last-writer-wins, as for the other
alert stores; a lock serialises them within one process. On S3, reads that
are written back, the daily check's read of the settings, and reads of the
state fail rather than return an empty document when the object cannot be
read, so a transient error neither wipes saved settings nor repeats every
alert (see :func:`_load_strict`).

Settings apply to an owner through :func:`owner_identities`: the owner's email,
then its id, never a viewer's.
"""

from __future__ import annotations

import math
import os
import threading
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional

from backend.common.storage import JSONStorage, get_storage
from backend.config import config

DRAWDOWN_FIELD = "drawdown_threshold"
#: The largest fall from the high a user may ask to be told about (90%).
MAX_DRAWDOWN_THRESHOLD = 0.9

_lock = threading.RLock()


def _uri(env: str, key: str, local: str) -> str:
    explicit = os.getenv(env)
    if explicit:
        return explicit
    bucket = os.getenv("DATA_BUCKET")
    if bucket:
        return f"s3://{bucket}/{key}"
    root = config.repo_root or Path(__file__).resolve().parents[2]
    return f"file://{Path(root) / 'data' / local}"


def _settings_storage() -> JSONStorage:
    return get_storage(_uri("ALERT_TRIGGERS_URI", "alerts/alert_triggers.json", "alert_triggers.json"))


def _state_storage() -> JSONStorage:
    return get_storage(
        _uri("ALERT_TRIGGER_STATE_URI", "alerts/alert_trigger_state.json", "alerts/alert_trigger_state.json")
    )


def _load(storage: JSONStorage) -> Dict[str, Any]:
    data = storage.load()
    return data if isinstance(data, dict) else {}


def _load_strict(storage: JSONStorage) -> Dict[str, Any]:
    """The stored document; ``{}`` when none exists.

    Only the S3 store has ``load_existing``, whose failed reads raise. The local
    file and SSM stores have no such read: theirs logs the failure and returns
    ``{}``, so there a corrupt document is replaced on the next write. Deployed
    stores are on S3 (see :func:`_uri`).
    """
    load_existing = getattr(storage, "load_existing", None)
    data = load_existing() if callable(load_existing) else storage.load()
    return data if isinstance(data, dict) else {}


def owner_identities(owner: str, email: Optional[str]) -> List[str]:
    """Lower-cased identities whose saved alert settings apply to ``owner``: its email, then its id.

    Never a viewer's: someone who may only view an owner's portfolio does not
    set that owner's alerts.
    """
    found: List[str] = []
    for value in (email, owner):
        cleaned = value.strip().lower() if isinstance(value, str) else ""
        if cleaned and cleaned not in found:
            found.append(cleaned)
    return found


def clean_drawdown_threshold(value: object) -> Optional[float]:
    """``value`` as a fraction above 0 and at most :data:`MAX_DRAWDOWN_THRESHOLD`, else ``None`` (off)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or not 0 < number <= MAX_DRAWDOWN_THRESHOLD:
        return None
    return number


def get_drawdown_threshold(identity: str) -> Optional[float]:
    """The portfolio fall-from-high threshold saved by ``identity``, or ``None`` when off."""
    with _lock:
        entry = _load(_settings_storage()).get(identity.strip().lower())
    return clean_drawdown_threshold(entry.get(DRAWDOWN_FIELD)) if isinstance(entry, dict) else None


def set_drawdown_threshold(identity: str, value: Optional[float]) -> None:
    """Save ``identity``'s fall-from-high threshold; ``None`` turns it off."""
    key = identity.strip().lower()
    with _lock:
        storage = _settings_storage()
        data = _load_strict(storage)
        entry = data.get(key)
        entry = dict(entry) if isinstance(entry, dict) else {}
        entry[DRAWDOWN_FIELD] = clean_drawdown_threshold(value)
        data[key] = entry
        storage.save(data)


def load_settings() -> Dict[str, Any]:
    """Every identity's saved trigger settings, ``{}`` when none are saved.

    Read strictly (:func:`_load_strict`): the daily check forgets every owner's
    last alert when nobody has a trigger on, so on S3 a failed read must raise
    rather than look like "nobody".
    """
    with _lock:
        return _load_strict(_settings_storage())


def any_drawdown_threshold(settings: Mapping[str, Any]) -> bool:
    """Whether any identity in ``settings`` has the fall-from-high alert on."""
    return any(
        isinstance(entry, dict) and clean_drawdown_threshold(entry.get(DRAWDOWN_FIELD)) is not None
        for entry in settings.values()
    )


def owner_drawdown_threshold(settings: Mapping[str, Any], owner: str, email: Optional[str]) -> Optional[float]:
    """The fall-from-high threshold in ``settings`` that applies to ``owner``, or ``None`` when off.

    The first of :func:`owner_identities` with a saved entry decides, so turning
    it off under the owner's email is not overridden by an entry under its id.
    """
    for identity in owner_identities(owner, email):
        entry = settings.get(identity)
        if isinstance(entry, dict) and DRAWDOWN_FIELD in entry:
            return clean_drawdown_threshold(entry[DRAWDOWN_FIELD])
    return None


def load_state(section: str) -> Dict[str, Any]:
    """One check's last-alerted state, keyed by owner."""
    with _lock:
        value = _load_strict(_state_storage()).get(section)
    return dict(value) if isinstance(value, dict) else {}


def save_state(section: str, value: Dict[str, Any]) -> None:
    """Replace one check's state, leaving the other checks' sections alone."""
    with _lock:
        storage = _state_storage()
        data = _load_strict(storage)
        data[section] = value
        storage.save(data)
