"""GET /bots/digest/{owner}/... (#10485). Synthetic data only."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.bots import digest_store
from backend.bots.digest_models import Digest, DigestEntry, DigestItem, Severity
from backend.common.errors import OwnerNotFoundError, PermissionDeniedError
from backend.config import config
from backend.routes import bots_digest as route

NOW = datetime(2026, 10, 12, 7, 0, tzinfo=timezone.utc)


def _entry(key, owner="alex", status="new"):
    return DigestEntry(
        id=key,
        bot="cash",
        owner=owner,
        severity=Severity.HIGH,
        title=f"{key} title",
        created=NOW,
        dedupe_key=key,
        status=status,
    )


@pytest.fixture()
def data_root(monkeypatch, tmp_path):
    accounts = tmp_path / "accounts"
    for owner in ("alex", "bob"):
        (accounts / owner).mkdir(parents=True)
        (accounts / owner / "person.json").write_text(json.dumps({"owner": owner}))
    monkeypatch.setenv("BOTS_DIGESTS_URI", str(tmp_path / "digests"))
    monkeypatch.setenv("BOTS_DIGEST_SETTINGS_URI", f"file://{tmp_path / 'settings.json'}")
    return tmp_path


def _client(data_root):
    app = FastAPI()
    app.include_router(route.router)
    app.state.accounts_root = data_root / "accounts"
    return TestClient(app)


def _save(owner="alex", day=0, items=None):
    digest = Digest(
        owner=owner,
        generated_at=NOW + timedelta(days=day),
        opener="1 item needs you.",
        items=items if items is not None else [_entry(f"{owner}:k{day}", owner=owner)],
    )
    digest_store.save_digest(digest)
    return digest


def test_latest_returns_stored_digest(data_root):
    _save(day=0)
    _save(day=7)
    body = _client(data_root).get("/bots/digest/alex/latest").json()
    assert body["owner"] == "alex"
    assert [i["dedupe_key"] for i in body["items"]] == ["alex:k7"]
    assert body["needs_owner"] is True
    assert "open_keys" not in body


def test_latest_404_when_no_digest_yet(data_root):
    resp = _client(data_root).get("/bots/digest/alex/latest")
    assert resp.status_code == 404


def test_history_newest_first_and_limited(data_root):
    for day in (0, 7, 14):
        _save(day=day)
    body = _client(data_root).get("/bots/digest/alex/history?limit=2").json()
    assert [d["generated_at"][:10] for d in body["digests"]] == ["2026-10-26", "2026-10-19"]


def test_unknown_owner(data_root):
    with pytest.raises(OwnerNotFoundError):
        _client(data_root).get("/bots/digest/nobody/latest")


@pytest.fixture()
def auth_on(monkeypatch):
    from backend.common import authz

    monkeypatch.setattr(authz.config, "disable_auth", False, raising=False)
    monkeypatch.setattr(config, "allowed_emails", ["admin@example.com"], raising=False)


def _as(client, identity):
    from backend.auth import get_current_user

    client.app.dependency_overrides[get_current_user] = lambda: identity
    return client


def test_other_owner_cannot_read_digest(data_root, auth_on):
    _save()
    client = _as(_client(data_root), "bob")
    with pytest.raises(PermissionDeniedError):
        client.get("/bots/digest/alex/latest")
    with pytest.raises(PermissionDeniedError):
        client.get("/bots/digest/alex/history")
    with pytest.raises(PermissionDeniedError):
        client.get("/bots/digest/alex/preview")
    assert _as(client, "alex").get("/bots/digest/alex/latest").status_code == 200


def test_system_items_hidden_from_non_admins(data_root, auth_on):
    digest = _save(items=[_entry("alex:own"), _entry("steward:system", owner=None)])
    digest.resolved = [_entry("alex:gone", status="resolved"), _entry("steward:gone", owner=None, status="resolved")]
    digest_store.save_digest(digest)
    client = _as(_client(data_root), "alex")
    body = client.get("/bots/digest/alex/latest").json()
    assert [i["dedupe_key"] for i in body["items"]] == ["alex:own"]
    assert [i["dedupe_key"] for i in body["resolved"]] == ["alex:gone"]
    history = client.get("/bots/digest/alex/history").json()["digests"][0]
    assert [i["dedupe_key"] for i in history["resolved"]] == ["alex:gone"]
    assert route.is_admin("admin@example.com") is True
    assert route.is_admin("alex") is False


def test_preview_composes_from_registry_runs_without_writing(data_root):
    from backend.bots import runs

    items = [
        DigestItem(
            id="t3",
            bot="pension-report",
            owner="alex",
            severity=Severity.MEDIUM,
            title="Tranche 3 due Monday",
            created=NOW,
            dedupe_key="cash:t3",
        ),
        DigestItem(id="b1", bot="pension-report", owner="bob", title="Bob's item", created=NOW, dedupe_key="cash:b1"),
    ]
    runs.save_run(
        runs.RunRecord(
            id="r1",
            bot_id="pension-report",
            trigger="schedule",
            status="ok",
            started_at=NOW,
            report={"digest_items": [i.model_dump(mode="json") for i in items]},
        )
    )

    body = _client(data_root).get("/bots/digest/alex/preview").json()
    assert [i["dedupe_key"] for i in body["items"]] == ["cash:t3"]
    states = {b["bot"]: b["state"] for b in body["bots"]}
    assert states["pension-report"] == "ok"
    assert states["price-refresh"] == "not_run_yet"
    assert not (data_root / "digests").exists()


def test_is_admin_checks_emails_on_lambda_despite_disable_auth(monkeypatch):
    # The deployed Lambda: DISABLE_AUTH is always set (API Gateway signs in).
    monkeypatch.setattr(route.config, "disable_auth", True, raising=False)
    monkeypatch.setattr(route.config, "app_env", "aws", raising=False)
    monkeypatch.setattr(route.config, "allowed_emails", ["admin@example.com"], raising=False)
    monkeypatch.setattr(route, "is_demo_request", lambda: False)
    assert route.is_admin("Admin@Example.com") is True
    assert route.is_admin("alex@example.com") is False
    assert route.is_admin(None) is False


def test_is_admin_local_without_sign_in_and_never_for_demo(monkeypatch):
    monkeypatch.setattr(route.config, "disable_auth", True, raising=False)
    monkeypatch.setattr(route.config, "app_env", "local", raising=False)
    monkeypatch.setattr(route, "is_demo_request", lambda: False)
    assert route.is_admin(None) is True
    monkeypatch.setattr(route, "is_demo_request", lambda: True)
    assert route.is_admin(None) is False


def test_system_items_hidden_from_non_admins_on_lambda(data_root, monkeypatch):
    # The deployed Lambda: DISABLE_AUTH is always set (API Gateway signs in).
    from backend.common import authz

    monkeypatch.setattr(authz.config, "disable_auth", True, raising=False)
    monkeypatch.setattr(route.config, "app_env", "aws", raising=False)
    monkeypatch.setattr(route.config, "allowed_emails", ["admin@example.com"], raising=False)
    monkeypatch.setattr(route, "is_demo_request", lambda: False)
    _save(items=[_entry("alex:own"), _entry("steward:system", owner=None)])

    body = _as(_client(data_root), "alex").get("/bots/digest/alex/latest").json()
    assert [i["dedupe_key"] for i in body["items"]] == ["alex:own"]

    body = _as(_client(data_root), "admin@example.com").get("/bots/digest/alex/latest").json()
    assert [i["dedupe_key"] for i in body["items"]] == ["alex:own", "steward:system"]


# ───────────── per-owner digest settings (#10502) ─────────────


def test_settings_default_until_saved(data_root):
    body = _client(data_root).get("/bots/digest/alex/settings").json()
    assert body == route.DigestSettings().model_dump(mode="json")


def test_put_settings_merges_and_keeps_other_owners(data_root):
    client = _client(data_root)
    client.put("/bots/digest/bob/settings", json={"period": "monthly"})

    resp = client.put(
        "/bots/digest/alex/settings",
        json={"include_balances": True, "alert_immediately_for": {"pension-report": ["high"]}},
    )

    assert resp.status_code == 200
    assert resp.json()["include_balances"] is True
    assert resp.json()["period"] == "weekly"  # untouched fields keep their value
    client.put("/bots/digest/alex/settings", json={"per_bot_cap": 3})
    alex = client.get("/bots/digest/alex/settings").json()
    assert (alex["per_bot_cap"], alex["include_balances"]) == (3, True)
    assert alex["alert_immediately_for"] == {"pension-report": ["high"]}
    assert client.get("/bots/digest/bob/settings").json()["period"] == "monthly"
    # The digest itself reads what was saved.
    assert route.load_settings("alex").per_bot_cap == 3


@pytest.mark.parametrize(
    "values, loc",
    [
        ({"colour": "blue"}, ["colour"]),
        ({"alert_immediately_for": {"no-such-bot": ["high"]}}, ["alert_immediately_for", "no-such-bot"]),
        ({"alert_immediately_for": {"pension-report": ["urgent"]}}, ["alert_immediately_for", "pension-report", 0]),
        ({"per_bot_cap": 0}, ["per_bot_cap"]),
        ({"period": "hourly"}, ["period"]),
        ({"send_weekday": 7}, ["send_weekday"]),
        ({"send_day": 29}, ["send_day"]),
    ],
)
def test_put_settings_rejects_bad_values_without_saving(data_root, values, loc):
    resp = _client(data_root).put("/bots/digest/alex/settings", json=values)

    assert resp.status_code == 422
    assert loc in [err["loc"] for err in resp.json()["detail"]]
    assert not (data_root / "settings.json").exists()


def test_put_settings_persists_send_day_fields(data_root):
    client = _client(data_root)
    resp = client.put("/bots/digest/alex/settings", json={"period": "daily", "send_weekday": 3, "send_day": 15})
    assert resp.status_code == 200
    saved = route.load_settings("alex")
    assert (saved.period, saved.send_weekday, saved.send_day) == ("daily", 3, 15)


def test_other_owner_cannot_read_or_change_settings(data_root, auth_on):
    client = _as(_client(data_root), "bob")
    with pytest.raises(PermissionDeniedError):
        client.get("/bots/digest/alex/settings")
    with pytest.raises(PermissionDeniedError):
        client.put("/bots/digest/alex/settings", json={"period": "monthly"})
    assert not (data_root / "settings.json").exists()

    resp = _as(client, "alex").put("/bots/digest/alex/settings", json={"period": "monthly"})
    assert resp.status_code == 200
    assert route.load_settings("alex").period == "monthly"
