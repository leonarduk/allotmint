"""First-run setup: the packaged app lists no demo owner and asks for an account."""

import json

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common.packaged import PACKAGED_ENV_VAR, is_packaged_mode
from backend.config import config


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document), encoding="utf-8")


@pytest.fixture
def accounts_root(tmp_path, monkeypatch):
    root = tmp_path / "accounts"
    root.mkdir()
    monkeypatch.setattr(config, "accounts_root", root)
    monkeypatch.setattr(config, "disable_auth", True)
    return root


@pytest.fixture
def client(accounts_root):
    return TestClient(create_app())


@pytest.mark.parametrize(
    "value, frozen, expected",
    [
        (None, False, False),
        (None, True, True),
        ("1", False, True),
        ("true", False, True),
        ("0", True, False),
        ("", True, True),
        ("garbage", False, False),
    ],
)
def test_is_packaged_mode(monkeypatch, value, frozen, expected):
    if value is None:
        monkeypatch.delenv(PACKAGED_ENV_VAR, raising=False)
    else:
        monkeypatch.setenv(PACKAGED_ENV_VAR, value)
    monkeypatch.setattr("sys.frozen", frozen, raising=False)
    assert is_packaged_mode() is expected


def test_not_packaged_never_needs_setup(client, monkeypatch):
    monkeypatch.setenv(PACKAGED_ENV_VAR, "0")
    body = client.get("/setup/status").json()
    assert body == {"packaged": False, "needs_setup": False, "owner": None, "full_name": None}


def test_not_packaged_keeps_the_demo_owner_fallback(client, monkeypatch):
    monkeypatch.setenv(PACKAGED_ENV_VAR, "0")
    assert client.get("/owners").json() != []


def test_packaged_empty_install_needs_setup_and_lists_no_owners(client, monkeypatch):
    monkeypatch.setenv(PACKAGED_ENV_VAR, "1")
    assert client.get("/owners").json() == []
    body = client.get("/setup/status").json()
    assert body["packaged"] is True
    assert body["needs_setup"] is True
    assert body["owner"] is None


def test_packaged_owner_without_account_resumes_setup(client, accounts_root, monkeypatch):
    monkeypatch.setenv(PACKAGED_ENV_VAR, "1")
    assert client.post("/owners", json={"owner": "ada", "full_name": "Ada L"}).status_code == 201
    body = client.get("/setup/status").json()
    assert body["needs_setup"] is True
    assert body["owner"] == "ada"
    assert body["full_name"] == "Ada L"


def test_packaged_setup_completes_once_an_account_exists(client, monkeypatch):
    monkeypatch.setenv(PACKAGED_ENV_VAR, "1")
    assert client.post("/owners", json={"owner": "ada", "full_name": "Ada L"}).status_code == 201
    resp = client.post("/accounts", json={"owner": "ada", "account_type": "isa"})
    assert resp.status_code == 201
    assert client.get("/setup/status").json()["needs_setup"] is False
    assert [o["owner"] for o in client.get("/owners").json()] == ["ada"]
