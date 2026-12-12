"""Bots page API (#10477): list, detail, history, Run now, settings and permissions."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import backend.routes._admin as admin_gate
import backend.routes.bots as bots_route
from backend.agent import trading_agent
from backend.auth import get_active_user
from backend.bots import registry, runner, runs
from backend.bots.registry import BotRunContext, BotSettings, RunResult, Schedule
from backend.bots.run_records import RegistryRunRecordSource
from backend.common.errors import PermissionDeniedError

ADMIN = "admin@example.com"
USER = "viewer@example.com"


class _Bot:
    id = "trading-agent"
    name = "Trading agent signals"
    description = "test"
    kind = "rules"
    scope = "system"
    default_schedule = Schedule(hour=1)
    timeout_minutes = 10

    def __init__(self):
        real = registry.get_bot("trading-agent")
        self._real = real
        self.settings_model = real.settings_model
        self.calls = 0

    def default_settings(self):
        return self._real.default_settings()

    def run(self, context: BotRunContext, settings: BotSettings) -> RunResult:
        self.calls += 1
        cfg = trading_agent.load_strategy_config()
        return RunResult(status="ok", summary=f"rsi_buy={cfg.rsi_buy}")


@pytest.fixture
def fake_trading_bot():
    real = registry.get_bot("trading-agent")
    bot = _Bot()
    registry.register_bot(bot, replace=True)
    yield bot
    registry.register_bot(real, replace=True)


def _client(monkeypatch, *, identity=None, disable_auth=True, app_env="local") -> TestClient:
    monkeypatch.setattr(bots_route.config, "disable_auth", disable_auth)
    monkeypatch.setattr(bots_route.config, "allowed_emails", [ADMIN])
    monkeypatch.setattr(bots_route.config, "app_env", app_env)
    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    app = FastAPI()
    app.include_router(bots_route.router)
    app.dependency_overrides[get_active_user] = lambda: identity
    return TestClient(app)


def test_list_shows_existing_jobs_with_never_run(monkeypatch):
    resp = _client(monkeypatch).get("/bots")
    assert resp.status_code == 200
    by_id = {b["id"]: b for b in resp.json()}
    assert {"trading-agent", "price-refresh", "dividend-refresh", "pension-report"} <= set(by_id)
    assert by_id["price-refresh"]["last_run"] is None
    assert by_id["price-refresh"]["schedule"] == "Daily at 00:00 UTC"
    assert by_id["price-refresh"]["next_run"] is not None


def test_detail_includes_settings_and_schema(monkeypatch):
    body = _client(monkeypatch).get("/bots/trading-agent").json()
    assert body["settings"]["rsi_window"] == 14
    assert "rsi_buy" in body["settings_schema"]["properties"]
    assert "require_pro_checks" not in body["settings"]
    assert body["can_manage"] is True


def test_unknown_bot_404(monkeypatch):
    assert _client(monkeypatch).get("/bots/nope").status_code == 404


def test_run_now_records_run(monkeypatch, fake_trading_bot):
    client = _client(monkeypatch)
    resp = client.post("/bots/trading-agent/run")
    assert resp.status_code == 202
    run_id = resp.json()["id"]
    # TestClient runs background tasks before returning.
    history = client.get("/bots/trading-agent/runs").json()
    assert history[0]["id"] == run_id
    assert history[0]["status"] == "ok"
    assert history[0]["trigger"] == "manual"
    assert client.get(f"/bots/trading-agent/runs/{run_id}").json()["status"] == "ok"
    assert fake_trading_bot.calls == 1


def test_second_run_rejected_while_running(monkeypatch, fake_trading_bot):
    client = _client(monkeypatch)
    # Hold the first run in "running" by not executing its background task.
    monkeypatch.setattr(bots_route.runner, "dispatch_run", lambda record, tasks: record)
    assert client.post("/bots/trading-agent/run").status_code == 202
    second = client.post("/bots/trading-agent/run")
    assert second.status_code == 409
    assert fake_trading_bot.calls == 0


def test_out_of_range_setting_returns_422(monkeypatch):
    resp = _client(monkeypatch).put("/bots/trading-agent/settings", json={"rsi_buy": 150})
    assert resp.status_code == 422


def test_unknown_setting_key_returns_422(monkeypatch):
    resp = _client(monkeypatch).put("/bots/trading-agent/settings", json={"telegram_bot_token": "x"})
    assert resp.status_code == 422


def test_valid_setting_saved_audited_and_used_by_next_run(monkeypatch, fake_trading_bot):
    audited = []
    monkeypatch.setattr("backend.data_quality.audit.append_audit", lambda **kw: audited.append(kw))
    client = _client(monkeypatch)
    resp = client.put("/bots/trading-agent/settings", json={"rsi_buy": 22})
    assert resp.status_code == 200
    assert resp.json()["settings"]["rsi_buy"] == 22
    assert audited and audited[0]["entity"] == {"bot_id": "trading-agent"}

    client.post("/bots/trading-agent/run")
    assert client.get("/bots/trading-agent/runs").json()[0]["summary"] == "rsi_buy=22.0"


def test_non_admin_gets_403_on_run_and_settings(monkeypatch):
    client = _client(monkeypatch, identity=USER, disable_auth=False)
    assert client.post("/bots/trading-agent/run").status_code == 403
    assert client.put("/bots/trading-agent/settings", json={"enabled": False}).status_code == 403
    assert client.get("/bots/trading-agent").json()["can_manage"] is False


def test_admin_allowed_when_auth_enabled(monkeypatch, fake_trading_bot):
    client = _client(monkeypatch, identity=ADMIN, disable_auth=False)
    assert client.post("/bots/trading-agent/run").status_code == 202


def test_aws_with_auth_disabled_still_requires_admin(monkeypatch):
    """The Lambda runs with disable_auth (API Gateway authenticates); that must not open the gate."""
    client = _client(monkeypatch, identity=USER, disable_auth=True, app_env="aws")
    assert client.post("/bots/trading-agent/run").status_code == 403
    assert client.put("/bots/trading-agent/settings", json={"enabled": False}).status_code == 403
    assert client.get("/bots/trading-agent").json()["can_manage"] is False


def test_aws_admin_on_allowlist_can_manage(monkeypatch, fake_trading_bot):
    monkeypatch.setattr(bots_route.runner, "dispatch_run", lambda record, tasks: record)
    client = _client(monkeypatch, identity=ADMIN, disable_auth=True, app_env="aws")
    assert client.post("/bots/trading-agent/run").status_code == 202


def test_admin_emails_takes_precedence_over_allowed_emails(monkeypatch):
    client = _client(monkeypatch, identity=ADMIN, disable_auth=True, app_env="aws")
    monkeypatch.setenv("ADMIN_EMAILS", "someone-else@example.com")
    assert client.post("/bots/trading-agent/run").status_code == 403


def test_no_allowlist_denies_everyone_off_local(monkeypatch):
    client = _client(monkeypatch, identity=ADMIN, disable_auth=True, app_env="aws")
    monkeypatch.setattr(bots_route.config, "allowed_emails", [])
    assert client.post("/bots/trading-agent/run").status_code == 403


def test_demo_request_cannot_manage(monkeypatch):
    monkeypatch.setattr(admin_gate, "is_demo_request", lambda: True)
    client = _client(monkeypatch)
    assert client.post("/bots/trading-agent/run").status_code == 403


def test_owner_scoped_runs_filtered_by_owner_access(monkeypatch):
    now = datetime.now(timezone.utc)
    for rid, owner in (("mine", "viewer"), ("theirs", "other"), ("system", None)):
        runs.save_run(
            runs.RunRecord(id=rid, bot_id="price-refresh", trigger="manual", status="ok", started_at=now, owner=owner)
        )

    def fake_access(identity, owner, accounts_root=None):
        if owner != "viewer":
            raise PermissionDeniedError("no")

    monkeypatch.setattr(bots_route, "ensure_owner_access", fake_access)
    client = _client(monkeypatch, identity=USER, disable_auth=False)
    ids = {r["id"] for r in client.get("/bots/price-refresh/runs").json()}
    assert ids == {"mine", "system"}
    assert client.get("/bots/price-refresh/runs/theirs").status_code == 404


def test_digest_items_about_other_owners_are_hidden(monkeypatch):
    """A run over every owner is visible to all, but each owner's digest items only to that owner (#10502).

    System-wide items (owner None) go to admins only, as in GET /bots/digest.
    """

    from backend.bots.digest_models import Severity
    from backend.bots.run_records import digest_item

    now = datetime.now(timezone.utc)
    items = [
        digest_item("decision-journal", "unlogged", now, owner=owner, severity=Severity.LOW, title=f"t {owner}")
        for owner in ("viewer", "other", None)
    ]
    report = {"owners": 2, "digest_items": [*items, "malformed"]}
    runs.save_run(
        runs.RunRecord(
            id="all", bot_id="decision-journal", trigger="manual", status="ok", started_at=now, report=report
        )
    )

    def fake_access(identity, owner, accounts_root=None):
        if owner != "viewer":
            raise PermissionDeniedError("no")

    monkeypatch.setattr(bots_route, "ensure_owner_access", fake_access)
    monkeypatch.setattr(bots_route, "is_admin", lambda identity: False)
    client = _client(monkeypatch, identity=USER, disable_auth=False)

    def owners(run):
        return [i["owner"] for i in run["report"]["digest_items"]]

    [listed] = client.get("/bots/decision-journal/runs").json()
    assert owners(listed) == ["viewer"]
    assert listed["report"]["owners"] == 2
    assert owners(client.get("/bots/decision-journal/runs/all").json()) == ["viewer"]
    summary = next(b for b in client.get("/bots").json() if b["id"] == "decision-journal")
    assert owners(summary["last_run"]) == ["viewer"]

    # An admin also sees the system-wide item.
    monkeypatch.setattr(bots_route, "is_admin", lambda identity: True)
    [listed] = client.get("/bots/decision-journal/runs").json()
    assert owners(listed) == ["viewer", None]
    # The stored record is unchanged.
    assert len(runs.get_run("decision-journal", "all").report["digest_items"]) == 4


def test_local_list_marks_unscheduled_bots(monkeypatch):
    """#10925: locally only local_bot_schedule bots get a Next run (default: price/dividend refresh)."""

    monkeypatch.setattr(bots_route.config, "local_bot_schedule", None)
    by_id = {b["id"]: b for b in _client(monkeypatch).get("/bots").json()}
    for bot_id in ("price-refresh", "dividend-refresh"):
        assert by_id[bot_id]["scheduled_here"] is True
        assert by_id[bot_id]["next_run"] is not None
    for bot_id in ("trading-agent", "pension-report", "trend-watch", "data-steward"):
        assert by_id[bot_id]["scheduled_here"] is False
        assert by_id[bot_id]["next_run"] is None
        assert by_id[bot_id]["schedule"] is not None  # still shows the AWS schedule


