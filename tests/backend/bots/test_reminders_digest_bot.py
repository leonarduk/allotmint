"""The ``bots-digest`` bot adapter and its local scheduling (#11864). Synthetic data only."""

from __future__ import annotations

import importlib

from backend.bots import adapters, local_scheduler
from backend.bots.registry import BotRunContext, BotSettings, get_bot
from backend.config import Config


def _context() -> BotRunContext:
    from datetime import datetime, timezone

    return BotRunContext(run_id="r1", bot_id="bots-digest", trigger="schedule", started_at=datetime.now(timezone.utc))


def _run(monkeypatch, outcome):
    module = importlib.import_module("backend.lambda_api.bots_digest")
    if isinstance(outcome, Exception):

        def boom(event):
            raise outcome

        monkeypatch.setattr(module, "run_digest", boom)
    else:
        monkeypatch.setattr(module, "run_digest", lambda event: outcome)
    return get_bot("bots-digest").run(_context(), BotSettings())


def test_registered_and_not_scheduled_locally_by_default():
    bot = get_bot("bots-digest")
    assert bot.scope == "system"
    assert "bots-digest" not in local_scheduler.DEFAULT_LOCAL_BOTS
    assert "bots-digest" not in local_scheduler.local_bot_ids(Config(app_env="local"))
    cfg = Config(app_env="local", local_bot_schedule=["bots-digest"])
    assert [b.id for b in local_scheduler.scheduled_bots(cfg)] == ["bots-digest"]


def test_send_hour_from_env(monkeypatch):
    monkeypatch.setenv("BOTS_DIGEST_SEND_HOUR", "18")
    assert get_bot("bots-digest").default_schedule.hour == 18
    monkeypatch.setenv("BOTS_DIGEST_SEND_HOUR", "99")
    assert get_bot("bots-digest").default_schedule.hour == 7


def test_run_reports_counts_only(monkeypatch):
    result = _run(monkeypatch, {"owners": 2, "emailed": 1, "errors": []})
    assert result.status == "ok"
    assert set(result.report) == {"owners", "emailed", "failed", "transport"}


def test_run_with_owner_failures_is_partial(monkeypatch):
    result = _run(monkeypatch, {"owners": 1, "emailed": 0, "errors": ["bob: RuntimeError"]})
    assert result.status == "partial" and result.report["failed"] == 1


def test_run_never_raises(monkeypatch):
    result = _run(monkeypatch, RuntimeError("secret@example.invalid"))
    assert result.status == "failed" and result.error == "RuntimeError"
    assert "secret" not in result.summary


def test_adapters_module_exposes_bot():
    assert adapters.RemindersDigestBot.id == "bots-digest"
