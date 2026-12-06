"""CSV form of one account's transaction ledger: write it, read it back, plan an import (#11641).

One column per common ledger field; ``extra`` holds, as JSON, every other
stored field (and any value that does not fit its column's type), so a file
written by :func:`export_csv` reads back as the same rows.

Every money column is in pounds, as the app shows it. The ledger stores cash
movements in pence (``amount_minor``); the file's ``amount_gbp`` column is that
value in pounds, converted exactly with :class:`~decimal.Decimal` on the way out
and back in. ``fees`` is the total charge and ``stamp_duty``/``fx_charge`` are
parts of it (:mod:`backend.common.trade_fees`). A file with the old
``amount_minor`` (pence) column is rejected rather than guessed at (#11776).
"""

from __future__ import annotations

import csv
import io
import json
import math
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from backend.common.account_identity import is_instrument_row
from backend.common.cash_tickers import is_cash_ticker
from backend.common.csv_safety import escape_cell, unescape_cell
from backend.common.holdings_rebuild import COST_ESTIMATE_FLAG, transaction_quantity
from backend.common.ticker_utils import canonical_ticker
from backend.common.trade_fees import breakdown_error

COLUMNS = (
    "date",
    "type",
    "ticker",
    "units",
    "price_gbp",
    "amount_gbp",
    "fees",
    "stamp_duty",
    "fx_charge",
    "reason",
    "comments",
    "external_id",
    "kind",
    "currency",
    "price",
    "shares",
    "security_ref",
)
EXTRA_COLUMN = "extra"
# The stored (pence) field behind the file's ``amount_gbp`` column.
_AMOUNT_FIELD = "amount_minor"
_AMOUNT_COLUMN = "amount_gbp"
_LEGACY_AMOUNT_COLUMN = "amount_minor"
# Ledger fields that must be numbers, whichever column carries them.
_NUMBER_COLUMNS = frozenset({"units", "price_gbp", _AMOUNT_FIELD, "fees", "stamp_duty", "fx_charge", "price", "shares"})
# Columns whose cell is a number as written (``amount_gbp`` is converted).
_PLAIN_NUMBER_COLUMNS = _NUMBER_COLUMNS - {_AMOUNT_FIELD}
_MAX_PENCE_DIGITS = 16
# Free text is kept exactly; other text cells are trimmed.
_VERBATIM_COLUMNS = frozenset({"reason", "comments"})
# Set by the file's location, or derived on read; never part of a stored row.
_RESERVED = frozenset(
    {"owner", "account", "id", "realised_gain_gbp", "cost_basis_gbp", "proceeds_gbp", "unmatched_units"}
)
# Written only by AllotMint itself, so never accepted from an uploaded file.
BOT_FLAGS = ("estimated", "attribution_only", "attributed_sweep", COST_ESTIMATE_FLAG)

_TRADE_TYPES = frozenset({"BUY", "SELL", "PURCHASE"})
_MOVEMENT_TYPES = frozenset({"TRANSFER_IN", "TRANSFER_OUT", "REMOVAL"})
_CASH_TYPES = frozenset(
    {"DEPOSIT", "WITHDRAWAL", "DIVIDEND", "DIVIDENDS", "INTEREST", "FEES", "FEE", "FEES_REFUND", "INTEREST_CHARGE"}
)
_KNOWN_TYPES = _TRADE_TYPES | _MOVEMENT_TYPES | _CASH_TYPES
# Everything :mod:`backend.common.transaction_reconciliation` puts on a balancing row.
_BALANCING_FIELDS = frozenset({"date", "type", "ticker", "units", "synthetic"})
_NON_NEGATIVE = ("units", "price_gbp", "price", "fees", "stamp_duty", "fx_charge")

CASH_ISA_REASON = "A cash ISA accepts only cash transactions"
MAX_ROWS = 20_000

_INTEGER_RE = re.compile(r"[+-]?\d+")
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")

NEW = "new"
DUPLICATE = "duplicate"
ERROR = "error"


class LedgerCsvError(ValueError):
    """The file as a whole cannot be read."""


