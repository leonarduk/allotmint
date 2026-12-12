"""Identity, kind and display name for an owner's accounts (#11551).

An account's identity is its file stem: ``<owner>/<id>.json`` holds it,
``<id>_transactions.json`` is its ledger and ``<id>`` is the ``account`` of
``POST /transactions``. An owner's first ISA is ``isa``; further ones are
``isa-2``, ``isa-3``, ... The id keeps ``isa`` in it because the rules that
recognise an ISA go by name (:func:`backend.common.cash_kind.is_isa_account`,
which the shared annual allowance relies on, and allotmint-pro's copy of it).

``<id>.json`` may also carry ``isa_kind``, ``display_name``, ``provider_id``
(see :mod:`backend.common.account_providers`), ``interest_rate`` and
``interest_day``. All are optional: files written before they existed simply
have none, and the interest pair only drives generated interest
(:mod:`backend.interest.accrual`, #11617).

``closed_date`` (ISO date) marks a closed account (#12161). A closed account
keeps its file and ledger, so history still counts it; only listings hide it.
"""

from __future__ import annotations

import json
import logging
import math
import re
from pathlib import Path
from typing import Any, Collection, Dict, Iterable, Literal, Mapping, Optional

from backend.common.account_models import TRANSACTIONS_STEM_SUFFIX
from backend.common.cash_tickers import is_cash_ticker
from backend.common.instrument_classification import CASH, normalise_asset_class
from backend.common.sector_labels import is_cash_instrument
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

IsaKind = Literal["cash", "stocks_and_shares"]
ISA_KIND_NAMES: Dict[str, str] = {"cash": "Cash ISA", "stocks_and_shares": "Stocks & Shares ISA"}

# The only account type an owner may currently hold more than one of.
ISA_ACCOUNT_TYPE = "isa"

DISPLAY_NAME_MAX_LENGTH = 60

# Below half a penny (or unit) a leftover balance is rounding noise.
_EMPTY_UNITS = 0.005

# Account settings that are published as metadata rather than held in the ledger.
# ``interest_rate`` is an annual percentage and ``interest_day`` the day of the
# month interest is booked on, so generated interest can be reproduced (#11617).
INTEREST_RATE_FIELD = "interest_rate"
INTEREST_DAY_FIELD = "interest_day"
CLOSED_DATE_FIELD = "closed_date"
# The day the owner last confirmed the recorded balance against the provider (#12183).
BALANCE_CHECKED_FIELD = "balance_checked"
METADATA_FIELDS = (
    "display_name",
    "isa_kind",
    "provider_id",
    INTEREST_RATE_FIELD,
    INTEREST_DAY_FIELD,
    CLOSED_DATE_FIELD,
    BALANCE_CHECKED_FIELD,
)

# Published as text like the rest of the metadata, but stored or hand-written as
# either a number or a numeric string.
NUMERIC_METADATA_FIELDS = frozenset({INTEREST_RATE_FIELD, INTEREST_DAY_FIELD})
# A cash ISA may hold cash movements only (#11615). Unlike the other kinds it
# is a constraint on the ledger, not just a label, so the write routes check it.
CASH_ISA_KIND = "cash"
# A bank savings account has no field of its own: it is this ``account_type``,
# the "savings" choice when an account is added (#12010).
SAVINGS_ACCOUNT_TYPE = "savings"
# Row types that always concern an instrument, whatever other fields they carry.
_INSTRUMENT_ROW_TYPES = frozenset({"BUY", "PURCHASE", "SELL", "DIVIDEND"})

_NUMBERED_ISA_RE = re.compile(r"^isa-\d+$", re.IGNORECASE)


def account_metadata(document: Mapping[str, Any]) -> Dict[str, str]:
    """``document``'s published metadata fields, leaving out absent or blank ones.

    The numeric fields (``interest_rate``/``interest_day``) come out as text, so
    a hand-written ``4.25`` and a stored ``"4.25"`` read the same.
    """
    found: Dict[str, str] = {}
    for field in METADATA_FIELDS:
        value = document.get(field)
        text = _metadata_number(value) if field in NUMERIC_METADATA_FIELDS else _metadata_text(value)
        if text:
            found[field] = text
    return found


def _metadata_text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _metadata_number(value: Any) -> str:
    """``value`` as metadata text: ``4.25``/``"4.25"`` -> ``"4.25"``, junk -> ``""``."""
    if isinstance(value, bool):
        return ""
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            return ""
    else:
        return ""
    return f"{number:g}" if math.isfinite(number) else ""


