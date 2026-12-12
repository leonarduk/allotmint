"""Stored retirement-plan verdicts, for "since last visit" and the plan brief (#12079).

Each time the Dashboard works out the saved plan's verdict (the plan status,
#12071) the browser records it here: the figures (the year the money lasts to
or runs out, the money left at the end), the inputs they were worked out from, and,
when there was an earlier verdict, the change in the money left split by
cause. The browser does the arithmetic, so the verdict is the same calculation
as Pension Forecast (``frontend/src/utils/savedPlan.ts``); this module only
stores snapshots, reports the money paid in and out since one was taken, and
adds stored changes up for the monthly brief.

Snapshots live in one JSON document per owner, ``<base>/<owner>.json`` as
``{"owner": ..., "snapshots": [...]}``, oldest first, capped at
:data:`MAX_SNAPSHOTS`. ``<base>`` is ``PLAN_VERDICTS_URI`` when set
(``s3://<bucket>/plan_verdicts`` in AWS) and otherwise
``<data_root>/plan_verdicts`` beside ``plan_briefs/``.

One snapshot per visit: a snapshot recorded within :data:`SESSION_GAP` of the
latest replaces it, so a reload compares with the visit before rather than
with itself a minute ago. The same gap picks the baseline: the latest snapshot
older than it, which is exactly the one the next snapshot follows.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import math
import os
import re
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional
from urllib.parse import urlparse

from botocore.exceptions import BotoCoreError, ClientError

from backend.common.path_utils import safe_join
from backend.common.pension import is_defined_benefit_account, is_defined_contribution_account
from backend.common.storage import FileJSONStorage, S3JSONStorage
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

PLAN_VERDICTS_DIRNAME = "plan_verdicts"
PLAN_VERDICTS_URI_ENV = "PLAN_VERDICTS_URI"
#: Roughly a year of weekly visits; the brief only needs the last month.
MAX_SNAPSHOTS = 60
#: Must match ``VISIT_SESSION_GAP_MS`` in ``frontend/src/lib/sinceLastVisit.ts``.
SESSION_GAP = dt.timedelta(hours=1)
#: The causes, in the order the browser swaps them (time first, assumptions last).
PART_KEYS = ("time", "ledger", "markets", "spending", "assumptions")

# Same owner-id shape as backend/plan_brief/store.py.
_OWNER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$")
_FLOW_SIGNS = {"DEPOSIT": 1.0, "TRANSFER_IN": 1.0, "WITHDRAWAL": -1.0, "TRANSFER_OUT": -1.0}


def _storage(owner: str, data_root: Path) -> S3JSONStorage | FileJSONStorage:
    if not _OWNER_RE.match(owner or ""):
        raise ValueError(f"Invalid owner id {owner!r}")
    uri = os.getenv(PLAN_VERDICTS_URI_ENV, "").strip()
    if uri.startswith("s3://"):
        parsed = urlparse(uri)
        prefix = parsed.path.strip("/")
        return S3JSONStorage(bucket=parsed.netloc, key=f"{prefix}/{owner}.json" if prefix else f"{owner}.json")
    base = Path(uri) if uri else Path(data_root) / PLAN_VERDICTS_DIRNAME
    return FileJSONStorage(safe_join(base, f"{owner}.json"))


def _instant(value: Any) -> Optional[dt.datetime]:
    """An aware UTC datetime from a stored ISO instant, or None."""
    try:
        parsed = dt.datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


class VerdictStoreUnavailable(RuntimeError):
    """The stored verdicts exist but could not be read, so they must not be overwritten."""


def _read_document(owner: str, data_root: Path) -> Optional[dict[str, Any]]:
    """The owner's stored document, or ``None`` when none is stored; any other failure raises.

    Unlike ``JSONStorage.load``, a failed read is never an empty document, so a
    save after a transient S3 error cannot replace the whole history (the
    #11159 rule ``OwnerDocumentStore.read`` follows). In S3 a missing key reads
    as missing only with ``s3:ListBucket`` on the prefix; without it S3
    answers 403, which raises here.
    """
    storage = _storage(owner, data_root)
    try:
        if isinstance(storage, S3JSONStorage):
            document = storage.load_existing()
        else:
            # Read, then tell missing from unreadable: no window between a check and the read.
            try:
                text: Optional[str] = storage.path.read_text(encoding="utf-8")
            except FileNotFoundError:
                text = None
            document = json.loads(text) if text is not None else None
    except (OSError, ValueError, ClientError, BotoCoreError) as exc:
        raise VerdictStoreUnavailable(str(exc)) from exc
    if document is not None and not isinstance(document, dict):
        raise VerdictStoreUnavailable("stored verdicts are not a JSON object")
    return document


def _snapshots(document: Optional[Mapping[str, Any]]) -> list[dict[str, Any]]:
    stored = (document or {}).get("snapshots") or []
    snapshots = [s for s in stored if isinstance(s, dict) and _instant(s.get("recorded_at"))]
    return sorted(snapshots, key=lambda s: _instant(s["recorded_at"]))  # type: ignore[arg-type,return-value]


def load_snapshots(owner: str, data_root: Path) -> list[dict[str, Any]]:
    """Every stored snapshot for ``owner`` with a readable ``recorded_at``, oldest first.

    For reading only: a store that cannot be read is logged and gives no
    snapshots, so the digest and the brief just show no change.
    """
    try:
        return _snapshots(_read_document(owner, data_root))
    except VerdictStoreUnavailable as exc:
        logger.warning("Stored retirement verdicts unreadable: %s", sanitise_log_value(exc))
        return []


def baseline(owner: str, data_root: Path, now: dt.datetime) -> Optional[dict[str, Any]]:
    """The latest snapshot older than :data:`SESSION_GAP`: what this visit is compared with."""
    cutoff = now - SESSION_GAP
    earlier = [s for s in load_snapshots(owner, data_root) if _instant(s["recorded_at"]) <= cutoff]  # type: ignore[operator]
    return earlier[-1] if earlier else None


def _people(snapshot: Mapping[str, Any]) -> list[str]:
    people = (snapshot.get("inputs") or {}).get("people") or []
    return sorted(str(person.get("owner")) for person in people if isinstance(person, Mapping))


def _keeping_checks(replaced: Mapping[str, Any], snapshot: dict[str, Any]) -> dict[str, Any]:
    """``snapshot``, with the replaced one's plan status checks when it has none yet.

    The browser stores a visit's verdict before its data checks have answered
    (#12188), so a reload left early, or a failed second write, must not drop
    the checks already stored. Never carried to a plan for other people.
    """
    if snapshot.get("checks") is None and replaced.get("checks") is not None and _people(replaced) == _people(snapshot):
        return {**snapshot, "checks": replaced["checks"]}
    return snapshot


def save_snapshot(owner: str, data_root: Path, snapshot: Mapping[str, Any], now: dt.datetime) -> dict[str, Any]:
    """Store ``snapshot`` stamped with ``now``; returns what was stored.

    Replaces the latest snapshot when that one is less than :data:`SESSION_GAP`
    old. Not locked (read-modify-write), like the plan brief store: two tabs
    saving at the same moment can drop one snapshot, and the next visit
    records a new one. Raises :class:`VerdictStoreUnavailable`, writing
    nothing, when the stored snapshots cannot be read.
    """
    stamped = {**dict(snapshot), "recorded_at": now.isoformat(timespec="seconds"), "as_of": now.date().isoformat()}
    snapshots = _snapshots(_read_document(owner, data_root))
    if snapshots and now - _instant(snapshots[-1]["recorded_at"]) < SESSION_GAP:  # type: ignore[operator]
        stamped = _keeping_checks(snapshots.pop(), stamped)
    snapshots.append(stamped)
    _storage(owner, data_root).save({"owner": owner, "snapshots": snapshots[-MAX_SNAPSHOTS:]})
    return stamped


# --------------------------------------------------------------------------- ledger


def _is_savings_account(account: str) -> bool:
    """The accounts the forecast counts as savings (``frontend/src/utils/isaSavings.ts``).

    Neither a pension pot nor a defined benefit scheme, and not a Junior ISA
    (the child's money).
    """
    if is_defined_contribution_account(account) or is_defined_benefit_account(account):
        return False
    return "jisa" not in re.split(r"[^a-z0-9]+", account.strip().lower())


def _row_date(tx: Mapping[str, Any]) -> Optional[dt.date]:
    try:
        return dt.date.fromisoformat(str(tx.get("date"))[:10])
    except ValueError:
        return None


def _gbp(tx: Mapping[str, Any]) -> Optional[float]:
    """The row's GBP amount: ``amount_minor`` pence on a GBP row, else units at the GBP price."""

    def finite(value: Any) -> Optional[float]:
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        return number if math.isfinite(number) else None

    if str(tx.get("currency") or "GBP").upper() == "GBP":
        minor = finite(tx.get("amount_minor"))
        if minor is not None:
            return abs(minor) / 100.0
    units, price = finite(tx.get("units")), finite(tx.get("price_gbp"))
    return abs(units * price) if units is not None and price is not None else None


def account_flows_between(transactions: Iterable[Mapping[str, Any]], after: dt.date, until: dt.date) -> dict[str, Any]:
    """Net money paid into pension pots and into savings in ``(after, until]``.

    ``transactions`` are one owner's rows tagged with ``account``
    (:func:`backend.plan_brief.drift.load_owner_transactions`). Deposits and
    transfers in count as paid in; withdrawals and transfers out as taken out.
    A transfer of holdings counts at its GBP value. Rows with no date or no
    GBP amount are counted in ``skipped`` and left out.
    """
    totals = {"pension_gbp": 0.0, "savings_gbp": 0.0}
    skipped = 0
    for tx in transactions:
        sign = _FLOW_SIGNS.get(str(tx.get("type") or tx.get("kind") or "").strip().upper())
        if sign is None:
            continue
        account = str(tx.get("account") or "")
        key = (
            "pension_gbp"
            if is_defined_contribution_account(account)
            else "savings_gbp" if _is_savings_account(account) else None
        )
        if key is None:
            continue
        day, amount = _row_date(tx), _gbp(tx)
        if day is None or amount is None:
            skipped += 1
        elif after < day <= until:
            totals[key] += sign * amount
    return {**{key: round(value, 2) for key, value in totals.items()}, "skipped": skipped}


# --------------------------------------------------------------------------- brief


def _end_money(snapshot: Mapping[str, Any]) -> Optional[float]:
    """Pots and savings left at the end; None on verdicts stored before #12188."""
    value = (snapshot.get("verdict") or {}).get("end_money_gbp")
    return float(value) if isinstance(value, (int, float)) and math.isfinite(value) else None


def _parts(change: Any) -> Optional[dict[str, float]]:
    """A stored step's parts, or None unless every cause is there as a finite number.

    A step with some causes missing is not filled in with zeros: its change
    stays unexplained rather than being credited to the causes it names.
    """
    parts = change.get("parts_gbp") if isinstance(change, Mapping) else None
    if not isinstance(parts, Mapping) or not set(PART_KEYS) <= set(parts):
        return None
    values = {key: parts[key] for key in PART_KEYS}
    if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in values.values()):
        return None
    return {key: float(value) for key, value in values.items()}


def _day(snapshot: Mapping[str, Any]) -> Optional[dt.date]:
    """The UTC day a snapshot was recorded, from its stored instant (not its ``as_of`` text)."""
    instant = _instant(snapshot.get("recorded_at"))
    return instant.astimezone(dt.timezone.utc).date() if instant else None


def change_since(snapshots: list[dict[str, Any]], since: dt.date) -> Optional[dict[str, Any]]:
    """How the verdict moved from the snapshot at or before ``since`` to the latest one.

    The start is the latest snapshot recorded on or before ``since`` (the last
    visit that day, when there were several), dated by its recorded instant.
    Each later snapshot was split against the one just before it, so walking
    them in order explains every step. The parts are the stored per-visit parts
    added up, so they are the same figures the digest showed. A step whose
    snapshot has no parts for its predecessor (the split failed, a snapshot in
    between was lost, or its stored parts are incomplete) goes into
    ``unexplained_gbp`` instead, so the parts and it still add up to the
    change. The starting snapshot is the earliest one when none is that old.
    None when no snapshot was recorded after the starting one.

    The amounts are the money left at the end of the plan (#12188). Verdicts
    stored before it was recorded compare by their years only: ``change_gbp``
    and ``parts_gbp`` are None when either end of the window lacks it, and a
    step is split only when both its verdicts have it (older parts explained
    the lowest savings balance, a different figure).
    """
    usable: list[tuple[dict[str, Any], dt.date]] = []
    for snapshot in snapshots:
        day = _day(snapshot)
        if day is not None and isinstance((snapshot.get("verdict") or {}).get("end_year"), int):
            usable.append((snapshot, day))
    if len(usable) < 2:
        return None
    start = max((i for i, (_, day) in enumerate(usable) if day <= since), default=0)
    if start == len(usable) - 1:
        return None
    parts = dict.fromkeys(PART_KEYS, 0.0)
    for (previous, _), (current, _) in zip(usable[start:], usable[start + 1 :]):
        change = current.get("change")
        step = _parts(change)
        # Parts worked out against another snapshot don't explain this step.
        if (
            step is not None
            and _end_money(previous) is not None
            and _end_money(current) is not None
            and isinstance(change, Mapping)
            and change.get("previous_recorded_at") == previous.get("recorded_at")
        ):
            for key in PART_KEYS:
                parts[key] += step[key]
    (first, first_day), (last, last_day) = usable[start], usable[-1]
    result = {
        "since": first_day.isoformat(),
        "as_of": last_day.isoformat(),
        "previous": first.get("verdict"),
        "current": last.get("verdict"),
    }
    before, after = _end_money(first), _end_money(last)
    if before is None or after is None:
        return {**result, "change_gbp": None, "parts_gbp": None, "unexplained_gbp": 0.0}
    total = round(after - before, 2)
    rounded = {key: round(value, 2) for key, value in parts.items()}
    return {
        **result,
        "change_gbp": total,
        "parts_gbp": rounded,
        # Whatever the stored parts don't explain (steps with no split, and
        # rounding), so the parts and this always add up to the change.
        "unexplained_gbp": round(total - sum(rounded.values()), 2),
    }
