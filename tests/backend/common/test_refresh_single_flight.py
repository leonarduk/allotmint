"""One price refresh at a time, and the narrow manual refresh (#11952)."""

from __future__ import annotations

import io
import json
import sys
import threading
import time
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import config as config_module
from backend.app import create_app
from backend.common import portfolio_utils, prices
from backend.common import refresh_single_flight as flight
from backend.common.portfolio_utils import DATA_BUCKET_ENV
from backend.routes import portfolio as portfolio_routes


def _in_thread(target):
    outcome: dict = {}

    def _run():
        try:
            outcome["result"] = target()
        except Exception as exc:
            outcome["error"] = exc

    thread = threading.Thread(target=_run, daemon=True)
    thread.start()
    return thread, outcome


class _Job:
    """A refresh body that blocks until released."""

    def __init__(self, result=None, error=None):
        self.started = threading.Event()
        self.release = threading.Event()
        self.calls = 0
        self.result = result or {"timestamp": "t1"}
        self.error = error

    def __call__(self):
        self.calls += 1
        self.started.set()
        assert self.release.wait(5)
        if self.error:
            raise self.error
        return self.result


@pytest.mark.parametrize(("running", "asked"), [(False, False), (True, False), (True, True)])
def test_covered_request_joins_the_running_refresh(running, asked):
    job = _Job()
    first, first_out = _in_thread(lambda: flight.run_exclusive(running, job))
    assert job.started.wait(5)

    run, owner = flight.begin(asked)
    assert owner is False
    job.release.set()

    assert run.wait() == {"timestamp": "t1"}
    first.join(5)
    assert first_out["result"] == {"timestamp": "t1"}
    assert job.calls == 1


def test_full_refresh_waits_for_a_narrow_one_then_runs():
    narrow, full = _Job(), _Job(result={"timestamp": "full"})
    first, _ = _in_thread(lambda: flight.run_exclusive(False, narrow))
    assert narrow.started.wait(5)
    second, second_out = _in_thread(lambda: flight.run_exclusive(True, full))

    time.sleep(0.05)
    assert not full.started.is_set()
    narrow.release.set()
    assert full.started.wait(5)
    full.release.set()
    first.join(5)
    second.join(5)
    assert second_out["result"] == {"timestamp": "full"}


def test_failure_reaches_joiners_and_frees_the_slot():
    job = _Job(error=RuntimeError("boom"))
    first, first_out = _in_thread(lambda: flight.run_exclusive(False, job))
    assert job.started.wait(5)
    run, _ = flight.begin(False)
    succeeded: list = []
    run.when_succeeded(lambda: succeeded.append(True))
    job.release.set()

    with pytest.raises(RuntimeError, match="boom"):
        run.wait()
    first.join(5)
    assert isinstance(first_out["error"], RuntimeError)
    assert run.state == "failed"
    assert succeeded == []
    assert flight.run_exclusive(False, lambda: {"timestamp": "next"}) == {"timestamp": "next"}


# ── narrow refresh keeps every other saved price ──


def _entry(price: float, day: str) -> dict:
    return {"last_price": price, "price_currency": "GBP", "last_price_date": day, "is_stale": False}


@pytest.fixture
def narrow_refresh(tmp_path: Path, monkeypatch):
    path = tmp_path / "latest_prices.json"
    monkeypatch.setattr(prices.config, "prices_json", path, raising=False)
    monkeypatch.setattr(prices.config, "app_env", "local", raising=False)
    monkeypatch.setattr(prices, "list_all_unique_tickers", lambda: ["HELD.L"])
    monkeypatch.setattr(prices.price_triggers, "watched_tickers", lambda: ["WATCH.L"])
    monkeypatch.setattr(prices, "extra_refresh_tickers", lambda: ["EXTRA.L"])
    monkeypatch.setattr(prices, "get_price_snapshot", lambda tickers: {t: _entry(2.0, "2026-01-02") for t in tickers})
    for name in ("_refresh_reference_data", "log_large_move_suspects", "refresh_snapshot_in_memory"):
        monkeypatch.setattr(prices, name, lambda *_: None)
    for name in ("check_price_alerts", "check_peak_drop_alerts", "check_portfolio_drawdown_alerts"):
        monkeypatch.setattr(prices, name, lambda: None)
    monkeypatch.setattr(prices.price_triggers, "evaluate", lambda *_: [])
    monkeypatch.setattr(portfolio_utils, "_PRICE_SNAPSHOT", {})
    return path


