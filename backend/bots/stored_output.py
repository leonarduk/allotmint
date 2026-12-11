"""Last-run date from a bot's stored output, for runs made before they were recorded (#12050).

A bot whose output is dated and kept may define
``latest_stored_output(can_view)``, returning the newest :class:`StoredOutput`
among the owners ``can_view`` accepts. The Bots page shows it only while it has
no run record to show. Nothing is written: no run is invented, and output
without a readable date is ignored.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, time, timezone
from typing import Any, Callable, NamedTuple, Optional

from backend.bots.registry import Bot
from backend.bots.runs import RunRecord
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)


class StoredOutput(NamedTuple):
    day: date
    owner: str
    summary: str


def parse_day(value: Any) -> Optional[date]:
    """``value`` as an ISO date, or ``None`` when it is not one."""

    try:
        return date.fromisoformat(str(value))
    except ValueError:
        return None


def stored_output_run(bot: Bot, can_view: Callable[[str], bool]) -> Optional[RunRecord]:
    """A stand-in run record for ``bot``'s newest viewable stored output, if any.

    A failure to read the output is logged and leaves the bot without a last
    run, so one unreadable store cannot take the whole Bots page down.
    """

    find = getattr(bot, "latest_stored_output", None)
    if find is None:
        return None
    try:
        output = find(can_view)
    except Exception as exc:  # noqa: BLE001 - logged; the page still lists every bot
        logger.warning("Could not read stored output of %s: %s", sanitise_log_value(bot.id), sanitise_log_value(exc))
        return None
    if output is None:
        return None
    return RunRecord(
        id=f"stored-{output.day.isoformat()}",
        bot_id=bot.id,
        trigger="event",
        status="ok",
        # Only the date is known; midday keeps it the same day in any nearby timezone.
        started_at=datetime.combine(output.day, time(12), tzinfo=timezone.utc),
        summary=output.summary,
        owner=output.owner,
        from_stored_output=True,
    )


__all__ = ["StoredOutput", "parse_day", "stored_output_run"]
