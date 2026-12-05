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
