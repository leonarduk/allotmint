"""``PUT /config`` must not damage ``config.yaml`` (#11623).

Every test works on a temporary file; nothing here touches the repo's config.
"""

import sys

import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.routes import config as routes_config
from backend.routes._admin import require_deployment_admin

_CONFIG = """\
# Header comment
auth:
  google_auth_enabled: false
market_data:
  # Quote source switch
  alpha_vantage_enabled: false
  stooq_timeout: 10   # seconds
  selenium_user_agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36
    (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36
server:
  cors:
    local:
      - http://localhost:3000   # vite
trading:
  risk_free_rate: 0.04
  trading_agent:
    rsi_buy: 25   # tuned
    rsi_sell: 75
# Trend watch thresholds
trend_watch:
  min_signals: 3
"""

_ENV_OVERRIDES = ("APP_ENV", "GOOGLE_AUTH_ENABLED", "GOOGLE_CLIENT_ID", "DISABLE_AUTH")


@pytest.fixture
def config_path(monkeypatch, tmp_path):
    for name in _ENV_OVERRIDES:
        monkeypatch.delenv(name, raising=False)
    path = tmp_path / "config.yaml"
    path.write_bytes(_CONFIG.encode("utf-8"))
    monkeypatch.setattr(sys.modules["backend.config"], "_project_config_path", lambda: path)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: path)
    routes_config.config_module.reload_config()
    yield path
    monkeypatch.undo()
    routes_config.config_module.reload_config()


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(routes_config.router)
    app.include_router(routes_config.write_router)
    # These cover saving; the admin gate is in test_support_admin_access.py.
    app.dependency_overrides[require_deployment_admin] = lambda: None
    return TestClient(app)


@pytest.mark.parametrize(
    ("payload", "field"),
    [
        ({"trading_agent": "[object Object]x"}, "trading_agent"),
        ({"trend_watch": "x"}, "trend_watch"),
        ({"trading_agent": None}, "trading_agent"),
        ({"trading": {"trading_agent": 5}}, "trading_agent"),
        ({"trading": {"trading_agent": {"rsi_buy": "low"}}}, "trading_agent.rsi_buy"),
        ({"trading_agent": {"not_a_setting": 1}}, "trading_agent.not_a_setting"),
        ({"trend_watch": {"min_signals": 0}}, "trend_watch.min_signals"),
        ({"market_data": "x"}, "market_data"),
        ({"ui": "x"}, "ui"),
        ({"server": {"ui": "x"}}, "ui"),
        ({"tabs": "x"}, "tabs"),
        ({"cors": "x"}, "cors"),
        ({"uvicorn_port": "abc"}, "uvicorn_port"),
        ({"uvicorn_port": 70000}, "uvicorn_port"),
        ({"rate_limit_per_minute": "lots"}, "rate_limit_per_minute"),
        ({"rate_limit_per_minute": None}, "rate_limit_per_minute"),
        ({"signup_rate_limit": "often"}, "signup_rate_limit"),
        ({"snapshot_warm_days": -5}, "snapshot_warm_days"),
        ({"risk_free_rate": "4%"}, "risk_free_rate"),
        ({"risk_free_rate": 4}, "risk_free_rate"),
        ({"app_env": "prod"}, "app_env"),
        ({"stooq_timeout": ""}, "stooq_timeout"),
        ({"stooq_timeout": True}, "stooq_timeout"),
        ({"offline_mode": "yes please"}, "offline_mode"),
        ({"alpha_vantage_enabled": "on"}, "alpha_vantage_enabled"),
        ({"selenium_user_agent": {"a": 1}}, "selenium_user_agent"),
        ({"allowed_emails": 5}, "allowed_emails"),
        ({"theme": "blue"}, "theme"),
        ({"nav_refresh_time": "99:99"}, "nav_refresh_time"),
    ],
)
def test_bad_value_is_rejected_and_file_unchanged(config_path, client, payload, field):
    before = config_path.read_bytes()

    response = client.put("/config", json=payload)

    assert response.status_code == 400, response.text
    assert response.json()["field"] == field
    assert field in response.json()["detail"]
    assert config_path.read_bytes() == before


def test_rejection_detail_names_the_setting_and_the_expected_value(config_path, client):
    response = client.put("/config", json={"nav_refresh_time": "99:99"})

    assert response.json()["detail"] == "nav_refresh_time: must be a 24-hour HH:MM time, got '99:99'"


def test_uneditable_file_returns_500_and_is_left_alone(config_path, client):
    # Changing an anchored value would change its alias too, so it is refused.
    config_path.write_text("market_data:\n  stooq_timeout: &t 10\nstooq_copy: *t\n", encoding="utf-8")
    before = config_path.read_bytes()

    response = client.put("/config", json={"stooq_timeout": 3})

    assert response.status_code == 500
    assert "edit the file by hand" in response.json()["detail"]
    assert config_path.read_bytes() == before


