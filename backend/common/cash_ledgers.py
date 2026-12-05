"""Recognise a cash-only ledger, whose cash balance can always be reproduced (#11663).

The ``trade_cash_effects`` flag says an account's ledger records trade
settlements in cash. Ledgers the app creates never set it, and without it the
performance rebuild leaves the account's cash out of its value. An account
that only ever holds cash has no settlements to miss, so its ledger is
cash-tracked whether or not it says so.

The test is deliberately narrow. Anything it cannot vouch for stays as the
flag says.
"""

from __future__ import annotations

import json
import logging
from collections import defaultdict
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

from backend.common.holdings_rebuild import CASH_TICKER, _instrument_key
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

#: The only rows a cash-only ledger may hold, and how each moves the balance.
_CASH_ONLY_SIGNS = {"DEPOSIT": 1, "WITHDRAWAL": -1, "INTEREST": 1}
_HALF_PENNY_MINOR = 0.5
#: Holding tickers that are sterling cash. Ledger rows replay as pounds, so a
#: foreign (or pence) cash balance is not one they can reproduce.
_STERLING_CASH_TICKERS = frozenset({"CASH", "CASH.GBP", "GBP.CASH"})


def read_account_document(owner_dir: Path, account: str) -> Optional[Mapping[str, Any]]:
    """``account``'s holdings document in ``owner_dir``, matched ignoring case.

    ``None`` when there is no such file or it cannot be read.
    """
    path = next((p for p in sorted(owner_dir.glob("*.json")) if p.stem.lower() == account.lower()), None)
    if path is None:
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("Skipping unreadable account %s: %s", sanitise_log_value(path), sanitise_log_value(exc))
        return None
    return data if isinstance(data, dict) else None


def is_cash_only_ledger(transactions: Sequence[Mapping[str, Any]], document: Optional[Mapping[str, Any]]) -> bool:
    """Whether a ledger and its account hold nothing but sterling cash.

    Requires a GBP account whose holdings are all cash; rows that are only
    deposits, withdrawals and interest naming no instrument; and a balance
    that opens with a deposit and never goes negative. A ledger that starts
    with interest, or overdraws, is missing the money behind it.
    """
    if document is None or str(document.get("currency") or "GBP").strip().upper() != "GBP":
        return False
    holdings = document.get("holdings") or []
    if not all(isinstance(h, Mapping) and _is_sterling_cash(h.get("ticker")) for h in holdings):
        return False
    return _is_complete_cash_history(transactions)


def _is_sterling_cash(ticker: object) -> bool:
    return str(ticker or "").strip().upper() in _STERLING_CASH_TICKERS


def _is_complete_cash_history(transactions: Sequence[Mapping[str, Any]]) -> bool:
    """Whether the rows are cash movements that account for their own balance."""
    daily: defaultdict[str, float] = defaultdict(float)
    deposit_days: set[str] = set()
    for tx in transactions:
        tx_type = str(tx.get("type") or "").upper()
        sign = _CASH_ONLY_SIGNS.get(tx_type)
        if sign is None or _instrument_key(tx, {}) not in (None, CASH_TICKER):
            return False
        try:
            amount = abs(float(tx.get("amount_minor")))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return False
        day = str(tx.get("date") or "")[:10]
        if not day:
            return False
        daily[day] += sign * amount
        if tx_type == "DEPOSIT":
            deposit_days.add(day)
    if not daily or min(daily) not in deposit_days:
        return False
    balance = 0.0
    for day in sorted(daily):
        balance += daily[day]
        if balance < -_HALF_PENNY_MINOR:
            return False
    return True
