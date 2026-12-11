"""Generated interest as a scheduled bot (#11617).

Registered from :mod:`backend.bots.adapters`. Each run books the interest of
the accounts whose ``interest_day`` is today, through the same
:func:`backend.interest.generate.generate_interest` the API calls -- so a
scheduled run cannot book a period twice, nor add interest a statement already
recorded for it.

``default_schedule`` is daily at 06:00 UTC: the day a period closes is chosen
per account, so the bot has to look every day and pick out the accounts whose
day is today. Deployed, that schedule needs its own EventBridge rule and Lambda
handler, like every other scheduled bot; until one exists the bot still runs
from the Bots page ("Run now") and from a local server's ``local_bot_schedule``.
"""

from __future__ import annotations

import logging
from datetime import date, datetime
from typing import Any, Callable, Dict, List, Optional

from backend.bots import runner
from backend.bots.digest_models import Severity
from backend.bots.registry import (
    BotKind,
    BotRunContext,
    BotScope,
    BotSettings,
    Cadence,
    RunResult,
    RunStatus,
    Schedule,
)
from backend.bots.run_records import DIGEST_ITEMS_KEY, digest_item, plural
from backend.bots.stored_output import StoredOutput, parse_day
from backend.interest.accrual import interest_settings, is_generated_interest
from backend.interest.generate import (
    ALREADY_BOOKED,
    SKIPPED,
    GenerationResult,
    InterestError,
    account_documents,
    generate_interest,
    read_account_document,
    read_ledger,
)
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

BOT_ID = "interest-generator"


class InterestBotSettings(BotSettings):
    """Public, non-secret settings shown on the Bots page."""

    cadence: Cadence = "daily"


def record_page_run(result: GenerationResult, *, actor: Optional[str], started_at: datetime) -> None:
    """Show interest booked from the account page as the bot's last run."""
    context = BotRunContext(run_id="", bot_id=BOT_ID, trigger="event", started_at=started_at, actor=actor)
    row = _row(result.owner, result.account, result)
    outcome = _summarise([row], [row], [], context)
    # The owner has just done this, so it is not news for their digest.
    outcome.report = {"booked": [row], "attempted": [row], "failed": []}
    runner.record_page_run(BOT_ID, outcome, owner=result.owner, actor=actor, started_at=started_at)


def _row(owner: str, account: str, result: GenerationResult) -> Dict[str, Any]:
    return {
        "owner": owner,
        "account": account,
        "status": result.status,
        "period": result.period_key,
        "rate_pct": result.rate_pct,
        "amount_minor": result.amount_minor,
    }


class InterestGeneratorBot:
    id = BOT_ID
    name = "Interest generator"
    description = "Books the interest each account's own rate earns on its chosen day, marked as generated."
    kind: BotKind = "job"
    scope: BotScope = "system"
    settings_model: type[BotSettings] = InterestBotSettings
    default_schedule: Optional[Schedule] = Schedule(hour=6)
    timeout_minutes = 10

    def default_settings(self) -> Dict[str, Any]:
        return {"enabled": True, "cadence": "daily"}

    def latest_stored_output(self, can_view: Callable[[str], bool]) -> Optional[StoredOutput]:
        """The newest generated interest row among the owners ``can_view`` accepts.

        The date is the row's own: the day its interest period closed.
        """
        from backend.common.accounts_store import resolve_store_without_request

        store = resolve_store_without_request()
        newest: Optional[StoredOutput] = None
        for owner in filter(can_view, self._owners(store, None)):
            for account in account_documents(store, owner):
                for row in read_ledger(store, owner, account):
                    day = parse_day(row.get("date")) if is_generated_interest(row) else None
                    if day and (newest is None or day > newest.day):
                        newest = StoredOutput(day, owner, "Generated interest in the ledger")
        return newest

    def run(self, context: BotRunContext, settings: BotSettings) -> RunResult:
        from backend.common.accounts_store import resolve_store_without_request

        store = resolve_store_without_request()
        today = context.started_at.date()
        rows: List[Dict[str, Any]] = []
        failed: List[Dict[str, str]] = []
        for owner in self._owners(store, context.owner):
            rows.extend(self._run_owner(store, owner, today, failed))
        booked = [row for row in rows if row["status"] == "booked"]
        return _summarise(booked, rows, failed, context)

    def _owners(self, store: Any, only: Optional[str]) -> List[str]:
        if only:
            return [only]
        try:
            return list(store.list_owners())
        except Exception as exc:  # the store is the run's only real input
            logger.warning("Interest run could not list owners: %s", sanitise_log_value(exc))
            return []

    def _run_owner(self, store: Any, owner: str, today: date, failed: List[Dict[str, str]]) -> List[Dict[str, Any]]:
        """Book every account of ``owner`` whose chosen day is today."""
        rows: List[Dict[str, Any]] = []
        for account in account_documents(store, owner):
            if not self._is_due(store, owner, account, today):
                continue
            try:
                result = generate_interest(store, owner, account, as_of=today)
            except InterestError as exc:
                rows.append({"owner": owner, "account": account, "status": "failed", "error": exc.detail})
                failed.append({"owner": owner, "account": account, "error": exc.detail})
                continue
            except Exception as exc:  # one account's failure must not stop the run
                logger.warning(
                    "Interest run failed for %s/%s: %s",
                    sanitise_log_value(owner),
                    sanitise_log_value(account),
                    sanitise_log_value(exc),
                )
                failed.append({"owner": owner, "account": account, "error": type(exc).__name__})
                continue
            if result.status in (ALREADY_BOOKED, SKIPPED):
                continue
            rows.append(_row(owner, account, result))
        return rows

    def _is_due(self, store: Any, owner: str, account: str, today: date) -> bool:
        """Whether ``account`` books interest today: it has a rate and today is its day."""
        document = read_account_document(store, owner, account)
        if document is None:
            return False
        settings = interest_settings(document)
        return settings.can_generate and settings.day == today.day


def _summarise(
    booked: List[Dict[str, Any]], rows: List[Dict[str, Any]], failed: List[Dict[str, str]], context: BotRunContext
) -> RunResult:
    """The run's summary and report: counts plus each booking, never a bare amount."""
    owners = sorted({row["owner"] for row in booked})
    status: RunStatus = "ok"
    if failed and booked:
        status = "partial"
    elif failed:
        status = "failed"
    elif not booked:
        status = "skipped"
    summary = (
        f"Booked interest on {plural(len(booked), 'account')} for {plural(len(owners), 'owner')}"
        if booked
        else "No account was due interest"
    )
    items = [
        digest_item(
            BOT_ID,
            "booked",
            context.started_at,
            owner=owner,
            severity=Severity.LOW,
            title=f"Interest booked on {plural(count, 'account')}",
            summary="Generated from the account's own rate. It appears in the ledger marked as generated.",
            action_required=False,
        )
        for owner, count in sorted(_counts_by_owner(booked).items())
    ]
    return RunResult(
        status=status,
        summary=summary,
        report={"booked": booked, "attempted": rows, "failed": failed, DIGEST_ITEMS_KEY: items},
        raw=rows,
    )


def _counts_by_owner(rows: List[Dict[str, Any]]) -> Dict[str, int]:
    counts: Dict[str, int] = {}
    for row in rows:
        counts[row["owner"]] = counts.get(row["owner"], 0) + 1
    return counts
