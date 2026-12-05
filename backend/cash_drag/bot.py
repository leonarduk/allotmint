"""Cash-drag findings as a scheduled bot (#11678).

Registered from :mod:`backend.bots.adapters`. Each run reports digest items for
three facts, and says nothing about anything it does not know:

* per owner: accounts whose cash, after the reserve and scheduled cash, has been
  uninvested for at least ``min_idle_days`` (an account whose cash has no known
  arrival date is not counted);
* system-wide: entries in the cash rate list that are past its age limit, or
  rate data that cannot be read;
* system-wide: bonus rates in the list that end soon or have ended.

The idle cash comes from :func:`backend.cash_drag.report.build_report` and
staleness from :func:`backend.cash_drag.rates.staleness`. It is read-only, and
the stored report and items carry counts and dates, never balances. See
``docs/cash-drag.md``.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any, Mapping, Optional

from pydantic import Field

from backend.bots.digest_models import Severity
from backend.bots.registry import BotKind, BotRunContext, BotScope, BotSettings, RunResult, RunStatus, Schedule
from backend.bots.run_records import DIGEST_ITEMS_KEY, digest_item, plural
from backend.cash_drag.rates import PlatformRate, RateDataError, RateEntry, RateList, load_rate_list, staleness
from backend.cash_drag.report import build_report
from backend.cash_drag.rules import load_rules
from backend.common.data_loader import resolve_default_accounts_root
from backend.logging_setup import sanitise_log_value
from backend.plan_brief.drift import MIN_CASH_GBP

logger = logging.getLogger(__name__)

BOT_ID = "cash-drag"
BOT_NAME = "Cash-drag monitor"
PAGE_LINK = "/cash-drag"


class CashDragBotSettings(BotSettings):
    """Public, non-secret settings shown on the Bots page."""

    min_idle_days: int = Field(default=30, ge=0, le=3650, description="Days cash sits uninvested before it is listed")
    bonus_notice_days: int = Field(default=30, ge=0, le=365, description="Days before a bonus rate ends to list it")


def _entries(count: int) -> str:
    return f"{count} {'entry' if count == 1 else 'entries'}"


def idle_accounts(report: Mapping[str, Any], min_idle_days: int) -> list[Mapping[str, Any]]:
    """Report rows with cash left to compare that is known to have waited ``min_idle_days``."""
    return [
        row
        for row in report["accounts"]
        if row["comparable_gbp"] >= MIN_CASH_GBP
        and row["days_uninvested"] is not None
        and row["days_uninvested"] >= min_idle_days
    ]


def _owner_row(owner: str, accounts_root: Path, as_of: date, min_idle_days: int) -> dict[str, Any]:
    report = build_report(owner, accounts_root, as_of=as_of)
    return {"owner": owner, "idle_accounts": len(idle_accounts(report, min_idle_days))}


def _idle_item(row: Mapping[str, Any], min_idle_days: int, created: datetime) -> dict[str, Any]:
    return digest_item(
        BOT_ID,
        "idle-cash",
        created,
        owner=row["owner"],
        severity=Severity.MEDIUM,
        title=f"Idle cash in {plural(row['idle_accounts'], 'account')}",
        summary=(
            f"Uninvested for at least {plural(min_idle_days, 'day')}, not counting reserves, "
            "scheduled cash or foreign currency."
        ),
        action_required=False,
        link=PAGE_LINK,
    )


def _failed_item(owner: str, created: datetime) -> dict[str, Any]:
    # The error text stays in the run's error field: it can quote data.
    return digest_item(
        BOT_ID,
        "failed",
        created,
        owner=owner,
        severity=Severity.HIGH,
        title="Cash-drag monitor could not check your cash",
        summary="The last run failed for your portfolio.",
    )


def _system_item(key: str, created: datetime, severity: Severity, title: str, summary: str) -> dict[str, Any]:
    """An item about the shared rate list (``owner=None``, admins only)."""
    return digest_item(
        BOT_ID, key, created, owner=None, severity=severity, title=title, summary=summary, link=PAGE_LINK
    )


@dataclass
class RateCheck:
    """What the rate list itself needs: its report figures, items and any read error."""

    figures: dict[str, Any]
    items: list[dict[str, Any]] = field(default_factory=list)
    error: Optional[str] = None


def _stale_items(rate_list: RateList, as_of: date, created: datetime) -> tuple[int, list[dict[str, Any]]]:
    entries: list[RateEntry | PlatformRate] = [*rate_list.rates, *rate_list.platform_rates]
    stale = [e for e in entries if staleness(e.as_of, as_of, rate_list.max_age_days)[1] == "stale"]
    if not stale:
        return 0, []
    oldest = min(e.as_of for e in stale)
    item = _system_item(
        "stale-rates",
        created,
        Severity.MEDIUM,
        f"Cash rate list: {len(stale)} of {_entries(len(entries))} out of date",
        f"Read more than {plural(rate_list.max_age_days, 'day')} ago, the oldest on {oldest.isoformat()}. "
        "Out-of-date entries are not counted.",
    )
    return len(stale), [item]


def _bonus_item(entry: RateEntry, end: date, as_of: date, created: datetime) -> dict[str, Any]:
    ended = end < as_of
    example = " (example entry)" if entry.example else ""
    state = "ended" if ended else "ends"
    effect = " The entry is no longer counted." if ended else ""
    return _system_item(
        f"bonus-{'ended' if ended else 'ending'}:{entry.id}:{end.isoformat()}",
        created,
        Severity.LOW,
        f"Bonus rate {state} {end.isoformat()}: {entry.provider} {entry.product}{example}",
        f"From the rate list entry read on {entry.as_of.isoformat()}.{effect}",
    )


def _bonus_items(rate_list: RateList, as_of: date, notice_days: int, created: datetime) -> list[dict[str, Any]]:
    return [
        _bonus_item(entry, entry.bonus_end_date, as_of, created)
        for entry in rate_list.rates
        if entry.bonus_end_date is not None and (entry.bonus_end_date - as_of).days <= notice_days
    ]


def check_rate_data(data_root: Path, as_of: date, notice_days: int, created: datetime) -> RateCheck:
    """Stale entries and ending bonuses, or the one fact that the rate data cannot be read."""
    try:
        rate_list, _ = load_rate_list(data_root)
        load_rules(data_root)
    except RateDataError as exc:
        logger.warning("Cash drag bot cannot read the rate data: %s", sanitise_log_value(exc))
        item = _system_item(
            "rate-data-unusable",
            created,
            Severity.HIGH,
            "Cash rate data cannot be read",
            "The rate list or wrapper rules file is missing or invalid, so no rates are compared.",
        )
        return RateCheck({"readable": False}, [item], str(exc))
    stale, items = _stale_items(rate_list, as_of, created)
    bonuses = _bonus_items(rate_list, as_of, notice_days, created)
    figures = {"readable": True, "stale_entries": stale, "bonus_notices": len(bonuses)}
    return RateCheck(figures, [*items, *bonuses])


def _owners(context: BotRunContext) -> list[str]:
    if context.owner:
        return [context.owner]
    from backend.common.data_loader import list_plots

    return [plot.owner for plot in list_plots() if plot.owner]


def _status(rows: list[dict[str, Any]], failed: list[dict[str, str]], rates: RateCheck) -> RunStatus:
    if failed:
        return "partial" if rows else "failed"
    if rates.error:
        return "partial"
    return "ok" if rows else "skipped"


def _summary(rows: list[dict[str, Any]], failed: list[dict[str, str]], rates: RateCheck) -> str:
    idle = sum(row["idle_accounts"] for row in rows)
    parts = [f"{plural(idle, 'account')} with idle cash across {plural(len(rows), 'owner')}"]
    if rates.error:
        parts.append("rate data unreadable")
    else:
        parts.append(f"{_entries(rates.figures['stale_entries'])} out of date in the rate list")
        parts.append(f"{plural(rates.figures['bonus_notices'], 'bonus notice')}")
    if failed:
        parts.append(f"{len(failed)} failed")
    return ", ".join(parts)


class CashDragBot:
    """Read-only check of every owner (or the one a run names) and of the shared rate list."""

    id = BOT_ID
    name = BOT_NAME
    description = "Lists accounts with idle cash, out-of-date entries in the cash rate list and ending bonus rates."
    kind: BotKind = "rules"
    scope: BotScope = "owner"
    settings_model: type[BotSettings] = CashDragBotSettings
    # Runs locally when listed in ``local_bot_schedule``. No EventBridge rule yet:
    # on AWS the reserves (owners' settings.json) live only under the API Lambda.
    default_schedule: Optional[Schedule] = Schedule(hour=5)
    timeout_minutes = 10

    def default_settings(self) -> dict[str, Any]:
        return CashDragBotSettings().model_dump()

    def run(self, context: BotRunContext, settings: BotSettings) -> RunResult:
        assert isinstance(settings, CashDragBotSettings)  # the runner validates with settings_model
        as_of = context.started_at.date()
        accounts_root = resolve_default_accounts_root()
        rates = check_rate_data(accounts_root.parent, as_of, settings.bonus_notice_days, context.started_at)
        rows: list[dict[str, Any]] = []
        failed: list[dict[str, str]] = []
        for owner in _owners(context):
            try:
                rows.append(_owner_row(owner, accounts_root, as_of, settings.min_idle_days))
            except Exception as exc:  # noqa: BLE001 - one owner's failure is recorded; the others still run
                logger.exception("Cash drag run failed for %s", sanitise_log_value(owner))
                failed.append({"owner": owner, "error": f"{type(exc).__name__}: {exc}"})
        items = [_idle_item(row, settings.min_idle_days, context.started_at) for row in rows if row["idle_accounts"]]
        items.extend(_failed_item(f["owner"], context.started_at) for f in failed)
        errors = [f"{f['owner']}: {f['error']}" for f in failed] + ([rates.error] if rates.error else [])
        report = {
            "owners": rows,
            "failed": [f["owner"] for f in failed],
            "rate_list": rates.figures,
            DIGEST_ITEMS_KEY: [*items, *rates.items],
        }
        return RunResult(
            status=_status(rows, failed, rates),
            summary=_summary(rows, failed, rates),
            report=report,
            error="\n".join(errors) or None,
        )
