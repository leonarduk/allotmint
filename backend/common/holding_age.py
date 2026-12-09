"""How long each position has been held, from an account's transaction ledger (#11862).

A holding's age is the start of its *current continuous holding*: the date of
the earliest BUY since the instrument was last fully sold out.  The age is
unknown (``None``) whenever the ledger cannot say: the units arrived by a
transfer, an undated row, or a cost-estimate row (whose date is today's price
date, not a purchase), or the instrument has no ticker.
"""

from __future__ import annotations

import json
import logging
from datetime import date
from pathlib import Path
from typing import Any, Mapping, Sequence

from backend.common.holdings_rebuild import (
    _ACQUIRE,
    _DISPOSE,
    _EPS,
    _ISO_DATE_RE,
    COST_ESTIMATE_FLAG,
    _instrument_key,
    _quantity,
    _sort_key,
)
from backend.common.ticker_utils import canonical_ticker
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

_UNKNOWN = "unknown"


def holding_start_dates(transactions: Sequence[Mapping[str, Any]]) -> dict[str, date | None]:
    """Start of each currently held instrument's continuous holding, keyed by canonical ticker.

    Only instruments still held (units above zero after replay) appear.  The
    value is ``None`` when the current holding's start cannot be dated.
    """
    units: dict[str, float] = {}
    start: dict[str, Any] = {}
    for _idx, tx in sorted(enumerate(transactions), key=_sort_key):
        tx_type = str(tx.get("type") or "").upper()
        if tx_type not in _ACQUIRE and tx_type not in _DISPOSE:
            continue
        key = _instrument_key(tx, {})
        qty = _quantity(tx)
        if key is None or not qty:
            continue
        held = units.get(key, 0.0)
        if tx_type in _DISPOSE:
            held = max(held - qty, 0.0)
            units[key] = held
            if held <= _EPS:
                units[key] = 0.0
                start.pop(key, None)
            continue
        if held <= _EPS:
            start.pop(key, None)
        units[key] = held + qty
        if key in start:
            # Already started (a known date, or already unknown): later buys don't move it.
            continue
        day = str(tx.get("date") or "")[:10]
        dated_buy = tx_type != "TRANSFER_IN" and _ISO_DATE_RE.match(day) and tx.get(COST_ESTIMATE_FLAG) is not True
        start[key] = date.fromisoformat(day) if dated_buy else _UNKNOWN
    return {k: (None if start.get(k) in (None, _UNKNOWN) else start[k]) for k, v in units.items() if v > _EPS}


def load_account_start_dates(owner_dir: Path, stem: str) -> dict[str, date | None]:
    """:func:`holding_start_dates` for ``<owner_dir>/<stem>_transactions.json``; ``{}`` when unreadable."""
    wanted = f"{stem}_transactions.json".lower()
    for path in sorted(owner_dir.glob("*_transactions.json")):
        if path.name.lower() != wanted:
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("Days held skipped %s: %s", sanitise_log_value(path.name), sanitise_log_value(exc))
            return {}
        rows = data.get("transactions") if isinstance(data, dict) else None
        return holding_start_dates([t for t in rows or [] if isinstance(t, dict)])
    return {}


def _annotate_entry(entry: dict[str, Any], since: date | None, today: date) -> None:
    entry["held_since"] = since.isoformat() if since else None
    entry["days_held"] = max(0, (today - since).days) if since else None


def annotate_days_held(plan: Any, starts_by_account: Mapping[str, Mapping[str, date | None]], today: date) -> None:
    """Add ``held_since`` / ``days_held`` to every position in ``plan``, in place.

    A position is any dict with a ``ticker`` and an ``accounts`` list.  Each
    account entry gets its own figures; the position takes the longest known
    one (``None`` when no account's is known).
    """
    if isinstance(plan, list):
        for item in plan:
            annotate_days_held(item, starts_by_account, today)
        return
    if not isinstance(plan, dict):
        return
    accounts = plan.get("accounts")
    if plan.get("ticker") and isinstance(accounts, list) and all(isinstance(a, dict) for a in accounts):
        ticker = canonical_ticker(str(plan["ticker"]))
        known: list[date] = []
        for entry in accounts:
            since = starts_by_account.get(str(entry.get("account_id")), {}).get(ticker)
            _annotate_entry(entry, since, today)
            if since:
                known.append(since)
        _annotate_entry(plan, min(known) if known else None, today)
        return
    for value in plan.values():
        if isinstance(value, (list, dict)):
            annotate_days_held(value, starts_by_account, today)