def test_narrow_refresh_prices_held_and_watched_only(narrow_refresh):
    extra = _entry(1.0, "2026-01-01")
    narrow_refresh.write_text(json.dumps({"EXTRA.L": extra, "HELD.L": _entry(1.0, "2026-01-01")}))

    result = prices.refresh_prices(include_extra=False)

    assert result["tickers"] == ["HELD.L", "WATCH.L"]
    saved = json.loads(narrow_refresh.read_text())
    assert saved["EXTRA.L"] == extra
    assert saved["HELD.L"]["last_price"] == 2.0


def test_default_refresh_still_covers_the_extra_list(narrow_refresh):
    assert prices.refresh_prices()["tickers"] == ["EXTRA.L", "HELD.L", "WATCH.L"]


class _FakeS3:
    def __init__(self, shared: dict | None):
        self.shared = shared
        self.puts: list = []

    def get_object(self, **_):
        if self.shared is None:
            raise RuntimeError("S3 unavailable")
        return {"Body": io.BytesIO(json.dumps(self.shared).encode())}

    def put_object(self, **kwargs):
        self.puts.append(json.loads(kwargs["Body"]))


def _use_s3(monkeypatch, shared: dict | None) -> _FakeS3:
    s3 = _FakeS3(shared)
    monkeypatch.setattr(prices.config, "app_env", "aws", raising=False)
    monkeypatch.setenv(DATA_BUCKET_ENV, "test-bucket")
    monkeypatch.setitem(sys.modules, "boto3", types.SimpleNamespace(client=lambda _: s3))
    return s3


def test_narrow_refresh_in_a_fresh_container_keeps_s3_prices(narrow_refresh, monkeypatch):
    extra = _entry(5.0, "2026-01-01")
    s3 = _use_s3(monkeypatch, {"EXTRA.L": extra})

    prices.refresh_prices(include_extra=False)

    assert s3.puts[0]["EXTRA.L"] == extra
    assert s3.puts[0]["HELD.L"]["last_price"] == 2.0


def test_narrow_refresh_does_not_upload_over_an_unreadable_snapshot(narrow_refresh, monkeypatch):
    s3 = _use_s3(monkeypatch, None)

    prices.refresh_prices(include_extra=False)

    assert s3.puts == []


# ── routes ──


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config_module.config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config_module.config, "disable_auth", True)
    monkeypatch.setattr(portfolio_utils, "refresh_snapshot_async", lambda *a, **k: None)
    monkeypatch.delenv("AWS_LAMBDA_FUNCTION_NAME", raising=False)
    with TestClient(create_app()) as test_client:
        yield test_client


def _poll(client: TestClient, run_id: str) -> dict:
    return client.get("/prices/refresh/progress", params={"run_id": run_id}).json()["run"]


def test_background_refresh_returns_at_once_and_a_second_request_joins(client, monkeypatch):
    job = _Job()
    monkeypatch.setattr(prices, "run_price_refresh", lambda include_extra: job())
    invalidated = threading.Event()
    monkeypatch.setattr(portfolio_routes, "invalidate_group_portfolios", invalidated.set)

    first = client.post("/prices/refresh?wait=false").json()
    assert job.started.wait(5)
    second = client.post("/prices/refresh?wait=false").json()

    assert first["status"] == second["status"] == "running"
    assert (first["joined"], second["joined"]) == (False, True)
    assert second["run_id"] == first["run_id"]
    assert _poll(client, first["run_id"])["state"] == "running"

    job.release.set()
    assert flight.get_run(first["run_id"]).done.wait(5)
    assert _poll(client, first["run_id"]) == {"state": "ok", "timestamp": "t1"}
    assert invalidated.is_set()
    assert job.calls == 1


def test_progress_reports_a_failed_run_and_an_unknown_one(client, monkeypatch):
    job = _Job(error=RuntimeError("boom"))
    job.release.set()
    monkeypatch.setattr(prices, "run_price_refresh", lambda include_extra: job())

    run_id = client.post("/prices/refresh?wait=false").json()["run_id"]
    assert flight.get_run(run_id).done.wait(5)

    assert _poll(client, run_id)["state"] == "failed"
    assert _poll(client, "nope")["state"] == "unknown"


def test_a_thread_that_cannot_start_does_not_hold_the_slot(monkeypatch):
    def _no_thread(**_):
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(portfolio_routes, "threading", types.SimpleNamespace(Thread=_no_thread))

    with pytest.raises(RuntimeError, match="new thread"):
        portfolio_routes._start_background_refresh()

    assert flight.run_exclusive(False, lambda: {"timestamp": "next"}) == {"timestamp": "next"}


def test_lambda_ignores_wait_false(client, monkeypatch):
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "backend")
    monkeypatch.setattr(prices, "run_price_refresh", lambda include_extra: {"timestamp": "now"})

    assert client.post("/prices/refresh?wait=false").json() == {"status": "ok", "timestamp": "now"}
