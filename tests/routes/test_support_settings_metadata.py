"""The Support page's settings metadata covers every config key (#11625).

``frontend/src/components/support/settingsMeta.json`` decides the group and
control of each key of ``GET /config``; labels live in the locale files. A key
missing from either would show up unlabelled under Advanced without this check.
"""

import json
from dataclasses import fields
from pathlib import Path

import pytest

from backend.config import Config, TradingAgentConfig, TrendWatchConfig
from backend.routes.config import serialise_config

FRONTEND = Path(__file__).resolve().parents[2] / "frontend" / "src"
META = json.loads((FRONTEND / "components" / "support" / "settingsMeta.json").read_text(encoding="utf-8"))
LOCALES = sorted((FRONTEND / "locales").iterdir())
_OWN_SECTION_KEYS = {"tabs", "mcp_tools", "mcp_toolsets"}
_OBJECTS = {"trading_agent": TradingAgentConfig, "trend_watch": TrendWatchConfig}


def test_every_config_key_has_exactly_one_metadata_entry() -> None:
    listed = set(serialise_config(Config())) - _OWN_SECTION_KEYS
    assert set(META["settings"]) == listed
    assert {entry["group"] for entry in META["settings"].values()} <= set(META["groups"])


@pytest.mark.parametrize("name", sorted(_OBJECTS))
def test_object_settings_list_every_field(name: str) -> None:
    assert set(META["settings"][name]["fields"]) == {item.name for item in fields(_OBJECTS[name])}


@pytest.mark.parametrize("locale", LOCALES, ids=lambda p: p.name)
def test_every_setting_is_labelled(locale: Path) -> None:
    support = json.loads((locale / "translation.json").read_text(encoding="utf-8"))["support"]
    config, page = support["config"], support["settings"]
    entries = META["settings"].values()
    assert set(config["labels"]) == set(META["settings"])
    assert {e["unit"] for e in entries if "unit" in e} <= set(config["units"])
    assert set(META["groups"]) == set(page["groups"])
    assert {e["subgroup"] for e in entries} <= set(page["subgroups"])
    for name in _OBJECTS:
        assert set(config["objectLabels"][name]) == set(META["settings"][name]["fields"])


# Read once when the app starts (backend/bootstrap/routers.py,
# backend/bootstrap/middleware.py, backend/bootstrap/startup.py,
# backend/logging_setup.py), so the page has to say a saved change waits for a
# restart.
_READ_AT_STARTUP = {
    "disable_auth",
    "enable_data_quality_admin",
    "app_env",
    "rate_limit_per_minute",
    "chat_rate_limit",
    "signup_rate_limit",
    "demo_link_mint_rate_limit",
    "cors_origins",
    "cors_origin_regex",
    "uvicorn_port",
    "reload",
    "log_config",
    "log_format",
    "skip_snapshot_warm",
    "snapshot_warm_days",
    "nav_refresh_enabled",
}
# Settings that can lock people out, open the API to other sites or change
# where data is read from: saving one is confirmed first.
_DANGEROUS = {
    "disable_auth",
    "google_auth_enabled",
    "google_client_id",
    "allowed_emails",
    "enforce_owner_access",
    "app_env",
    "cors_origins",
    "cors_origin_regex",
    "repo_root",
    "data_root",
    "accounts_root",
}


def test_restart_and_risk_flags_use_known_values() -> None:
    entries = META["settings"].values()
    assert {e["applies"] for e in entries if "applies" in e} <= {"live", "restart"}
    assert {e["risk"] for e in entries if "risk" in e} <= {"normal", "dangerous"}


def test_settings_read_at_startup_say_they_need_a_restart() -> None:
    marked = {key for key, entry in META["settings"].items() if entry.get("applies") == "restart"}
    assert marked == _READ_AT_STARTUP


def test_access_and_data_location_settings_need_confirming() -> None:
    marked = {key for key, entry in META["settings"].items() if entry.get("risk") == "dangerous"}
    assert marked == _DANGEROUS


@pytest.mark.parametrize("locale", LOCALES, ids=lambda p: p.name)
def test_flag_texts_exist(locale: Path) -> None:
    flags = json.loads((locale / "translation.json").read_text(encoding="utf-8"))["support"]["settings"]["flags"]
    assert set(flags) == {"restart", "dangerous", "restartShort", "dangerousShort"}