@dataclass
class ImportRow:
    """One CSV record: the ledger row it describes, and what an import would do with it."""

    line: int
    row: Dict[str, Any]
    status: str = NEW
    message: Optional[str] = None
    warning: Optional[str] = None


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _cell_for(column: str, value: Any) -> Optional[str]:
    """``value`` as ``column``'s cell, or ``None`` when only ``extra`` can hold it unchanged."""
    if column in _PLAIN_NUMBER_COLUMNS:
        return repr(value) if _is_finite_number(value) else None
    if not isinstance(value, str) or value == "":
        return None
    if column not in _VERBATIM_COLUMNS and value != value.strip():
        return None
    return escape_cell(value)


def _pounds_cell(pence: Any) -> Optional[str]:
    """``pence`` as pounds: two decimals, no separators, exact; ``None`` for a fraction of a penny."""
    if not _is_finite_number(pence):
        return None
    try:
        exact = Decimal(repr(pence))
        if exact != exact.to_integral_value():
            return None  # Part of a penny: only ``extra`` can hold it unchanged.
        return format(exact.scaleb(-2).quantize(Decimal("0.01")), "f")
    except InvalidOperation:
        return None


def _pence_of(text: str) -> Any:
    """The whole pence in a pounds ``text``, an int as the UI's own write is; a part of a penny is refused."""
    try:
        pounds = Decimal(text)
    except InvalidOperation:
        raise ValueError(f"{_AMOUNT_COLUMN} is not a number: {text!r}") from None
    if not pounds.is_finite():
        raise ValueError(f"{_AMOUNT_COLUMN} is not a finite number")
    pence = pounds.scaleb(2)
    if pence.adjusted() >= _MAX_PENCE_DIGITS:
        raise ValueError(f"{_AMOUNT_COLUMN} is too large")
    if pence != pence.to_integral_value():
        raise ValueError(f"{_AMOUNT_COLUMN} has more than 2 decimal places: {text!r}")
    return int(pence)


def _export_record(row: Mapping[str, Any]) -> List[str]:
    cells: Dict[str, str] = {}
    extra: Dict[str, Any] = {}
    for key, value in row.items():
        if key in _RESERVED or value is None:
            continue
        if key == _AMOUNT_FIELD:
            cell = _pounds_cell(value)
            if cell is None:
                extra[key] = value
            else:
                cells[_AMOUNT_COLUMN] = cell
            continue
        cell = _cell_for(key, value) if key in COLUMNS else None
        if cell is None:
            extra[key] = value
        else:
            cells[key] = cell
    encoded = json.dumps(extra, ensure_ascii=False) if extra else ""
    return [cells.get(column, "") for column in COLUMNS] + [encoded]


def export_csv(rows: Sequence[Mapping[str, Any]]) -> str:
    """``rows`` (stored ledger entries) as CSV text, in ledger order."""
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow([*COLUMNS, EXTRA_COLUMN])
    for row in rows:
        writer.writerow(_export_record(row))
    return buffer.getvalue()


def _read_header(cells: Sequence[str]) -> List[str]:
    header = [cell.strip().lower() for cell in cells]
    if _LEGACY_AMOUNT_COLUMN in header:
        raise LedgerCsvError(
            f"This file has an {_LEGACY_AMOUNT_COLUMN} column, which was in pence. Amounts are now in pounds: "
            f"export the transactions again, or rename the column to {_AMOUNT_COLUMN} and divide its values by 100."
        )
    unknown = [name for name in header if name not in COLUMNS and name != EXTRA_COLUMN]
    if unknown:
        raise LedgerCsvError(f"Unknown column: {', '.join(name or '(blank)' for name in unknown)}")
    if len(set(header)) != len(header):
        raise LedgerCsvError("A column appears more than once")
    missing = [name for name in ("date", "type") if name not in header]
    if missing:
        raise LedgerCsvError(f"Missing column: {', '.join(missing)}")
    return header


def _parse_number(column: str, text: str) -> Any:
    try:
        value = int(text) if _INTEGER_RE.fullmatch(text) else float(text)
    except ValueError:
        raise ValueError(f"{column} is not a number: {text!r}") from None
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError(f"{column} is not a finite number")
    return value


