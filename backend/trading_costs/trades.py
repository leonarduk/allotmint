"""Ledger rows as trades, with the facts a tariff needs. Pure; read-only.

A fact the ledger or the instrument record does not give is ``None`` (unknown)
and stays unknown all the way to the report.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date
from typing import Any, Callable, Iterable, List, Mapping, NamedTuple, Optional, Tuple

from backend.common.account_identity import account_type_group
from backend.common.holdings_rebuild import transaction_quantity
from backend.common.instrument_classification import explicit_instrument_type
from backend.common.sector_labels import is_cash_ticker
from backend.common.trade_fees import FeeSplit, split_fees
from backend.trading_costs.tariffs import EXCHANGE_TRADED, FUND

TRADE_TYPES = frozenset({"BUY", "PURCHASE", "SELL"})

_ACCOUNT_TYPE_ALIASES = {"ISA": "ISA", "SIPP": "SIPP", "GIA": "GIA", "BROKERAGE": "GIA", "DEALING": "GIA"}
_FUND_TYPES = frozenset({"Fund", "OEIC", "Unit Trust"})
_EXCHANGE_TRADED_TYPES = frozenset({"Equity", "ETF", "ETC", "ETP", "Investment Trust", "Bond", "Gilt"})
_UK_EXCHANGES = frozenset({"L", "LSE"})
_US_EXCHANGES = frozenset({"N", "O", "US", "NYSE", "NASDAQ"})
_OTHER_EXCHANGES = frozenset(
    {"AS", "AX", "BR", "CO", "DE", "F", "HE", "HK", "LS", "MC", "MI", "OL", "PA", "ST", "SW", "T", "TO", "V", "VI"}
)
_STERLING = frozenset({"GBP", "GBX"})


class Instrument(NamedTuple):
    """``instrument_class`` is fund / exchange_traded; ``market`` uk / us / other."""

    instrument_class: Optional[str]
    market: Optional[str]
    fx_applies: Optional[bool]


UNKNOWN_INSTRUMENT = Instrument(None, None, None)

# ``ticker -> (resolved ticker, metadata record)``
MetaLookup = Callable[[str], Tuple[str, Mapping[str, Any]]]


@dataclass(frozen=True)
class Account:
    key: str
    account_type: Optional[str]
    currency: str
    label: str
    provider_name: Optional[str] = None


@dataclass(frozen=True)
class Trade:
    account: Account
    day: Optional[date]
    type: str
    ticker: Optional[str]
    name: Optional[str]
    units: Optional[float]
    consideration_gbp: Optional[float]
    instrument: Instrument
    split: Optional[FeeSplit]
    stamp_recorded: Optional[float]
    fx_recorded: Optional[float]

    @property
    def fees_gbp(self) -> Optional[float]:
        return None if self.split is None else self.split.dealing + self.split.stamp_duty + self.split.fx_charge

    @property
    def has_breakdown(self) -> bool:
        return self.stamp_recorded is not None or self.fx_recorded is not None

    @property
    def comparable_recorded_gbp(self) -> Optional[float]:
        """Recorded dealing plus FX: ``fees`` less stamp duty, when that is knowable.

        A purchase that may have borne stamp duty but has none broken out is
        not comparable: its ``fees`` could include the tax.
        """
        if self.split is None or not self.split.fits:
            return None
        no_stamp_expected = self.type == "SELL" or self.instrument.instrument_class == FUND
        if self.stamp_recorded is None and not (no_stamp_expected or self.instrument.market == "us"):
            return None
        return self.split.dealing + self.split.fx_charge


def number(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def supported_account_type(raw: Optional[str]) -> Optional[str]:
    """ISA / SIPP / GIA, or ``None`` for an account type no tariff entry can describe."""
    return _ACCOUNT_TYPE_ALIASES.get(account_type_group(str(raw or "").strip()).upper())


def _exchange_market(ticker: str) -> Optional[str]:
    suffix = ticker.upper().rpartition(".")[2] if "." in ticker else ""
    if suffix in _UK_EXCHANGES:
        return "uk"
    if suffix in _US_EXCHANGES:
        return "us"
    return "other" if suffix in _OTHER_EXCHANGES else None


def describe_instrument(ticker: Optional[str], lookup: MetaLookup) -> Instrument:
    """Class and market from the instrument record; an asset class alone does not give a wrapper."""
    if not ticker:
        return UNKNOWN_INSTRUMENT
    resolved, meta = lookup(ticker)
    kind = explicit_instrument_type(meta)
    market = _exchange_market(resolved)
    if kind in _FUND_TYPES:
        currency = str(meta.get("currency") or "").strip().upper()
        fx_applies = currency not in _STERLING if currency else (False if market == "uk" else None)
        return Instrument(FUND, market, fx_applies)
    if kind in _EXCHANGE_TRADED_TYPES:
        return Instrument(EXCHANGE_TRADED, market, None if market is None else market != "uk")
    return Instrument(None, market, None)


def _consideration(row: Mapping[str, Any], units: Optional[float], split: Optional[FeeSplit]) -> Optional[float]:
    """The value of the investments traded, before charges."""
    price = number(row.get("price_gbp"))
    if price is not None and price > 0 and units:
        return price * units
    settled = number(row.get("amount_minor"))
    if not settled or split is None:
        return None
    charges = split.dealing + split.stamp_duty + split.fx_charge
    value = abs(settled) / 100.0 + (charges if str(row.get("type")).upper() == "SELL" else -charges)
    return value if value > 0 else None


def _day(raw: Any) -> Optional[date]:
    try:
        return date.fromisoformat(str(raw)[:10])
    except ValueError:
        return None


def build_trade(row: Mapping[str, Any], account: Account, lookup: MetaLookup) -> Trade:
    split = split_fees(row)
    quantity = transaction_quantity(row)
    units = None if quantity is None else abs(quantity)
    ticker = str(row.get("ticker") or "").strip().upper() or None
    stamp, fx = number(row.get("stamp_duty")), number(row.get("fx_charge"))
    fits = split is not None and split.fits
    return Trade(
        account=account,
        day=_day(row.get("date")),
        type=str(row.get("type")).upper(),
        ticker=ticker,
        name=row.get("instrument_name") or row.get("security_ref"),
        units=units,
        consideration_gbp=_consideration(row, units, split),
        instrument=describe_instrument(ticker, lookup),
        split=split,
        stamp_recorded=abs(stamp) if fits and stamp is not None else None,
        fx_recorded=abs(fx) if fits and fx is not None else None,
    )


def is_trade_row(row: Mapping[str, Any]) -> bool:
    return str(row.get("type") or "").upper() in TRADE_TYPES and not is_cash_ticker(str(row.get("ticker") or ""))


def is_bookkeeping_row(row: Mapping[str, Any]) -> bool:
    """A balancing or estimated row the app wrote itself: no deal was placed."""
    return bool(row.get("synthetic") or row.get("cost_estimate"))


def collect_trades(
    rows: Iterable[Mapping[str, Any]], accounts: Mapping[str, Account], lookup: MetaLookup
) -> Tuple[List[Trade], int]:
    """GBP-account trades oldest first, and how many bookkeeping rows were left out."""
    trades: List[Trade] = []
    skipped = 0
    for row in rows:
        if not is_trade_row(row):
            continue
        key = str(row.get("account") or "").lower()
        account = accounts.get(key) or Account(key, supported_account_type(key), "GBP", key)
        if account.currency != "GBP":
            continue
        if is_bookkeeping_row(row):
            skipped += 1
            continue
        trades.append(build_trade(row, account, lookup))
    trades.sort(key=lambda t: (t.day or date.min, t.account.key))
    return trades, skipped
