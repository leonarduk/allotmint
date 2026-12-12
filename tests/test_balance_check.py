"""Confirming an account's recorded balance, without a statement (#12183)."""

import json
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import config

OWNER = "alice"
ISA = {
    "owner": OWNER,
    "account_type": "isa",
    "currency": "GBP",
    "last_updated": "2025-01-02",
    "holdings": [{"ticker": "CASH.GBP", "units": 25.0}],
}


@pytest.fixture
def isa_file(tmp_path):
    root = tmp_path / OWNER
    root.mkdir()
    (root / "person.json").write_text(json.dumps({"owner": OWNER, "holdings": [], "viewers": []}), "utf-8")
    path = root / "isa.json"
    path.write_text(json.dumps(ISA), "utf-8")
    return path


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    return TestClient(create_app())


def _check(client, account="isa", **body):
    return client.post(f"/accounts/{OWNER}/{account}/balance-check", json=body)


def _portfolio_isa(client):
    accounts = client.get(f"/portfolio/{OWNER}").json()["accounts"]
    return next(a for a in accounts if a["account_type"] == "isa")


def test_check_stores_only_the_date_and_publishes_it(client, isa_file):
    assert "balance_checked" not in _portfolio_isa(client)

    resp = _check(client, "ISA", checked_date="2025-06-02")

    assert resp.status_code == 200
    assert resp.json() == {"owner": OWNER, "account": "isa", "balance_checked": "2025-06-02"}
    assert json.loads(isa_file.read_text("utf-8")) == {**ISA, "balance_checked": "2025-06-02"}
    assert _portfolio_isa(client)["balance_checked"] == "2025-06-02"


def test_check_defaults_to_today(client, isa_file):
    assert _check(client).json()["balance_checked"] == date.today().isoformat()


def test_future_date_is_refused(client, isa_file):
    resp = _check(client, checked_date=(date.today() + timedelta(days=5)).isoformat())

    assert resp.status_code == 400
    assert json.loads(isa_file.read_text("utf-8")) == ISA


def test_unknown_account_is_not_found(client, isa_file):
    assert _check(client, "sipp").status_code == 404


@pytest.mark.parametrize("content", ["not json", "null", "[]", "{}"])
def test_unreadable_account_file_is_left_alone(client, isa_file, content):
    isa_file.write_text(content, "utf-8")

    resp = _check(client)

    assert resp.status_code == 409
    assert isa_file.read_text("utf-8") == content