def _overflows(value: Any) -> bool:
    """Whether ``value`` is an integer too large for the float arithmetic done on it."""
    try:
        float(value)
    except OverflowError:
        return True
    except (TypeError, ValueError):
        return False
    return False


def _parse_extra(text: str) -> Dict[str, Any]:
    try:
        extra = json.loads(text)
    except (json.JSONDecodeError, RecursionError):
        raise ValueError("extra is not valid JSON") from None
    if not isinstance(extra, dict):
        raise ValueError("extra must be a JSON object")
    reserved = sorted(_RESERVED & extra.keys())
    if reserved:
        raise ValueError(f"extra may not set {', '.join(reserved)}")
    return extra


def _parse_record(header: Sequence[str], cells: Sequence[str]) -> Dict[str, Any]:
    """The ledger row one record describes; blank cells are absent fields."""
    if any(cell.strip() for cell in cells[len(header) :]):
        raise ValueError("more values than there are columns")
    row: Dict[str, Any] = {}
    extra_text = ""
    for column, cell in zip(header, cells):
        if column == EXTRA_COLUMN:
            extra_text = cell.strip()
        elif column == _AMOUNT_COLUMN:
            if cell.strip():
                row[_AMOUNT_FIELD] = _pence_of(cell.strip())
        elif column in _PLAIN_NUMBER_COLUMNS:
            if cell.strip():
                row[column] = _parse_number(column, cell.strip())
        else:
            text = unescape_cell(cell)
            text = text if column in _VERBATIM_COLUMNS else text.strip()
            if text:
                row[column] = text
    if extra_text:
        extra = _parse_extra(extra_text)
        clash = sorted(row.keys() & extra.keys())
        if clash:
            clash = [_AMOUNT_COLUMN if name == _AMOUNT_FIELD else name for name in clash]
            raise ValueError(f"extra repeats the column {', '.join(clash)}")
        row.update(extra)
    for column in sorted(_NUMBER_COLUMNS | {"quantity"}):
        if _overflows(row.get(column)):
            raise ValueError(f"{_AMOUNT_COLUMN if column == _AMOUNT_FIELD else column} is too large")
    tx_type = row.get("type")
    if isinstance(tx_type, str) and tx_type.upper() in _KNOWN_TYPES:
        row["type"] = tx_type.upper()
    return row


def _records(text: str) -> List[Tuple[int, List[str]]]:
    """``(first line number, cells)`` for each record that is not blank."""
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    found: List[Tuple[int, List[str]]] = []
    start = 1
    try:
        for cells in reader:
            if any(cell.strip() for cell in cells):
                found.append((start, cells))
                if len(found) > MAX_ROWS + 1:
                    raise LedgerCsvError(f"At most {MAX_ROWS} rows can be imported at once")
            start = reader.line_num + 1
    except csv.Error as exc:
        raise LedgerCsvError(f"Not a readable CSV file (line {start}): {exc}") from None
    return found


