"""The currency an account is held in, and what a non-sterling one may do (#11662).

``<account>.json`` carries ``currency``; a file without one is sterling.

The ledger is still pounds-only: ``amount_minor``, ``price_gbp`` and ``fees``
are summed as GBP everywhere, and the holdings rebuild writes ledger cash to
``CASH.GBP``. So until the ledger records native amounts, a USD or EUR account
holds a cash *balance* set on the account itself (a ``CASH.<ccy>`` holding,
which valuation converts to GBP), and every path that would add pounds to it
refuses. That is what keeps a non-sterling amount from being counted as pounds.
"""

from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional

from backend.common.cash_kind import is_isa_account
from backend.common.cash_tickers import CASH_SYMBOL

DEFAULT_ACCOUNT_CURRENCY = "GBP"
# What an account may be set to. Files written before this list may hold others;
# they are treated as non-sterling, the safe reading.
ACCOUNT_CURRENCIES = ("GBP", "USD", "EUR")
# Currencies whose ledger amounts are pounds already (GBX is a pence account).
_STERLING = frozenset({"GBP", "GBX"})

NON_STERLING_LEDGER_DETAIL = (
    "This account is not held in GBP. Transactions are recorded in pounds, so they cannot be added to it yet; "
    "set its cash balance on the account instead."
)
# ISA Regulations 1998 (SI 1998/1870) reg. 6(4): ISA cash is held only in sterling.
ISA_STERLING_DETAIL = "An ISA must be held in GBP: UK ISA rules require its cash to be in sterling"


class UnsupportedCurrencyError(ValueError):
    """A currency an account cannot be set to."""


def account_currency(document: Optional[Mapping[str, Any]]) -> str:
    """``document``'s currency code, ``GBP`` when it names none."""
    raw = (document or {}).get("currency")
    return str(raw or "").strip().upper() or DEFAULT_ACCOUNT_CURRENCY


def is_sterling_account(document: Optional[Mapping[str, Any]]) -> bool:
    """Whether the pounds-only ledger paths may write to this account."""
    return account_currency(document) in _STERLING


def requested_currency(value: Optional[str], account: str) -> str:
    """The currency ``account`` may be set to for ``value``; blank means GBP.

    Raises :class:`UnsupportedCurrencyError` for a currency not offered, and for
    a non-sterling ISA.
    """
    code = (value or "").strip().upper() or DEFAULT_ACCOUNT_CURRENCY
    if code not in ACCOUNT_CURRENCIES:
        raise UnsupportedCurrencyError(f"currency must be one of {', '.join(ACCOUNT_CURRENCIES)}")
    if code != DEFAULT_ACCOUNT_CURRENCY and is_isa_account(account):
        raise UnsupportedCurrencyError(ISA_STERLING_DETAIL)
    return code


def with_cash_balance(holdings: List[Any], currency: str, balance: float) -> List[Any]:
    """``holdings`` with the ``CASH.<currency>`` balance set to ``balance``; zero removes it."""
    ticker = f"{CASH_SYMBOL}.{currency}"
    kept = [h for h in holdings if not (isinstance(h, Mapping) and str(h.get("ticker") or "").upper() == ticker)]
    if balance:
        row: Dict[str, Any] = {"ticker": ticker, "units": round(balance, 2)}
        kept.append(row)
    return kept