def test_local_opt_in_schedules_trading_agent(monkeypatch):
    monkeypatch.setattr(bots_route.config, "local_bot_schedule", ["trading-agent"])
    by_id = {b["id"]: b for b in _client(monkeypatch).get("/bots").json()}
    assert by_id["trading-agent"]["scheduled_here"] is True
    assert by_id["price-refresh"]["scheduled_here"] is False


def test_aws_schedules_every_scheduled_bot(monkeypatch):
    monkeypatch.setattr(bots_route.config, "local_bot_schedule", [])
    by_id = {b["id"]: b for b in _client(monkeypatch, app_env="aws").get("/bots").json()}
    assert by_id["trading-agent"]["scheduled_here"] is True
    assert by_id["trading-agent"]["next_run"] is not None


def test_overdue_scheduled_bot_is_flagged(monkeypatch):
    monkeypatch.setattr(bots_route.config, "local_bot_schedule", None)
    old = datetime.now(timezone.utc) - timedelta(days=5)
    for bot_id in ("price-refresh", "trading-agent"):
        runs.save_run(runs.RunRecord(id=f"old-{bot_id}", bot_id=bot_id, trigger="manual", status="ok", started_at=old))
    by_id = {b["id"]: b for b in _client(monkeypatch).get("/bots").json()}
    assert by_id["price-refresh"]["overdue"] is True
    assert by_id["trading-agent"]["overdue"] is False  # not scheduled on this server


