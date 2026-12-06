"""Household property and mortgages (#11786).

One shared document, ``property.json``, lives at the root of the writable
accounts store (``accounts/property.json`` locally, ``writable-accounts/``
in S3), next to ``providers.json``. It is household-level rather than per
owner because a house is usually owned, and a mortgage owed, by several
people at once::

    {"revision": 3, "properties": [{"id": "...", "name": "...", ...}]}

Property and mortgages are **not** investment accounts. Nothing here feeds
holdings, allocation, performance, returns, trading costs, compliance, ISA
allowance or pension calculations. Amounts are GBP.

Writes are conditional on the document not having changed since it was read
(:mod:`backend.common.conditional_store`), as for the provider list.
"""

from __future__ import annotations

import json
import logging
import uuid
from datetime import date
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple, TypeVar

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
from backend.common.conditional_store import ConditionalStore, FileStore, PreconditionFailed, S3Store
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

AccountsStore = LocalAccountsStore | S3AccountsStore
_Result = TypeVar("_Result")
_WRITE_ATTEMPTS = 10

PROPERTY_FILE = "property.json"
_MAX_GBP = 1_000_000_000.0
_MAX_PROPERTIES = 50
_MAX_MORTGAGES = 10
_SPLIT_TOLERANCE = 0.01
_MAX_HISTORY = 500
Date = date  # ``date`` is also a field name below, which would shadow the type.


class PropertyUnreadableError(RuntimeError):
    """``property.json`` exists but does not hold a property list; it is left untouched."""


class PropertyBusyError(RuntimeError):
    """The document kept changing under a write, which was therefore not made."""


class Share(BaseModel):
    """One owner's percentage of a property, or of liability for a mortgage."""

    model_config = ConfigDict(extra="forbid")

    owner: str = Field(min_length=1, max_length=100)
    percent: float = Field(gt=0, le=100, allow_inf_nan=False)


def _check_split(shares: List[Share], what: str) -> List[Share]:
    if not shares:
        raise ValueError(f"{what} needs at least one owner")
    names = [s.owner.strip().casefold() for s in shares]
    if len(set(names)) != len(names):
        raise ValueError(f"{what} lists an owner more than once")
    total = sum(s.percent for s in shares)
    if abs(total - 100.0) > _SPLIT_TOLERANCE:
        raise ValueError(f"{what} percentages must add up to 100 (they add up to {total:g})")
    return shares


class ValuationPoint(BaseModel):
    """A property value recorded on a date (#11812)."""

    model_config = ConfigDict(extra="forbid")

    date: Date
    value_gbp: float = Field(ge=0, le=_MAX_GBP, allow_inf_nan=False)


class BalancePoint(BaseModel):
    """A mortgage balance recorded on a date (#11812)."""

    model_config = ConfigDict(extra="forbid")

    date: Date
    balance_gbp: float = Field(ge=0, le=_MAX_GBP, allow_inf_nan=False)


def _merged(points: List[Any], extra: List[Any]) -> List[Any]:
    """``points`` plus ``extra``, one per date (``extra`` wins), oldest first."""
    by_date = {p.date: p for p in points}
    by_date.update({p.date: p for p in extra})
    return [by_date[d] for d in sorted(by_date)]


def _latest_on_or_before(points: List[Any], when: date) -> Optional[Any]:
    """The most recent of ``points`` (oldest first) dated on or before ``when``, if any."""
    found = None
    for point in points:
        if point.date > when:
            break
        found = point
    return found


