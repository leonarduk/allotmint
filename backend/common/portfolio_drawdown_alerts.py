"""Portfolio fall-from-high alerts (#12080).

For each owner whose signed-in identity has turned it on in Alert Settings
(:func:`backend.common.alert_trigger_store.owner_drawdown_threshold`), every
price refresh values the owner's current holdings, cash included, at each
day's close over the last :data:`WINDOW_DAYS` days
(:func:`backend.common.portfolio_utils.compute_owner_performance`). When the
latest value is at least the threshold below the highest in that window, one
alert is published for that high. The state kept by
:mod:`backend.common.alert_trigger_store` names the high's date and the
threshold, so the alert is not repeated while the fall lasts; a new high
followed by a new fall, or a different saved threshold, alerts again.

Valuing today's holdings at past prices means money paid in or taken out (a
pension withdrawal, say) is not mistaken for a fall. Alerts carry the owner
(#11359), never name it in the message, and state the fall, not what to do.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from backend.common import alert_trigger_store
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

SECTION = "portfolio_drawdown"
#: How far back the high is looked for: the last 12 months.
WINDOW_DAYS = 365

Performance = Callable[..., Mapping[str, Any]]
Publish = Callable[[Dict[str, Any]], None]


@dataclass(frozen=True)
class Fall:
    """The highest value in the window, its date, and how far the latest value is below it (a fraction)."""

    peak_date: str
    peak_value: float
    latest_value: float
    drop: float


def fall_from_high(history: Sequence[Mapping[str, Any]]) -> Optional[Fall]:
    """The fall from the highest ``value`` in ``history`` (``date``/``value`` records) to the latest one."""
    points: List[Tuple[str, float]] = []
    for record in history:
        value = record.get("value")
        when = record.get("date")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not isinstance(when, str):
            continue
        if math.isfinite(value) and value > 0:
            points.append((when, float(value)))
    if not points:
        return None
    points.sort(key=lambda point: point[0])
    peak_date, peak_value = max(points, key=lambda point: point[1])
    latest_value = points[-1][1]
    return Fall(peak_date, peak_value, latest_value, (peak_value - latest_value) / peak_value)


def _alert(owner: str, threshold: float, fall: Fall) -> Dict[str, Any]:
    return {
        "ticker": "PORTFOLIO",
        "owner": owner,
        "kind": "portfolio_drawdown",
        "change_pct": round(-fall.drop, 4),
        "threshold": threshold,
        "peak_date": fall.peak_date,
        "message": (
            f"Portfolio value is {threshold * 100:g}% or more below its 12-month high on {fall.peak_date} "
            f"(down {fall.drop * 100:.1f}%, today's holdings at each day's closing prices)"
        ),
    }


def _check_owner(
    owner: str, threshold: float, previous: Any, performance: Performance, publish: Publish
) -> Tuple[Optional[Dict[str, Any]], Any]:
    """The alert published for ``owner``, if any, and the owner's state to keep."""
    try:
        history = performance(owner, days=WINDOW_DAYS).get("history") or []
    except Exception as exc:  # one owner's missing prices must not stop the others
        logger.warning(
            "Portfolio fall-from-high check skipped for %s: %s", sanitise_log_value(owner), sanitise_log_value(exc)
        )
        return None, previous
    fall = fall_from_high(history)
    if fall is None or fall.drop < threshold:
        return None, previous
    state = {"peak_date": fall.peak_date, "threshold": threshold}
    if previous == state:
        return None, previous
    alert = _alert(owner, threshold, fall)
    try:
        publish(alert)
    except Exception as exc:  # keep the old state so the next refresh retries it
        logger.warning(
            "Portfolio fall-from-high alert for %s not published: %s",
            sanitise_log_value(owner),
            sanitise_log_value(exc),
        )
        return None, previous
    return alert, state


def _email(portfolio: Mapping[str, Any]) -> Optional[str]:
    person = portfolio.get("person")
    email = person.get("email") if isinstance(person, Mapping) else None
    return email if isinstance(email, str) else None


def check_portfolio_drawdown_alerts(
    portfolios: Optional[Iterable[Mapping[str, Any]]] = None,
    performance: Optional[Performance] = None,
) -> List[Dict[str, Any]]:
    """Publish a fall-from-high alert for each owner who has it on and is newly past it; return them."""
    from backend.common.alerts import publish_alert

    settings = alert_trigger_store.load_settings()
    if not alert_trigger_store.any_drawdown_threshold(settings):
        # Nobody has it on: skip loading portfolios and prices, but forget every
        # last high, as the loop below does for each owner who turned it off.
        if alert_trigger_store.load_state(SECTION):
            alert_trigger_store.save_state(SECTION, {})
        return []
    if portfolios is None:
        from backend.common.portfolio_loader import list_portfolios

        portfolios = list_portfolios()
    if performance is None:
        from backend.common.portfolio_utils import compute_owner_performance

        performance = compute_owner_performance
    previous_all = alert_trigger_store.load_state(SECTION)
    state_all: Dict[str, Any] = {}
    published: List[Dict[str, Any]] = []
    for portfolio in portfolios:
        owner = str(portfolio.get("owner") or "").strip()
        threshold = alert_trigger_store.owner_drawdown_threshold(settings, owner, _email(portfolio)) if owner else None
        if threshold is None:
            continue  # off: forget the last high, so turning it on reports a fall already under way
        alert, state = _check_owner(owner, threshold, previous_all.get(owner.lower()), performance, publish_alert)
        if alert is not None:
            published.append(alert)
        if state is not None:
            state_all[owner.lower()] = state
    if state_all != previous_all:
        alert_trigger_store.save_state(SECTION, state_all)
    return published
