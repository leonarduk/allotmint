"""Sterling cash at the end of each day, from the account's own ledger (#11677).

A balance is only worked out when the ledger can account for it: it records
trade settlements in cash (or holds nothing but cash), every row that moves cash
has a date and an amount, and replaying it gives the balance the account holds
today. Anything else is unknown, with the reason; it is never read as zero.
"""

from __future__ import annotations

import json
import logging
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

from backend.common.cash_ledgers import is_cash_only_ledger
from backend.common.dividend_attribution import is_attribution_only
from backend.common.holdings_rebuild import TRADE_CASH_FLAG, drop_future_dated, replay_transactions
from backend.common.path_utils import safe_join
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

TRANSACTIONS_SUFFIX = "_transactions.json"
#: How far the replayed balance may differ from the account's own (pounds).
_MATCH_TOLERANCE_GBP = 0.01
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CASH_TYPES = frozenset({"DEPOSIT", "WITHDRAWAL", "DIVIDEND", "DIVIDENDS", "INTEREST"})
#: Rows that move cash only when the ledger records settlements in cash.
_SETTLEMENT_TYPES = frozenset({"BUY", "PURCHASE", "SELL", "FEES", "FEES_REFUND", "INTEREST_CHARGE"})


@dataclass(frozen=True)
class CashHistory:
    """The cash an account's ledger moved on each day, or why it cannot say."""

    #: Day -> change in pounds on that day.
    changes: Mapping[date, float] = field(default_factory=dict)
    reason: Optional[str] = None

    def balances(self, start: date, end: date) -> dict[date, Optional[float]]:
        """The balance at the end of each day from ``start`` to ``end``; ``None`` where unknown.

        Days before the first cash row are unknown, as is a day the ledger
        overdraws on, which means a row is missing or out of order.
        """
        days = [start + timedelta(days=n) for n in range((end - start).days + 1)]
        if self.reason is not None or not self.changes:
            return {day: None for day in days}
        first = min(self.changes)
        balance = sum(change for day, change in self.changes.items() if day < start)
        found: dict[date, Optional[float]] = {}
        for day in days:
            balance += self.changes.get(day, 0.0)
            known = day >= first and balance > -_MATCH_TOLERANCE_GBP
            found[day] = round(max(balance, 0.0), 2) if known else None
        return found


def _read_object(path: Path) -> Optional[dict[str, Any]]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("Cash history cannot read %s: %s", sanitise_log_value(path.name), sanitise_log_value(exc))
        return None
    return data if isinstance(data, dict) else None


def _row_day(tx: Mapping[str, Any]) -> Optional[date]:
    text = str(tx.get("date") or "")[:10]
    if not _ISO_DATE_RE.match(text):
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _daily_changes(rows: Sequence[Mapping[str, Any]], trade_cash: bool) -> CashHistory:
    """What each day's rows do to cash, by the same replay the holdings rebuild uses."""
    movers = _CASH_TYPES | (_SETTLEMENT_TYPES if trade_cash else frozenset())
    by_day: defaultdict[date, float] = defaultdict(float)
    for tx in rows:
        moved = replay_transactions([tx], trade_cash=trade_cash, warn=False)
        if not moved.cash_seen:
            if str(tx.get("type") or "").upper() in movers and not is_attribution_only(tx):
                return CashHistory(reason="row_without_amount")
            continue
        day = _row_day(tx)
        if day is None:
            return CashHistory(reason="undated_rows")
        by_day[day] += moved.cash
    return CashHistory(changes=dict(by_day)) if by_day else CashHistory(reason="no_cash_rows")


def load_cash_history(
    owner: str, account_id: str, accounts_root: Path, document: Mapping[str, Any], sterling_cash: float
) -> CashHistory:
    """The cash history of ``account_id``, whose holdings ``document`` shows ``sterling_cash`` pounds today."""
    owner_dir = safe_join(Path(accounts_root), owner)
    wanted = f"{account_id}{TRANSACTIONS_SUFFIX}".lower()
    path = next((p for p in sorted(owner_dir.glob("*.json")) if p.name.lower() == wanted), None)
    if path is None:
        return CashHistory(reason="no_ledger")
    ledger = _read_object(path)
    if ledger is None:
        return CashHistory(reason="ledger_unreadable")
    rows = drop_future_dated([tx for tx in ledger.get("transactions") or [] if isinstance(tx, dict)], warn=False)
    if TRADE_CASH_FLAG in ledger:
        trade_cash = tracked = ledger[TRADE_CASH_FLAG] is True
    else:
        trade_cash = tracked = is_cash_only_ledger(rows, document)
    if not tracked:
        return CashHistory(reason="cash_not_tracked")
    history = _daily_changes(rows, trade_cash)
    if history.reason is None and abs(sum(history.changes.values()) - sterling_cash) > _MATCH_TOLERANCE_GBP:
        return CashHistory(reason="does_not_match_balance")
    return history