def parse_csv(data: bytes) -> List[ImportRow]:
    """Every record of ``data``; one that cannot be read comes back already rejected."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise LedgerCsvError("The file is not UTF-8 text; save it as CSV UTF-8") from None
    records = _records(text)
    if not records:
        raise LedgerCsvError("The file is empty")
    header = _read_header(records[0][1])
    parsed: List[ImportRow] = []
    for line, cells in records[1:]:
        try:
            parsed.append(ImportRow(line, _parse_record(header, cells)))
        except ValueError as exc:
            parsed.append(ImportRow(line, {}, ERROR, str(exc)))
    return parsed


def _date_error(value: Any, latest: date) -> Optional[str]:
    if not value:
        return "date is required"
    text = str(value)
    try:
        if not _DATE_RE.match(text):
            raise ValueError(text)
        day = datetime.fromisoformat(text).date()
    except ValueError:
        return f"date must be YYYY-MM-DD, not {text!r}"
    return "date cannot be in the future" if day > latest else None


def _number_error(row: Mapping[str, Any]) -> Optional[str]:
    for column in sorted(_NUMBER_COLUMNS):
        value = row.get(column)
        if value is None:
            continue
        try:
            number = float(value)
        except (TypeError, ValueError):
            return f"{column} is not a number"
        if not math.isfinite(number):
            return f"{column} is not a finite number"
        if column in _NON_NEGATIVE and number < 0:
            return f"{column} cannot be negative"
    return breakdown_error(row.get("fees"), row.get("stamp_duty"), row.get("fx_charge"))


def _synthetic_error(tx_type: str, row: Mapping[str, Any]) -> Optional[str]:
    """``synthetic`` marks the app's own balancing rows, so a file may only carry
    it on a row of exactly that shape: a bare unit adjustment."""
    if not row.get("synthetic"):
        return None
    fields = {key for key, value in row.items() if value is not None}
    if row["synthetic"] is True and tx_type in ("BUY", "SELL") and fields <= _BALANCING_FIELDS:
        return None
    return "synthetic marks AllotMint's own balancing rows: only date, type BUY or SELL, ticker and units"


def _needs_value(tx_type: str, row: Mapping[str, Any]) -> bool:
    """Whether a row must say what it was worth. A balancing row the app wrote
    itself (``synthetic``) and a movement of cash units never do."""
    return tx_type in _TRADE_TYPES and not row.get("synthetic") and not is_cash_ticker(str(row.get("ticker") or ""))


def _shape_error(tx_type: str, row: Mapping[str, Any]) -> Optional[str]:
    """The fields a row of ``tx_type`` cannot do without."""
    if tx_type in _CASH_TYPES:
        return None if row.get("amount_minor") is not None else f"{tx_type} needs amount_gbp"
    if tx_type not in _TRADE_TYPES | _MOVEMENT_TYPES:
        return None
    quantity = transaction_quantity(row)
    if tx_type in _MOVEMENT_TYPES and quantity is None and row.get("amount_minor") is not None:
        return None
    if not any(row.get(key) for key in ("ticker", "security_ref", "instrument_name", "name")):
        return f"{tx_type} needs a ticker"
    if not quantity:
        return f"{tx_type} needs units"
    if _needs_value(tx_type, row) and row.get("price_gbp") is None and row.get("amount_minor") is None:
        return f"{tx_type} needs price_gbp or amount_gbp"
    return None


def row_error(row: Mapping[str, Any], latest: date, *, cash_only: bool) -> Optional[str]:
    """Why ``row`` cannot be written to the ledger, or ``None``."""
    flagged = [flag for flag in BOT_FLAGS if row.get(flag)]
    if flagged:
        return f"Rows marked {', '.join(flagged)} are written by AllotMint itself and cannot be imported"
    tx_type = str(row.get("type") or "").strip().upper()
    error = _date_error(row.get("date"), latest) or (None if tx_type else "type is required")
    error = error or _synthetic_error(tx_type, row) or _number_error(row) or _shape_error(tx_type, row)
    if error is None and cash_only and is_instrument_row(row):
        return CASH_ISA_REASON
    return error


def _comparable(row: Mapping[str, Any]) -> Dict[str, Any]:
    """``row`` without what an import would not store, for an exact comparison."""
    return {
        key: value
        for key, value in row.items()
        if key not in _RESERVED and value is not None and not (key in BOT_FLAGS and not value)
    }


def _rounded(value: Any, places: int) -> Optional[float]:
    try:
        return round(float(value), places)
    except (TypeError, ValueError):
        return None


def _economic_key(row: Mapping[str, Any]) -> Tuple[Any, ...]:
    """What a row did: two rows differing only in their notes share this."""
    quantity = transaction_quantity(row)
    ticker = canonical_ticker(str(row.get("ticker") or "")) or str(row.get("security_ref") or "")
    return (
        str(row.get("date") or "")[:10],
        str(row.get("type") or "").upper(),
        ticker,
        None if quantity is None else round(abs(quantity), 8),
        _rounded(row.get("price_gbp"), 6),
        _rounded(row.get("amount_minor"), 2),
        _rounded(row.get("fees"), 2),
    )


class _Ledger:
    """The account's existing rows, each able to account for one row of the file."""

    def __init__(self, rows: Sequence[Mapping[str, Any]]) -> None:
        self.rows = [_comparable(row) for row in rows]
        self.unused = set(range(len(self.rows)))
        self.by_economics: Dict[Tuple[Any, ...], List[int]] = defaultdict(list)
        self.by_external_id: Dict[str, List[int]] = defaultdict(list)
        for index, row in enumerate(self.rows):
            self.by_economics[_economic_key(row)].append(index)
            if row.get("external_id"):
                self.by_external_id[str(row["external_id"])].append(index)

    def claim(self, candidates: Sequence[int], accepts) -> Optional[Mapping[str, Any]]:
        """The first unclaimed candidate ``accepts`` takes, now used up."""
        for index in candidates:
            if index in self.unused and accepts(self.rows[index]):
                self.unused.discard(index)
                return self.rows[index]
        return None

    def claim_exact(self, row: Mapping[str, Any]) -> bool:
        wanted = _comparable(row)
        return self.claim(self.by_economics.get(_economic_key(row), []), lambda held: held == wanted) is not None

    def claim_similar(self, row: Mapping[str, Any]) -> Optional[Mapping[str, Any]]:
        """The same movement, unless both rows carry external ids that differ.

        An id on one side only is not a difference: a statement with ids must
        still match rows typed in by hand, and a hand-made file rows imported
        with ids.
        """
        own = row.get("external_id")
        return self.claim(
            self.by_economics.get(_economic_key(row), []),
            lambda held: not (own and held.get("external_id") and held["external_id"] != own),
        )