def _page_run(owner="alex"):
    result = RunResult(status="ok", summary="1 report written")
    return runner.record_page_run(
        "trading-agent", result, owner=owner, actor=USER, started_at=datetime.now(timezone.utc)
    )


def test_page_run_is_only_visible_to_that_owner(monkeypatch, fake_trading_bot):
    _page_run()
    client = _client(monkeypatch, identity=USER, disable_auth=False)

    def deny(identity, owner, accounts_root=None):
        raise PermissionDeniedError("no")

    monkeypatch.setattr(bots_route, "ensure_owner_access", deny)
    assert client.get("/bots/trading-agent").json()["last_run"] is None
    assert client.get("/bots/trading-agent/runs").json() == []

    monkeypatch.setattr(bots_route, "ensure_owner_access", lambda *args: None)
    assert client.get("/bots/trading-agent").json()["last_run"]["owner"] == "alex"


def test_page_run_does_not_release_run_now_or_replace_the_digest_run(monkeypatch, fake_trading_bot):
    job = runner.start_run("trading-agent")
    _page_run()
    resp = _client(monkeypatch).post("/bots/trading-agent/run")
    assert resp.status_code == 409
    assert resp.json()["detail"]["run_id"] == job.id

    runs.save_run(job.model_copy(update={"status": "ok", "summary": "job run"}))
    assert RegistryRunRecordSource().latest_run("trading-agent").summary == "job run"