class Mortgage(BaseModel):
    """A mortgage secured on a property, as its latest statement gives it."""

    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = Field(None, max_length=64)
    lender: str = Field(min_length=1, max_length=100)
    balance_gbp: float = Field(ge=0, le=_MAX_GBP, allow_inf_nan=False)
    balance_date: date
    interest_rate_pct: float = Field(ge=0, le=100, allow_inf_nan=False)
    rate_type: Literal["fixed", "variable"]
    fixed_until: Optional[date] = None
    #: Give ``term_end_date`` or ``remaining_months``; the date wins if both are.
    term_end_date: Optional[date] = None
    remaining_months: Optional[int] = Field(None, ge=0, le=600)
    repayment_type: Literal["repayment", "interest_only"]
    monthly_payment_gbp: float = Field(ge=0, le=_MAX_GBP, allow_inf_nan=False)
    overpayment_monthly_gbp: float = Field(0.0, ge=0, le=_MAX_GBP, allow_inf_nan=False)
    liable: List[Share] = Field(max_length=20)
    #: Dated balances, oldest first; ``balance_gbp``/``balance_date`` are the latest of them.
    balances: List[BalancePoint] = Field(default_factory=list, max_length=_MAX_HISTORY)

    @field_validator("lender")
    @classmethod
    def _strip_lender(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Lender is required")
        return value

    @field_validator("liable")
    @classmethod
    def _liable_split(cls, value: List[Share]) -> List[Share]:
        return _check_split(value, "Liability split")

    @model_validator(mode="after")
    def _check(self) -> "Mortgage":
        if self.term_end_date is None and self.remaining_months is None:
            raise ValueError("Give a term end date or the remaining months")
        if self.rate_type == "variable" and self.fixed_until is not None:
            raise ValueError("A variable rate has no fixed-until date")
        # History: the current figure joins it (replacing the same date), and the
        # latest entry is the current figure. Files without history migrate here.
        history = _merged(self.balances, [BalancePoint(date=self.balance_date, balance_gbp=self.balance_gbp)])
        if len(history) > _MAX_HISTORY:
            raise ValueError(f"A mortgage can hold at most {_MAX_HISTORY} recorded balances")
        latest = history[-1]
        self.balances = history
        self.balance_gbp, self.balance_date = latest.balance_gbp, latest.date
        return self


class Property(BaseModel):
    """A house or other property the household owns."""

    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = Field(None, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    value_gbp: float = Field(ge=0, le=_MAX_GBP, allow_inf_nan=False)
    value_date: date
    purchase_price_gbp: Optional[float] = Field(None, ge=0, le=_MAX_GBP, allow_inf_nan=False)
    purchase_date: Optional[date] = None
    owners: List[Share] = Field(max_length=20)
    mortgages: List[Mortgage] = Field(default_factory=list, max_length=_MAX_MORTGAGES)
    #: Dated values, oldest first; ``value_gbp``/``value_date`` are the latest of them.
    valuations: List[ValuationPoint] = Field(default_factory=list, max_length=_MAX_HISTORY)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Name is required")
        return value

    @field_validator("owners")
    @classmethod
    def _owner_split(cls, value: List[Share]) -> List[Share]:
        return _check_split(value, "Ownership split")

    @model_validator(mode="after")
    def _history(self) -> Property:
        """Fold the purchase and current values into ``valuations`` (#11812)."""
        seed: List[ValuationPoint] = []
        if self.purchase_price_gbp is not None and self.purchase_date is not None:
            seed.append(ValuationPoint(date=self.purchase_date, value_gbp=self.purchase_price_gbp))
        # Purchase is only a starting point: a recorded value for that date wins.
        history = _merged(seed, self.valuations)
        history = _merged(history, [ValuationPoint(date=self.value_date, value_gbp=self.value_gbp)])
        if len(history) > _MAX_HISTORY:
            raise ValueError(f"A property can hold at most {_MAX_HISTORY} recorded values")
        latest = history[-1]
        self.valuations = history
        self.value_gbp, self.value_date = latest.value_gbp, latest.date
        return self

    def named_owners(self) -> List[str]:
        """Every owner named on the property or any of its mortgages, without repeats."""
        seen: Dict[str, str] = {}
        for share in [*self.owners, *(s for m in self.mortgages for s in m.liable)]:
            seen.setdefault(share.owner.casefold(), share.owner)
        return list(seen.values())

    def to_stored(self) -> Dict[str, Any]:
        return self.model_dump(mode="json", exclude_none=True)


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def with_ids(prop: Property, existing: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """``prop`` as a stored entry: its id kept (or made) and each mortgage given one."""
    if existing is not None:
        prop = _keep_history(prop, existing)
    entry = prop.to_stored()
    entry["id"] = (existing or {}).get("id") or new_id()
    for mortgage in entry.get("mortgages", []):
        mortgage["id"] = mortgage.get("id") or new_id()
    return entry


def _keep_history(prop: Property, existing: Dict[str, Any]) -> Property:
    """``prop`` with the stored history kept, so an edit never drops earlier entries.

    A value or balance in ``prop`` replaces the stored one for the same date.
    Mortgages are matched by id.
    """
    try:
        stored = Property.model_validate(existing)
    except ValidationError:
        return prop
    old = {m.id: m for m in stored.mortgages if m.id}
    merged = prop.model_copy(deep=True)
    merged.valuations = _merged(stored.valuations, prop.valuations)
    # A mortgage sent without its id (an older client) is matched to the stored
    # one with the same lender, not already matched by id, so history is not lost.
    claimed = {m.id for m in merged.mortgages if m.id in old}
    spare = [m for m in stored.mortgages if m.id not in claimed]
    for mortgage in merged.mortgages:
        before = old.get(mortgage.id) if mortgage.id else None
        if before is None and not mortgage.id:
            before = next((m for m in spare if m.lender.casefold() == mortgage.lender.casefold()), None)
            if before is not None:
                spare.remove(before)
                mortgage.id = before.id
        if before is not None:
            mortgage.balances = _merged(before.balances, mortgage.balances)
    # Re-run the checks so the current figure is the latest entry.
    return Property.model_validate(merged.model_dump(mode="json"))


def owner_share(shares: List[Share] | List[Dict[str, Any]], owner: str) -> float:
    """``owner``'s fraction (0-1) of a split, matching names ignoring case."""
    wanted = owner.casefold()
    total = 0.0
    for share in shares:
        name, percent = (share.owner, share.percent) if isinstance(share, Share) else (share["owner"], share["percent"])
        if name.casefold() == wanted:
            total += percent
    return total / 100.0


def _documents(store: AccountsStore) -> ConditionalStore:
    if isinstance(store, S3AccountsStore):
        return S3Store(bucket=store.bucket, prefix=store.prefix, client=store.client)
    if store.root is None:
        raise PropertyUnreadableError("accounts root not configured")
    return FileStore(root=store.root)


def _load(documents: ConditionalStore) -> Tuple[Dict[str, Any], Optional[str]]:
    stored = documents.read(PROPERTY_FILE)
    if stored is None:
        return {"properties": []}, None
    unreadable = PropertyUnreadableError(f"{PROPERTY_FILE} could not be read")
    try:
        document = json.loads(stored.data.decode("utf-8-sig"))
    except ValueError as exc:
        raise unreadable from exc
    if not isinstance(document, dict) or not isinstance(document.get("properties"), list):
        raise unreadable
    return document, stored.tag


def _parse(entry: Any) -> Optional[Property]:
    try:
        return Property.model_validate(entry)
    except ValidationError as exc:
        logger.warning("Skipping invalid property entry: %s", sanitise_log_value(exc.error_count()))
        return None


def read_properties(store: AccountsStore) -> List[Dict[str, Any]]:
    """Every readable property, ordered by name. An unreadable file reads as none."""
    try:
        entries = _load(_documents(store))[0]["properties"]
    except PropertyUnreadableError as exc:
        logger.warning("No property: %s", sanitise_log_value(exc))
        return []
    found = []
    for entry in entries:
        parsed = _parse(entry) if isinstance(entry, dict) and isinstance(entry.get("id"), str) else None
        if parsed is not None:
            # Normalised, so a file written before history existed reads with it.
            found.append(parsed.to_stored())
    return sorted(found, key=lambda e: e["name"].casefold())


def update_properties(store: AccountsStore, change: Callable[[List[Any]], _Result]) -> _Result:
    """Apply ``change`` to the stored list and save it, returning what ``change`` did.

    Reruns ``change`` on the newer list if someone saved meanwhile; an
    exception from it saves nothing. Never replaces a file that cannot be read.
    """
    documents = _documents(store)
    for _ in range(_WRITE_ATTEMPTS):
        document, tag = _load(documents)
        result = change(document["properties"])
        revision = document.get("revision")
        document["revision"] = revision + 1 if isinstance(revision, int) else 1
        data = (json.dumps(document, indent=2) + "\n").encode("utf-8")
        try:
            documents.write(PROPERTY_FILE, data, expect_tag=tag)
        except PreconditionFailed:
            continue
        return result
    raise PropertyBusyError("The property list is being changed; try again")


def find_by_id(entries: List[Any], property_id: str) -> Optional[Dict[str, Any]]:
    return next((e for e in entries if isinstance(e, dict) and e.get("id") == property_id), None)


def _scope_share(shares: List[Share], owners: List[str]) -> float:
    """The fraction (0-1) of a split held by ``owners`` together, each counted once."""
    scope = list(dict.fromkeys(o.casefold() for o in owners))
    return min(sum(owner_share(shares, o) for o in scope), 1.0)


def summarise_property(properties: List[Property], owners: List[str]) -> Dict[str, Any]:
    """Property value less mortgage balance, as the named ``owners`` hold it (#11788).

    Value is weighted by their share of ownership and each mortgage balance by
    their share of liability. Figures are as recorded (each with its own
    as-of date): nothing is revalued or projected. A mortgage larger than the
    value gives a negative net, which is reported as it is. Properties the
    owners hold no share of are left out.
    """
    lines: List[Dict[str, Any]] = []
    for prop in properties:
        own = _scope_share(prop.owners, owners)
        owed = [(m, _scope_share(m.liable, owners)) for m in prop.mortgages]
        owed = [(m, share) for m, share in owed if share > 0]
        if own <= 0 and not owed:
            continue
        value = round(prop.value_gbp * own, 2)
        mortgage = round(sum(m.balance_gbp * share for m, share in owed), 2)
        mortgage_date = min((m.balance_date for m, _ in owed), default=None)
        lines.append(
            {
                "id": prop.id,
                "name": prop.name,
                "ownership_pct": round(own * 100, 2),
                "value_gbp": value,
                "value_date": prop.value_date.isoformat(),
                "mortgage_gbp": mortgage,
                "mortgage_date": mortgage_date.isoformat() if mortgage_date else None,
                "net_gbp": round(value - mortgage, 2),
            }
        )
    value_total = round(sum(line["value_gbp"] for line in lines), 2)
    mortgage_total = round(sum(line["mortgage_gbp"] for line in lines), 2)
    return {
        "properties": lines,
        "value_gbp": value_total,
        "mortgage_gbp": mortgage_total,
        "net_gbp": round(value_total - mortgage_total, 2),
        "oldest_date": min(
            (d for line in lines for d in (line["value_date"], line["mortgage_date"]) if d), default=None
        ),
    }


def add_valuation(entry: Dict[str, Any], when: date, value_gbp: float) -> Dict[str, Any]:
    """``entry`` with a value recorded on ``when`` (replacing one for that date) (#11812)."""
    prop = Property.model_validate(entry)
    prop.valuations = _merged(prop.valuations, [ValuationPoint(date=when, value_gbp=value_gbp)])
    # Keep the current figure in step so a same-date replacement is not undone by it.
    prop.value_gbp, prop.value_date = prop.valuations[-1].value_gbp, prop.valuations[-1].date
    return with_ids(Property.model_validate(prop.model_dump(mode="json")), entry)


def add_balance(entry: Dict[str, Any], mortgage_id: str, when: date, balance_gbp: float) -> Dict[str, Any]:
    """``entry`` with a balance recorded for one mortgage on ``when``; ``KeyError`` if it has no such mortgage."""
    prop = Property.model_validate(entry)
    target = next((m for m in prop.mortgages if m.id == mortgage_id), None)
    if target is None:
        raise KeyError(mortgage_id)
    target.balances = _merged(target.balances, [BalancePoint(date=when, balance_gbp=balance_gbp)])
    target.balance_gbp, target.balance_date = target.balances[-1].balance_gbp, target.balances[-1].date
    return with_ids(Property.model_validate(prop.model_dump(mode="json")), entry)


def property_history(properties: List[Property], owners: List[str]) -> List[Dict[str, Any]]:
    """Worth over time for the named ``owners``: a step series, no interpolation (#11812).

    At each date any recorded value or balance changes, a property counts at
    its most recent value on or before that date (nothing before its first),
    weighted by the owners' share, less each mortgage's most recent balance on
    or before it, weighted by their liability share. Properties the owners hold
    no share of are left out.
    """
    relevant = []
    for prop in properties:
        own = _scope_share(prop.owners, owners)
        owed = [(m, _scope_share(m.liable, owners)) for m in prop.mortgages]
        owed = [(m, share) for m, share in owed if share > 0]
        if own > 0 or owed:
            relevant.append((prop, own, owed))
    dates = sorted(
        {p.date for prop, _, _ in relevant for p in prop.valuations}
        | {b.date for _, _, owed in relevant for m, _ in owed for b in m.balances}
    )
    series = []
    for when in dates:
        value = mortgage = 0.0
        for prop, own, owed in relevant:
            point = _latest_on_or_before(prop.valuations, when)
            if point is None:
                continue  # Not yet owned (or recorded): contributes nothing.
            value += point.value_gbp * own
            for m, share in owed:
                bal = _latest_on_or_before(m.balances, when)
                mortgage += (bal.balance_gbp if bal else 0.0) * share
        series.append(
            {
                "date": when.isoformat(),
                "value_gbp": round(value, 2),
                "mortgage_gbp": round(mortgage, 2),
                "net_gbp": round(value - mortgage, 2),
            }
        )
    return series
