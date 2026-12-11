import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import backend.alerts as alerts
from backend.auth import get_current_user
from backend.common import alert_trigger_store
from backend.routes.alert_settings import router

_REAL_OWNERS_FOR_IDENTITY = alerts.owners_for_identity


@pytest.fixture(autouse=True)
def _owners(monkeypatch):
    """The owner list is a fixed one-owner answer unless a test changes it."""
    monkeypatch.setattr(alerts, "owners_for_identity", lambda identity: [identity])


def _client_for(user: str) -> TestClient:
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app, raise_server_exceptions=False)


def test_get_threshold_success(monkeypatch):
    called = {}

    def fake_get(user: str):
        called["user"] = user
        return 0.25

    monkeypatch.setattr(alerts, "get_user_threshold", fake_get)
    client = _client_for("alice")
    resp = client.get("/alert-thresholds/alice")
    assert resp.status_code == 200
    assert resp.json() == {"threshold": 0.25, "drawdown_threshold": None, "owners": ["alice"]}
    assert called["user"] == "alice"


def test_get_threshold_reads_a_legacy_percentage_as_a_fraction(monkeypatch):
    """The pre-#12080 page posted the number typed in its "%" box, e.g. 10."""
    monkeypatch.setattr(alerts, "get_user_threshold", lambda u: 10)
    resp = _client_for("alice").get("/alert-thresholds/alice")
    assert resp.json()["threshold"] == pytest.approx(0.1)


def test_get_threshold_names_no_owners_when_the_owner_list_fails(monkeypatch):
    def boom(current_user=None):
        raise RuntimeError("provider down")

    monkeypatch.setattr(alerts, "get_user_threshold", lambda u: 0.1)
    monkeypatch.setattr(alerts, "owners_for_identity", _REAL_OWNERS_FOR_IDENTITY)
    monkeypatch.setattr("backend.common.data_loader.list_plots", boom)
    resp = _client_for("alice").get("/alert-thresholds/alice")
    assert resp.status_code == 200
    assert resp.json()["owners"] is None


def test_get_threshold_owner_mismatch(monkeypatch):
    monkeypatch.setattr(alerts, "get_user_threshold", lambda u: 0.2)
    client = _client_for("alice")
    resp = client.get("/alert-thresholds/bob")
    assert resp.status_code == 403


def test_get_threshold_error(monkeypatch):
    def boom(user: str):
        raise RuntimeError("fail")

    monkeypatch.setattr(alerts, "get_user_threshold", boom)
    client = _client_for("bob")
    resp = client.get("/alert-thresholds/bob")
    assert resp.status_code == 500


def test_set_threshold_success(monkeypatch):
    called = {}

    def fake_set(user: str, threshold: float):
        called["user"] = user
        called["threshold"] = threshold

    monkeypatch.setattr(alerts, "set_user_threshold", fake_set)
    monkeypatch.setattr(alerts, "get_user_threshold", lambda u: called.get("threshold", 0.1))
    client = _client_for("charlie")
    resp = client.post("/alert-thresholds/charlie", json={"threshold": 0.15})
    assert resp.status_code == 200
    assert resp.json() == {"threshold": 0.15, "drawdown_threshold": None, "owners": ["charlie"]}
    assert called == {"user": "charlie", "threshold": 0.15}


def test_set_threshold_error(monkeypatch):
    def boom(user: str, threshold: float):
        raise RuntimeError("fail")

    monkeypatch.setattr(alerts, "set_user_threshold", boom)
    client = _client_for("delta")
    resp = client.post("/alert-thresholds/delta", json={"threshold": 0.5})
    assert resp.status_code == 500


@pytest.mark.parametrize(
    "payload",
    [{"threshold": -0.1}, {"threshold": 1.5}, {"drawdown_threshold": 0.95}, {"threshold": None}, {}],
)
def test_set_threshold_rejects_out_of_range_or_empty_values(monkeypatch, payload):
    saved = []
    monkeypatch.setattr(alerts, "set_user_threshold", lambda u, t: saved.append(t))
    resp = _client_for("erin").post("/alert-thresholds/erin", json=payload)
    assert resp.status_code == 422
    assert saved == []
    assert alert_trigger_store.get_drawdown_threshold("erin") is None


def test_drawdown_threshold_saves_and_turns_off_without_touching_the_threshold(monkeypatch):
    saved = []
    monkeypatch.setattr(alerts, "set_user_threshold", lambda u, t: saved.append(t))
    monkeypatch.setattr(alerts, "get_user_threshold", lambda u: 0.1)
    client = _client_for("Frank@Example.com")

    on = client.post("/alert-thresholds/Frank@Example.com", json={"drawdown_threshold": 0.15})
    assert on.json()["drawdown_threshold"] == pytest.approx(0.15)
    assert on.json()["threshold"] == pytest.approx(0.1)  # not sent: the saved one comes back
    assert alert_trigger_store.get_drawdown_threshold("frank@example.com") == pytest.approx(0.15)

    # A POST without the field leaves it alone; an explicit null turns it off.
    kept = client.post("/alert-thresholds/Frank@Example.com", json={"threshold": 0.2})
    assert kept.json()["threshold"] == pytest.approx(0.2)
    assert kept.json()["drawdown_threshold"] == pytest.approx(0.15)
    assert alert_trigger_store.get_drawdown_threshold("frank@example.com") == pytest.approx(0.15)
    off = client.post("/alert-thresholds/Frank@Example.com", json={"drawdown_threshold": None})
    assert off.json()["drawdown_threshold"] is None
    assert saved == [0.2]