def _similar_message(row: Mapping[str, Any], held: Mapping[str, Any]) -> str:
    message = "Matches a transaction already on this account"
    if row.get("external_id") or not held.get("external_id"):
        return message
    return f"{message} (external id {held['external_id']}); if this is another one, give it its own external_id"


def _mark_duplicates(rows: Sequence[ImportRow], ledger: _Ledger, elsewhere: Mapping[str, str]) -> None:
    pending = [item for item in rows if item.status == NEW]
    # Exact matches first, so a near match cannot take a row another one matches exactly.
    for item in pending:
        if ledger.claim_exact(item.row):
            item.status, item.message = DUPLICATE, "Already on this account"
    seen: set[str] = set()
    for item in pending:
        external_id = str(item.row.get("external_id") or "")
        if item.status == NEW:
            if external_id in ledger.by_external_id:
                ledger.claim(ledger.by_external_id[external_id], lambda _held: True)
                item.status, item.message = DUPLICATE, "This external id is already on this account"
            elif external_id in elsewhere:
                item.status, item.message = DUPLICATE, f"This external id is already on {elsewhere[external_id]}"
            elif external_id and external_id in seen:
                item.status, item.message = DUPLICATE, "This external id appears earlier in the file"
            elif (held := ledger.claim_similar(item.row)) is not None:
                item.status, item.message = DUPLICATE, _similar_message(item.row, held)
        if external_id:
            seen.add(external_id)


def plan_import(
    rows: List[ImportRow],
    existing: Sequence[Mapping[str, Any]],
    *,
    elsewhere: Mapping[str, str],
    latest: date,
    cash_only: bool,
) -> List[ImportRow]:
    """Set each readable row's status against the ledger and the account's rules.

    ``existing`` is the target account's ledger and ``elsewhere`` maps an
    ``external_id`` on the owner's other accounts to that account. A row the
    account already holds is a duplicate even if it would no longer validate.
    """
    _mark_duplicates(rows, _Ledger(existing), elsewhere)
    for item in rows:
        if item.status != NEW:
            continue
        error = row_error(item.row, latest, cash_only=cash_only)
        if error:
            item.status, item.message = ERROR, error
        elif str(item.row.get("type")).upper() not in _KNOWN_TYPES:
            item.warning = f"Type {item.row.get('type')} does not change holdings or cash"
    return rows