@pytest.mark.parametrize("newline", ["\n", "\r\n"])
def test_saving_one_value_changes_only_that_value(config_path, client, newline):
    original = _CONFIG.replace("\n", newline)
    config_path.write_bytes(original.encode("utf-8"))

    response = client.put("/config", json={"stooq_timeout": 3})

    assert response.status_code == 200, response.text
    expected = original.replace("stooq_timeout: 10 ", "stooq_timeout: 3 ")
    assert config_path.read_bytes().decode("utf-8") == expected


def test_stored_oddity_does_not_block_saving_other_values(config_path, client):
    config_path.write_text(_CONFIG + "app_env: prod\n", encoding="utf-8")

    response = client.put("/config", json={"stooq_timeout": 3, "app_env": "prod"})

    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "payload",
    [
        {"uvicorn_port": 6468, "risk_free_rate": -0.01, "snapshot_warm_days": 0},
        {"app_env": "local", "signup_rate_limit": "10/hour", "stooq_timeout": None},
        {"allowed_emails": "a@example.com,b@example.com", "telegram_chat_id": -100123},
        {"trading_agent": {"pe_max": 20.5, "min_sharpe": None}},
        {"trading": {"trading_agent": {"rsi_buy": 20}}, "ui": {"theme": "dark"}},
    ],
)
def test_valid_values_are_saved(config_path, client, payload):
    response = client.put("/config", json=payload)

    assert response.status_code == 200, response.text
    saved = config_path.read_text(encoding="utf-8")
    for comment in ("# Header comment", "# Quote source switch", "# seconds", "# vite", "# tuned"):
        assert comment in saved


@pytest.mark.parametrize("enabled", [True, False])
def test_alpha_vantage_enabled_loads_from_file(config_path, enabled):
    config_path.write_text(f"market_data:\n  alpha_vantage_enabled: {str(enabled).lower()}\n", encoding="utf-8")

    assert routes_config.config_module.reload_config().alpha_vantage_enabled is enabled


@pytest.mark.parametrize("line", ["", "market_data:\n  alpha_vantage_enabled: 'yes'\n"])
def test_alpha_vantage_enabled_stays_off_when_unset_or_not_boolean(config_path, line):
    # Never loaded before #11623, so a junk value must not start failing startup.
    config_path.write_text(line, encoding="utf-8")

    assert routes_config.config_module.reload_config().alpha_vantage_enabled is False


def test_alpha_vantage_enabled_can_be_saved(config_path, client):
    response = client.put("/config", json={"alpha_vantage_enabled": True})

    assert response.status_code == 200, response.text
    assert response.json()["alpha_vantage_enabled"] is True
    assert yaml.safe_load(config_path.read_text(encoding="utf-8"))["market_data"]["alpha_vantage_enabled"] is True


@pytest.mark.parametrize(
    ("name", "field", "value"),
    [("trading_agent", "rsi_buy", 20), ("trend_watch", "min_signals", 4)],
)
def test_object_entry_saved_under_trading_takes_effect(config_path, client, name, field, value):
    # What the Support page's object editors send (#11625): a top-level
    # ``trend_watch:`` block is never read, so the entry goes in the section.
    response = client.put("/config", json={"trading": {name: {field: value}}})

    assert response.status_code == 200, response.text
    assert response.json()[name][field] == value
    assert yaml.safe_load(config_path.read_text(encoding="utf-8"))["trading"][name][field] == value


def test_rejected_object_entry_names_the_field(config_path, client):
    response = client.put("/config", json={"trading": {"trend_watch": {"min_signals": 0}}})

    assert response.status_code == 400
    assert response.json()["field"] == "trend_watch.min_signals"


def test_explicit_null_google_auth_enabled_is_persisted_when_auth_absent(config_path, client):
    # #11635: the save used to report success but drop the value and the empty section.
    config_path.write_text("market_data:\n  stooq_timeout: 10\n", encoding="utf-8")

    response = client.put("/config", json={"auth": {"google_auth_enabled": None}})

    assert response.status_code == 200, response.text
    saved = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    assert "google_auth_enabled" in saved["auth"]
    assert saved["auth"]["google_auth_enabled"] is None


def test_empty_auth_section_is_still_not_written_when_auth_absent(config_path, client):
    config_path.write_text("market_data:\n  stooq_timeout: 10\n", encoding="utf-8")

    response = client.put("/config", json={"auth": {}, "stooq_timeout": 3})

    assert response.status_code == 200, response.text
    assert "auth" not in yaml.safe_load(config_path.read_text(encoding="utf-8"))
