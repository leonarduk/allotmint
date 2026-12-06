"""The cash-drag bot on a synthetic owner with fictional rates (#11678)."""

import json
from datetime import datetime, timezone
from typing import Any, Optional

import pytest

from backend.bots import registry
from backend.bots.digest import compose_digest
from backend.bots.digest_models import BotDescriptor, BotRunRecord
from backend.bots.registry import BotRunContext, RunResult
from backend.bots.run_records import DIGEST_ITEMS_KEY, digest_items_from_report
from backend.cash_drag import bot as cash_drag_bot
from backend.config import config

from .conftest import OWNER, TODAY, Household, rate, write_json

NOW = datetime(TODAY.year, TODAY.month, TODAY.day, 5, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def _data_root(monkeypatch, household: Household):
    monkeypatch.setattr(cash_drag_bot, "resolve_default_accounts_root", lambda: household.accounts_root)
    monkeypatch.setattr(config, "accounts_root", household.accounts_root)


def deposit(household: Household, account: str, date: str, amount: int = 10_000) -> None:
    rows = [{"type": "DEPOSIT", "date": date, "amount_minor": amount * 100, "currency": "GBP"}]
    path = household.owner_dir / f"{account}_transactions.json"
    path.write_text(json.dumps({"owner": OWNER, "account_type": account.upper(), "transactions": rows}))


def run_bot(owner: Optional[str] = OWNER, **settings: Any) -> RunResult:
    bot = registry.get_bot("cash-drag")
    context = BotRunContext("run", bot.id, "manual", NOW, owner=owner)
    return bot.run(context, bot.settings_model(**settings))


def items(result: RunResult) -> dict[str, dict[str, Any]]:
    assert result.report is not None
    rows = result.report[DIGEST_ITEMS_KEY]
    assert len(digest_items_from_report("cash-drag", result.report)) == len(rows)
    return {row["dedupe_key"]: row for row in rows}


def test_idle_cash_is_reported_to_its_owner_without_balances(household):
    household.account("savings", 12_345, interest_rate=1.0)
    deposit(household, "savings", "2026-09-01", 12_345)

    result = run_bot()

    found = items(result)
    assert list(found) == ["cash-drag:sample:idle-cash"]
    item = found["cash-drag:sample:idle-cash"]
    assert (item["owner"], item["title"], item["link"]) == (OWNER, "Idle cash in 1 account", "/cash-drag")
    assert result.status == "ok"
    stored = json.dumps(result.report) + result.summary
    assert "12345" not in stored and "12,345" not in stored


@pytest.mark.parametrize("arrived", [None, "2026-11-25"])
def test_cash_of_unknown_or_short_idleness_says_nothing(household, arrived):
    household.account("savings", 10_000, interest_rate=1.0)
    if arrived:
        deposit(household, "savings", arrived)

    assert items(run_bot()) == {}


def test_reserved_cash_is_not_idle(household):
    household.account("savings", 10_000)
    deposit(household, "savings", "2026-09-01")
    (household.owner_dir / "settings.json").write_text(json.dumps({"cash_drag": {"reserves_gbp": {"savings": 10_000}}}))

    assert items(run_bot()) == {}


def test_stale_entries_make_one_system_item(household):
    household.rates([rate("old", 5.0, ["unwrapped"], as_of="2026-01-02"), rate("saver", 4.0, ["unwrapped"])])

    item = items(run_bot())["cash-drag:stale-rates"]

    assert item["owner"] is None
    assert item["title"] == "Cash rate list: 1 of 2 entries out of date"
    assert "2026-01-02" in item["summary"]


def test_bonus_entries_ending_soon_or_ended_are_listed(household):
    household.rates(
        [
            rate("soon", 5.0, ["unwrapped"], bonus_end_date="2026-12-20"),
            rate("over", 5.0, ["unwrapped"], bonus_end_date="2026-11-30"),
            rate("later", 5.0, ["unwrapped"], bonus_end_date="2027-06-01"),
            rate("plain", 4.0, ["unwrapped"]),
        ]
    )

    found = items(run_bot())

    assert sorted(found) == ["cash-drag:bonus-ended:over:2026-11-30", "cash-drag:bonus-ending:soon:2026-12-20"]
    ending = found["cash-drag:bonus-ending:soon:2026-12-20"]
    assert ending["title"] == "Bonus rate ends 2026-12-20: Example Bank soon (example entry)"
    assert all(item["owner"] is None for item in found.values())


def test_unusable_rate_data_claims_nothing_about_entries(household):
    household.account("savings", 10_000)
    deposit(household, "savings", "2026-09-01")
    (household.data_root / "reference" / "cash_rates.json").write_text("{not json")

    result = run_bot()

    assert sorted(items(result)) == ["cash-drag:rate-data-unusable", "cash-drag:sample:idle-cash"]
    assert result.status == "partial"
    assert result.report is not None and result.report["rate_list"] == {"readable": False}


def test_one_owner_failing_is_recorded_and_not_quoted_in_items(household):
    household.account("savings", 10_000)
    (household.owner_dir / "settings.json").write_text("{not json")

    result = run_bot()

    assert result.status == "failed"
    assert list(items(result)) == ["cash-drag:sample:failed"]
    assert result.error and result.error.startswith("sample: ")
    assert result.report is not None and result.report["failed"] == [OWNER]


def test_items_reach_the_digest_with_system_items_for_admins_only(household):
    household.account("savings", 10_000)
    deposit(household, "savings", "2026-09-01")
    household.rates([rate("old", 5.0, ["unwrapped"], as_of="2026-01-02")])
    result = run_bot()

    record = BotRunRecord(
        bot_id="cash-drag",
        status=result.status,
        started_at=NOW,
        digest_items=digest_items_from_report("cash-drag", result.report),
    )

    class Recorded:
        def bots(self):
            return [BotDescriptor(id="cash-drag", name="Cash-drag monitor")]

        def latest_run(self, bot_id):
            return record

    owner_view = compose_digest(OWNER, Recorded(), previous=None, now=NOW)
    admin_view = compose_digest(OWNER, Recorded(), previous=None, now=NOW, include_system=True)

    assert [item.dedupe_key for item in owner_view.items] == ["cash-drag:sample:idle-cash"]
    assert {item.dedupe_key for item in admin_view.items} == {"cash-drag:sample:idle-cash", "cash-drag:stale-rates"}


def test_run_scoped_to_one_owner_emits_no_items_for_another(household):
    other = "other"
    for owner in (OWNER, other):
        owner_dir = household.accounts_root / owner
        write_json(owner_dir / "person.json", {"owner": owner})
        write_json(
            owner_dir / "savings.json",
            {
                "owner": owner,
                "account_type": "SAVINGS",
                "currency": "GBP",
                "interest_rate": 1.0,
                "holdings": [{"ticker": "CASH.GBP", "units": 10_000, "cost_basis_gbp": 10_000}],
            },
        )
        rows = [{"type": "DEPOSIT", "date": "2026-09-01", "amount_minor": 1_000_000, "currency": "GBP"}]
        write_json(
            owner_dir / "savings_transactions.json",
            {"owner": owner, "account_type": "SAVINGS", "transactions": rows},
        )

    scoped = items(run_bot(owner=OWNER))
    unscoped = items(run_bot(owner=None))

    assert list(scoped) == [f"cash-drag:{OWNER}:idle-cash"]
    assert {row["owner"] for row in scoped.values()} == {OWNER}
    assert {f"cash-drag:{OWNER}:idle-cash", f"cash-drag:{other}:idle-cash"} <= set(unscoped)
