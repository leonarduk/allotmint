"""Holding-moved-from-cost alerts, at each owner's own threshold (#12080).

Every price refresh compares each holding's market value with its cost. A
holding at least the owner's threshold above or below cost is flagged once,
when it gets there: the side and threshold it was flagged at are kept by
:mod:`backend.common.alert_trigger_store`, so the move is not reported again
every day it lasts. It is flagged again after it comes back inside the
threshold and moves out again, moves to the other side of cost, or the owner
saves a different threshold. A holding with no usable value or cost in a
refresh keeps its last state, so a missing price neither fires nor re-arms it.

The threshold is the owner's own (:func:`backend.alerts.owner_threshold`):
saved on Alert Settings by the owner's signed-in identity, else 10%. 0 turns
the check off for that owner and forgets what it last flagged, so turning it
back on reports the holdings already past the threshold.

Alerts carry the owner (#11359), never name it in the message, and state the
move, not what to do about it.
"""

from __future__ import annotations

import logging
import math
from datetime import date
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Tuple

from backend.common import alert_trigger_store
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

SECTION = "cost_basis"

Portfolio = Mapping[str, Any]
RowsOf = Callable[[Portfolio], Iterable[Mapping[str, Any]]]
Publish = Callable[[Dict[str, Any]], None]


def _number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def change_from_cost(row: Mapping[str, Any]) -> Optional[float]:
    """The holding's market value against its cost as a fraction, or ``None`` without both."""
    cost = _number(row.get("cost_gbp"))
    value = _number(row.get("market_value_gbp"))
    if cost is None or value is None or cost <= 0 or value <= 0:
        return None
    return (value - cost) / cost


def side_of(change: float, threshold: float) -> Optional[str]:
    """``"above"`` or ``"below"`` when ``change`` is at least ``threshold`` from cost, else ``None``."""
    if change >= threshold:
        return "above"
    if change <= -threshold:
        return "below"
    return None


def _alert(owner: str, ticker: str, side: str, threshold: float, change: float, today: date) -> Dict[str, Any]:
    alert: Dict[str, Any] = {
        "ticker": ticker,
        "kind": "cost_basis",
        "change_pct": round(change, 4),
        "threshold": threshold,
        "message": (
            f"{ticker} is {threshold * 100:g}% or more {side} its cost basis "
            f"({change * 100:+.1f}% on {today.isoformat()})"
        ),
    }
    if owner:
        # Owner-specific: GET /alerts/ only shows it to callers who may see this owner (#11359).
        alert["owner"] = owner
    return alert


def owner_alerts(
    owner: str,
    rows: Iterable[Mapping[str, Any]],
    threshold: float,
    previous: Mapping[str, Any],
    today: date,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Alerts for ``owner``'s holdings newly past ``threshold``, and the owner's new state."""
    alerts: List[Dict[str, Any]] = []
    state: Dict[str, Any] = {}
    for row in rows:
        ticker = str(row.get("ticker") or "")
        change = change_from_cost(row)
        if not ticker or change is None:
            if ticker in previous:
                state[ticker] = previous[ticker]
            continue
        side = side_of(change, threshold)
        if side is None:
            continue
        state[ticker] = {"side": side, "threshold": threshold}
        if previous.get(ticker) != state[ticker]:
            alerts.append(_alert(owner, ticker, side, threshold, change, today))
    return alerts, state


def _publish_each(
    alerts: List[Dict[str, Any]], state: Dict[str, Any], previous: Mapping[str, Any], publish: Publish
) -> List[Dict[str, Any]]:
    """Publish ``alerts``; one that fails keeps its holding's previous state, so the next refresh retries it."""
    published = []
    for alert in alerts:
        ticker = alert["ticker"]
        try:
            publish(alert)
        except Exception as exc:
            logger.warning(
                "Cost-basis alert for %s not published: %s", sanitise_log_value(ticker), sanitise_log_value(exc)
            )
            if ticker in previous:
                state[ticker] = previous[ticker]
            else:
                state.pop(ticker, None)
            continue
        published.append(alert)
    return published


def _owner_threshold(portfolio: Portfolio, override: Optional[float]) -> float:
    if override is not None:
        return override
    from backend.alerts import owner_threshold

    person = portfolio.get("person")
    email = person.get("email") if isinstance(person, Mapping) else None
    return owner_threshold(str(portfolio.get("owner") or ""), email if isinstance(email, str) else None)


def check_cost_basis_alerts(
    portfolios: Iterable[Portfolio],
    rows_of: RowsOf,
    threshold: Optional[float] = None,
    today: Optional[date] = None,
) -> List[Dict[str, Any]]:
    """Publish an alert for each holding newly past its owner's threshold; return them.

    ``threshold`` (a fraction) replaces every owner's own when given.
    """
    from backend.common.alerts import publish_alert

    today = today or date.today()
    previous_all = alert_trigger_store.load_state(SECTION)
    # Built afresh and saved whole (save_state replaces the section), so an
    # owner left out here (turned off, or no longer listed) is forgotten.
    state_all: Dict[str, Any] = {}
    published: List[Dict[str, Any]] = []
    for portfolio in portfolios:
        owner = str(portfolio.get("owner") or "")
        key = owner.strip().lower()
        stored = previous_all.get(key)
        previous: Dict[str, Any] = stored if isinstance(stored, dict) else {}
        limit = _owner_threshold(portfolio, threshold)
        if not limit:
            continue  # off: forget what was flagged, so turning it on reports what is past it
        try:
            alerts, state = owner_alerts(owner, rows_of(portfolio), limit, previous, today)
        except Exception as exc:  # one owner's bad data must not stop the others
            logger.warning(
                "Cost-basis alert check skipped for %s: %s", sanitise_log_value(owner), sanitise_log_value(exc)
            )
            state_all[key] = previous
            continue
        published += _publish_each(alerts, state, previous, publish_alert)
        if state:
            state_all[key] = state
    if state_all != previous_all:
        alert_trigger_store.save_state(SECTION, state_all)
    return published
