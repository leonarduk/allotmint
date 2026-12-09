"""Lambda entry point for the bots digest (#10485).

Meant to run daily. For each owner it composes the digest from the latest bot
run records and sends any immediate alerts the owner's settings ask for
(``alert_immediately_for``). Once the owner's digest is due (see :func:`is_due`)
or whenever the event has ``"force": true``, it also saves the digest and
delivers it by email and/or Telegram/SNS, at most once per period.

Owners come from ``list_portfolios()``, optionally narrowed by the
comma-separated ``BOTS_DIGEST_OWNERS``. An owner whose email is one of the
deployment's ``allowed_emails`` (an admin) also sees system-wide items.

Runs inside :func:`backend.auth.system_job_context`, like the pension report:
a scheduled job has no request user (#8805). Per-owner failures are logged and
reported through ``publish_sns_alert``; they do not stop other owners.

CDK deploys it as ``BotsDigestLambda`` with the daily ``BotsDigestRun`` rule
(07:00 UTC, #10501).
"""

from __future__ import annotations

import datetime as dt
import logging
import os
from typing import Any, Dict, List, Optional

from backend.auth import system_job_context
from backend.bots import digest_store
from backend.bots.digest import compose_digest, current_items
from backend.bots.digest_delivery import send_digest_telegram, send_immediate_alerts
from backend.bots.digest_settings import DigestSettings, load_settings
from backend.bots.digest_store import period_key
from backend.bots.run_records import RegistryRunRecordSource, RunRecordSource
from backend.common.alerts import publish_sns_alert
from backend.common.portfolio_loader import list_portfolios
from backend.config import config
from backend.emails.bots_digest import send_bots_digest_email
from backend.emails.bots_digest_transport import is_dry_run
from backend.logging_setup import sanitise_exception_traceback, sanitise_log_value

logger = logging.getLogger(__name__)

_ALERT_TICKER = "bots-digest"


def is_due(settings: DigestSettings, today: dt.date, last_sent: Optional[str] = None) -> bool:
    """Whether the digest for ``today``'s period is due and not yet delivered.

    Due from the owner's send day (every day for ``daily``): a run later in the
    same week or month still sends it once, so a missed day (laptop asleep,
    failed run) is caught up, and ``last_sent`` stops a second send in the period.
    """

    if last_sent == period_key(settings.period, today):
        return False
    if settings.period == "daily":
        return True
    if settings.period == "monthly":
        return today.day >= settings.send_day
    return today.weekday() >= settings.send_weekday


def _is_admin_email(email: Optional[str]) -> bool:
    """Owner email is one of the deployment's admins.

    Unlike the API's ``is_admin`` this ignores ``disable_auth``: with auth off
    every API caller is trusted, but a scheduled job must still not email
    system-wide items to every owner.
    """

    allowed = {e.strip().lower() for e in (config.allowed_emails or []) if isinstance(e, str) and e.strip()}
    return email is not None and str(email).strip().lower() in allowed


def _target_owners() -> Optional[List[str]]:
    raw = os.getenv("BOTS_DIGEST_OWNERS", "")
    owners = [o.strip() for o in raw.split(",") if o.strip()]
    return owners or None


def run_owner(
    owner: str,
    person: Dict[str, Any],
    source: RunRecordSource,
    now: dt.datetime,
    force: bool = False,
) -> Dict[str, Any]:
    """Compose, alert and (when due) save and deliver one owner's digest."""

    settings = load_settings(owner)
    email = person.get("email")
    admin = _is_admin_email(email)
    # Alert on every open item, not just the capped digest list, so a capped
    # item neither misses its alert nor loses its "already alerted" record.
    alerted = send_immediate_alerts(owner, current_items(owner, source, admin), settings)
    result: Dict[str, Any] = {"alerted": len(alerted)}
    digest = compose_digest(
        owner,
        source,
        previous=digest_store.load_latest(owner),
        now=now,
        include_system=admin,
        per_bot_cap=settings.per_bot_cap,
        period=settings.period,
    )
    sent_key = period_key(settings.period, now.date())
    if not (force or is_due(settings, now.date(), digest_store.last_sent_period(owner))):
        return {**result, "saved": False, "emailed": False}
    digest_store.save_digest(digest)
    deliver = bool(digest.items) or settings.send_when_empty
    # A dry run needs no address; it renders to a file and sends nothing.
    emailed = deliver and settings.email_enabled and (bool(email) or is_dry_run())
    if emailed:
        send_bots_digest_email(str(email or "dry-run@example.invalid"), digest, settings.include_balances)
    if deliver and settings.telegram_enabled:
        send_digest_telegram(digest, settings)
    # Record the period only after delivery, so a failed send is retried on the
    # next run; a dry run records nothing so a later real send is not blocked.
    if (emailed or (deliver and settings.telegram_enabled)) and not is_dry_run():
        digest_store.mark_sent(owner, sent_key)
    return {**result, "saved": True, "emailed": emailed}


def lambda_handler(event, context):
    """Lambda handler invoked by the scheduled EventBridge rule (or by hand)."""

    with system_job_context():
        return run_digest(event if isinstance(event, dict) else {})


def _report_failure(message: str) -> None:
    publish_sns_alert({"message": message, "ticker": _ALERT_TICKER})


def run_digest(event: Dict[str, Any], source: Optional[RunRecordSource] = None) -> Dict[str, Any]:
    now = dt.datetime.now(dt.timezone.utc)
    force = bool(event.get("force"))
    try:
        portfolios = list_portfolios()
    except Exception as exc:
        logger.error("Bots digest failed to start: %s", sanitise_exception_traceback(exc))
        _report_failure(f"Bots digest Lambda failed to start: {type(exc).__name__}")
        return {"owners": 0, "emailed": 0, "errors": [type(exc).__name__]}

    wanted = _target_owners()
    records = source or RegistryRunRecordSource()
    done = 0
    emailed = 0
    errors: List[str] = []
    for portfolio in portfolios:
        owner = str(portfolio.get("owner") or "")
        if not owner or (wanted is not None and owner not in wanted):
            continue
        try:
            outcome = run_owner(owner, portfolio.get("person") or {}, records, now, force)
            emailed += 1 if outcome.get("emailed") else 0
            done += 1
        except Exception as exc:
            logger.error(
                "Bots digest failed for owner %s: %s",
                sanitise_log_value(owner),
                sanitise_exception_traceback(exc),
            )
            errors.append(f"{owner}: {type(exc).__name__}")

    if errors:
        _report_failure(f"Bots digest failed for {len(errors)} owner(s): {'; '.join(errors)}")
    return {"owners": done, "emailed": emailed, "errors": errors}