def is_closed(account: Mapping[str, Any]) -> bool:
    """Whether ``account`` is closed; current listings leave it out, history keeps it (#12161)."""
    return CLOSED_DATE_FIELD in account_metadata(account)


def holds_anything(document: Mapping[str, Any]) -> bool:
    """Whether any holding still has units, so the account is not yet empty (#12161)."""
    for holding in document.get("holdings") or []:
        if not isinstance(holding, Mapping):
            continue
        units = holding.get("units", holding.get("quantity"))
        # Anything unreadable counts as held: closing must not hide money.
        if units is None or _metadata_number(units) == "" or abs(float(units)) >= _EMPTY_UNITS:
            return True
    return False


def is_cash_only_account(document: Mapping[str, Any]) -> bool:
    """Whether ``document`` is a cash ISA, which holds cash movements only (#11615)."""
    return account_metadata(document).get("isa_kind") == CASH_ISA_KIND


def holds_only_cash(account: Mapping[str, Any]) -> bool:
    """Whether investments cannot be bought in ``account``, so its cash stays cash (#12010).

    True for a cash ISA, and for a savings account whose holdings are all in the
    cash class (literal cash or, say, a money-market fund). A "savings" account
    holding anything else is evidently able to invest: treating it as cash-only
    would suggest selling there with nowhere for the proceeds to go.
    """
    if is_cash_only_account(account):
        return True
    if str(account.get("account_type") or "").strip().casefold() != SAVINGS_ACCOUNT_TYPE:
        return False
    return all(_is_cash_holding(h) for h in account.get("holdings") or [])


def _is_cash_holding(holding: Mapping[str, Any]) -> bool:
    ticker = str(holding.get("ticker") or "").strip().upper()
    if is_cash_instrument(ticker, holding.get("instrument_type")):
        return True
    return normalise_asset_class(holding.get("asset_class")) == CASH


def is_instrument_row(row: Mapping[str, Any]) -> bool:
    """Whether a ledger row is a trade, a dividend or a movement of non-cash units."""
    if str(row.get("type") or "").upper() in _INSTRUMENT_ROW_TYPES:
        return True
    return bool(row.get("units")) and not is_cash_ticker(str(row.get("ticker") or ""))


def account_type_group(account_type: str) -> str:
    """The type an account counts towards in by-type totals: ``ISA-2`` is an ``ISA``."""
    return "ISA" if _NUMBERED_ISA_RE.fullmatch(account_type) else account_type


def account_ids(filenames: Iterable[str]) -> set[str]:
    """Lower-case ids any of ``filenames`` belongs to, as an account file or a ledger."""
    ids = set()
    for name in filenames:
        stem = name.removesuffix(".json").casefold()
        ids.add(stem.removesuffix(TRANSACTIONS_STEM_SUFFIX))
    return ids


def next_account_id(base: str, taken: Collection[str]) -> str:
    """``base`` if free, else the first free ``base-2``, ``base-3``, ... (``taken`` is lower-case)."""
    candidate, number = base, 1
    while candidate in taken:
        number += 1
        candidate = f"{base}-{number}"
    return candidate


def default_display_name(isa_kind: str, used_names: Collection[str]) -> str:
    """``Cash ISA``, then ``Cash ISA 2``, ... skipping names in ``used_names`` (case-folded)."""
    base = ISA_KIND_NAMES[isa_kind]
    candidate, number = base, 1
    while candidate.casefold() in used_names:
        number += 1
        candidate = f"{base} {number}"
    return candidate


def read_account_field(owner_dir: Optional[Path], stems: Iterable[str], field: str) -> Dict[str, str]:
    """``{stem: value}`` of metadata ``field`` for the accounts in ``owner_dir`` that have it."""
    if owner_dir is None or not owner_dir.is_dir():
        return {}
    files = {path.stem.casefold(): path for path in owner_dir.glob("*.json")}
    values: Dict[str, str] = {}
    for stem in stems:
        path = files.get(stem.casefold())
        if path is None:
            continue
        try:
            document = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as exc:
            logger.warning(
                "No %s from %s: %s", sanitise_log_value(field), sanitise_log_value(path), sanitise_log_value(exc)
            )
            continue
        if isinstance(document, dict) and field in (found := account_metadata(document)):
            values[stem] = found[field]
    return values


def read_display_names(owner_dir: Optional[Path], stems: Iterable[str]) -> Dict[str, str]:
    """``{stem: display_name}`` for the accounts in ``owner_dir`` that have one."""
    return read_account_field(owner_dir, stems, "display_name")