def test_page_run_does_not_hide_an_overdue_schedule(fake_trading_bot):
    old = datetime.now(timezone.utc) - timedelta(days=30)
    runs.save_run(runs.RunRecord(id="old", bot_id="trading-agent", trigger="schedule", status="ok", started_at=old))
    _page_run()
    settings = fake_trading_bot.settings_model(**fake_trading_bot.default_settings())
    assert runner.is_overdue(fake_trading_bot.default_schedule, settings, runs.list_runs("trading-agent"))


@pytest.fixture
def stored_outputs(tmp_path, monkeypatch):
    """Readiness reports and generated interest rows for two owners, and no run records (#12050)."""

    from backend.common import accounts_store, investment_plan
    from backend.interest.accrual import GENERATED_FLAG
    from backend.retirement import history

    monkeypatch.setenv(history.STORE_ENV, str(tmp_path / "readiness"))
    monkeypatch.setattr(investment_plan, "plan_owners", lambda data_root: ["alex", "sam"])
    store = accounts_store.LocalAccountsStore(root=tmp_path / "accounts")
    monkeypatch.setattr(accounts_store, "resolve_store_without_request", lambda: store)
    for owner, day in (("alex", "2026-01-05"), ("sam", "2026-02-06")):
        history.save_run(owner, {"run_date": day})
        store.ensure_owner(owner)
        with store.edit_document(owner, "isa.json", default={}) as document:
            document["holdings"] = []
        with store.edit_document(owner, "isa_transactions.json", default={}) as ledger:
            ledger["transactions"] = [
                {"date": day, "type": "INTEREST", GENERATED_FLAG: True},
                {"date": "2026-03-01", "type": "INTEREST"},  # real interest: not the bot's output
                {"date": None, "type": "INTEREST", GENERATED_FLAG: True},
            ]


@pytest.mark.parametrize("bot_id", ["retirement-readiness", "interest-generator"])
def test_last_run_falls_back_to_dated_stored_output(monkeypatch, stored_outputs, bot_id):
    last_run = _client(monkeypatch).get(f"/bots/{bot_id}").json()["last_run"]
    assert last_run["from_stored_output"] is True
    assert last_run["started_at"].startswith("2026-02-06")
    assert runs.list_runs(bot_id) == []  # nothing is written


@pytest.mark.parametrize("bot_id", ["retirement-readiness", "interest-generator"])
def test_stored_output_fallback_follows_owner_access(monkeypatch, stored_outputs, bot_id):
    def only_alex(identity, owner, accounts_root=None):
        if owner != "alex":
            raise PermissionDeniedError("no")

    monkeypatch.setattr(bots_route, "ensure_owner_access", only_alex)
    client = _client(monkeypatch, identity=USER, disable_auth=False)
    last_run = client.get(f"/bots/{bot_id}").json()["last_run"]
    assert last_run["owner"] == "alex"
    assert last_run["started_at"].startswith("2026-01-05")


def test_recorded_run_wins_over_stored_output(monkeypatch, stored_outputs):
    now = datetime.now(timezone.utc)
    runs.save_run(
        runs.RunRecord(id="real", bot_id="interest-generator", trigger="manual", status="skipped", started_at=now)
    )
    last_run = _client(monkeypatch).get("/bots/interest-generator").json()["last_run"]
    assert (last_run["id"], last_run["from_stored_output"]) == ("real", False)


def test_unreadable_stored_output_does_not_break_the_list(monkeypatch, stored_outputs, caplog):
    from backend.retirement import history

    def broken(owner):
        raise OSError("unreadable")

    monkeypatch.setattr(history, "latest_run", broken)
    by_id = {b["id"]: b for b in _client(monkeypatch).get("/bots").json()}
    assert by_id["retirement-readiness"]["last_run"] is None
    assert "Could not read stored output of retirement-readiness" in caplog.text


def test_undated_stored_output_is_ignored(monkeypatch, stored_outputs):
    from backend.retirement import history

    monkeypatch.setattr(history, "latest_run", lambda owner: {"run_date": None})
    assert _client(monkeypatch).get("/bots/retirement-readiness").json()["last_run"] is None


def test_summary_exposes_lock_expiry_of_the_running_record(monkeypatch, fake_trading_bot):
    client = _client(monkeypatch)
    monkeypatch.setattr(bots_route.runner, "dispatch_run", lambda record, tasks: record)
    assert client.get("/bots").json()[0]["lock_expires_at"] is None
    assert client.post("/bots/trading-agent/run").status_code == 202
    row = next(b for b in client.get("/bots").json() if b["id"] == "trading-agent")
    started = datetime.fromisoformat(row["last_run"]["started_at"])
    expires = datetime.fromisoformat(row["lock_expires_at"])
    assert expires - started == timedelta(minutes=fake_trading_bot.timeout_minutes)
    assert row["running"] is True
