"""All-in annual cost in GBP: fund ongoing charges plus costs actually paid (#10482).

Two parts, per account and in total:

* **Fund charges** -- each priced, non-cash holding's ``ongoing_charge_pct``
  (see :mod:`backend.common.fund_charges`) applied to its current value. A
  holding with no usable charge is *unknown*: its value is reported in
  ``unknown_value_gbp`` and it adds nothing to the cost, so a missing figure is
  never counted as GBP 0.
* **Transaction costs** over the last 12 months -- the ``fees`` recorded on
  trades plus account charges (``FEES`` rows, less ``FEES_REFUND`` rows). A
  trade's ``fees`` is its total charge; its optional ``stamp_duty`` and
  ``fx_charge`` say how much of that total was tax or FX (#10493, see
  :mod:`backend.common.trade_fees`), and the rest is reported as dealing. So
  ``dealing_fees_gbp + stamp_duty_gbp + fx_charges_gbp`` is the trades' fees,
  counted once. A trade with no ``fees`` value is counted in
  ``trades_without_fee_data``: its cost is unknown, not 0.

``FEES``/``FEES_REFUND`` rows carry ``amount_minor`` (pence); trade ``fees``
are GBP, as :mod:`backend.common.holdings_rebuild` reads them. The row *type*
sets the direction and the magnitude is used, as ``holdings_rebuild`` does
with its ``_CHARGES`` signs, so imports that store a fee as negative and ones
that store it as positive count the same. The percentage is of the whole
account value, cash included, because fees are paid on the whole account.
"""

from __future__ import annotations

import logging
import math
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Mapping, Optional

from backend.common.account_identity import is_closed
from backend.common.fund_charges import ongoing_charge_pct
from backend.common.sector_labels import is_cash_instrument
from backend.common.trade_fees import split_fees
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

WINDOW_DAYS = 365
_TRADE_TYPES = {"BUY", "PURCHASE", "SELL"}
_ACCOUNT_CHARGE_SIGNS = {"FEES": 1, "FEES_REFUND": -1}


def _number(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _empty_part() -> Dict[str, Any]:
    return {
        "value_gbp": 0.0,
        "fund_charges_gbp": 0.0,
        "known_value_gbp": 0.0,
        "unknown_value_gbp": 0.0,
        "holding_count": 0,
        "unknown_count": 0,
        "dealing_fees_gbp": 0.0,
        "stamp_duty_gbp": 0.0,
        "fx_charges_gbp": 0.0,
        "account_charges_gbp": 0.0,
        "trade_count": 0,
        "trades_without_fee_data": 0,
    }


def _add_holdings(part: Dict[str, Any], holdings: Iterable[Mapping[str, Any]]) -> None:
    for holding in holdings:
        value = _number(holding.get("market_value_gbp"))
        if value is None or value <= 0:
            continue
        part["value_gbp"] += value
        if is_cash_instrument(holding.get("ticker"), holding.get("instrument_type")):
            continue
        part["holding_count"] += 1
        charge = ongoing_charge_pct(holding)
        if charge is None:
            part["unknown_count"] += 1
            part["unknown_value_gbp"] += value
            continue
        part["known_value_gbp"] += value
        part["fund_charges_gbp"] += value * charge / 100.0


def _in_window(raw: Any, start: date, end: date) -> bool:
    try:
        day = date.fromisoformat(str(raw)[:10])
    except ValueError:
        return False
    return start <= day <= end


def _add_transaction(part: Dict[str, Any], tx: Mapping[str, Any]) -> None:
    tx_type = str(tx.get("type") or "").upper()
    if tx_type in _TRADE_TYPES:
        part["trade_count"] += 1
        split = split_fees(tx)
        if split is None:
            part["trades_without_fee_data"] += 1
            return
        if not split.fits:
            logger.warning(
                "Stamp duty and FX charge exceed fees on %s of %s on %s; counting the fees as dealing",
                sanitise_log_value(tx_type),
                sanitise_log_value(tx.get("ticker")),
                sanitise_log_value(tx.get("date")),
            )
        part["dealing_fees_gbp"] += split.dealing
        part["stamp_duty_gbp"] += split.stamp_duty
        part["fx_charges_gbp"] += split.fx_charge
        return
    sign = _ACCOUNT_CHARGE_SIGNS.get(tx_type)
    amount = _number(tx.get("amount_minor"))
    if sign is not None and amount is not None:
        part["account_charges_gbp"] += sign * abs(amount) / 100.0


def _finish(part: Dict[str, Any]) -> Dict[str, Any]:
    known_cost = (
        part["fund_charges_gbp"]
        + part["dealing_fees_gbp"]
        + part["stamp_duty_gbp"]
        + part["fx_charges_gbp"]
        + part["account_charges_gbp"]
    )
    value = part["value_gbp"]
    out = {key: (round(v, 2) if isinstance(v, float) else v) for key, v in part.items()}
    # Holdings but no known charge at all is "unknown", not GBP 0 (#7834); no
    # non-cash holdings at all is a genuine 0 -- there is nothing to charge.
    unknown = part["holding_count"] > 0 and part["known_value_gbp"] == 0
    out["fund_charges_gbp"] = None if unknown else round(part["fund_charges_gbp"], 2)
    out["known_cost_gbp"] = round(known_cost, 2)
    out["known_cost_pct"] = round(known_cost / value * 100.0, 4) if value > 0 else None
    out["complete"] = part["unknown_count"] == 0 and part["trades_without_fee_data"] == 0
    return out


def compute_all_in_cost(
    portfolio: Mapping[str, Any],
    transactions: Iterable[Mapping[str, Any]],
    *,
    today: Optional[date] = None,
) -> Dict[str, Any]:
    """All-in annual cost of ``portfolio`` (owner or group) from its holdings and ``transactions``.

    Transactions are matched to accounts by ``(owner, account)`` when the
    account carries an owner (group portfolios), else by account alone;
    costs for an account no longer held still count, under their own row.
    """
    end = today or date.today()
    start = end - timedelta(days=WINDOW_DAYS)
    parts: Dict[tuple, Dict[str, Any]] = {}
    labels: Dict[tuple, Dict[str, Any]] = {}
    for account in portfolio.get("accounts") or []:
        if is_closed(account):
            continue
        key = (str(account.get("owner") or "").lower(), str(account.get("account_type") or "").lower())
        labels.setdefault(key, {"owner": account.get("owner"), "account": account.get("account_type")})
        _add_holdings(parts.setdefault(key, _empty_part()), account.get("holdings") or [])
    owners = {k[0] for k in parts if k[0]}
    for tx in transactions:
        if not _in_window(tx.get("date"), start, end):
            continue
        owner = str(tx.get("owner") or "").lower() if owners else ""
        key = (owner, str(tx.get("account") or "").lower())
        labels.setdefault(key, {"owner": tx.get("owner") if owners else None, "account": tx.get("account")})
        _add_transaction(parts.setdefault(key, _empty_part()), tx)
    total = _empty_part()
    for part in parts.values():
        # A refund of fees charged before the window can exceed this window's
        # fees; account charges are a cost, so the net is floored at zero.
        part["account_charges_gbp"] = max(part["account_charges_gbp"], 0.0)
        for name, value in part.items():
            total[name] += value
    accounts: List[Dict[str, Any]] = [{**labels[key], **_finish(part)} for key, part in parts.items()]
    return {
        "window": {"start": start.isoformat(), "end": end.isoformat()},
        "accounts": sorted(accounts, key=lambda row: -row["value_gbp"]),
        "total": _finish(total),
    }
