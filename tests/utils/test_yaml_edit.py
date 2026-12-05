import re
from copy import deepcopy
from pathlib import Path

import pytest
import yaml

from backend.config import Config, TradingAgentConfig, TrendWatchConfig
from backend.config_validation import FIELD_RULES, GROUP_RULES, MAPPING_SETTINGS, TRADING_AGENT_RULES, TREND_WATCH_RULES
from backend.utils.yaml_edit import YamlEditError, update_yaml_text

_REPO_ROOT = Path(__file__).resolve().parents[2]

_DOCUMENT = """\
# top
a:
  flag: true   # inline
  empty:
  items:   # about items
  - one   # first
  - two
  nested:
    keep: 'quoted'
    drop: 1   # going
  text: |
    line one
    line two
  # trailing note
b: [1, 2]
c: &anchor value
"""


def _edited(change) -> str:
    data = yaml.safe_load(_DOCUMENT)
    change(data)
    updated = update_yaml_text(_DOCUMENT, data)
    assert yaml.safe_load(updated) == data
    for comment in re.findall(r"#[^\n]*", _DOCUMENT):
        assert comment in updated
    return updated


def test_unchanged_data_leaves_the_text_identical():
    assert update_yaml_text(_DOCUMENT, yaml.safe_load(_DOCUMENT)) == _DOCUMENT


@pytest.mark.parametrize(
    "change",
    [
        lambda d: d["a"].update(flag=False),
        lambda d: d["a"].update(empty="now set"),
        lambda d: d["a"].update(empty=["x"]),
        lambda d: d["a"].update(flag={"k": 1}),
        lambda d: d["a"].update(items=["three"]),
        lambda d: d["a"].update(items=[]),
        lambda d: d["a"].update(items="one,two"),
        lambda d: d["a"].update(nested=None),
        lambda d: d["a"].update(nested={}),
        lambda d: d["a"]["nested"].update(keep="it's: new # not a comment"),
        lambda d: d["a"]["nested"].pop("drop"),
        lambda d: d["a"]["nested"].update(added={"deep": [1]}),
        lambda d: (d["a"]["nested"].update(added=1), d.update(z=2)),
        lambda d: (d["a"]["nested"].pop("drop"), d["a"]["nested"].update(new="yes")),
        lambda d: d["a"].update(text="short"),
        lambda d: d["a"].update(text="two\nlines"),
        lambda d: d.update(b=[3]),
        lambda d: d.pop("a") and d.update(moved=1),
        lambda d: d.update(d={"new": None}),
    ],
)
def test_changes_load_back_and_keep_every_comment(change):
    _edited(change)


def test_only_the_changed_line_differs():
    updated = _edited(lambda d: d["a"].update(flag=False))

    assert updated == _DOCUMENT.replace("flag: true ", "flag: false ")


def test_change_that_would_break_an_anchor_is_refused():
    text = "a: &x 1\nb: *x\n"

    with pytest.raises(YamlEditError):
        update_yaml_text(text, {"a": 2, "b": 1})


@pytest.mark.parametrize("name", ["config.yaml", "config.example.yaml", "config.lambda.yaml"])
def test_each_value_in_the_shipped_configs_can_be_changed_alone(name):
    text = (_REPO_ROOT / name).read_text(encoding="utf-8")
    original = yaml.safe_load(text)
    comments = re.findall(r"#[^\n]*", text)

    for section, values in original.items():
        if not isinstance(values, dict):
            continue
        for key in values:
            data = deepcopy(original)
            data[section][key] = "changed"
            updated = update_yaml_text(text, data)
            assert yaml.safe_load(updated) == data
            assert all(comment in updated for comment in comments), f"{section}.{key}"


def test_every_config_setting_has_a_validation_rule():
    # Taken from the environment only, so writing them to the file does nothing.
    environment_only = {"aws_ui_auth", "mcp_server_url", "bedrock_model_id", "chat_provider", "chat_model"}
    environment_only.add("chat_base_url")
    # PUT /config checks this one itself (it also accepts "true"/"0" strings).
    checked_by_route = {"google_auth_enabled"}
    covered = set(FIELD_RULES) | set(GROUP_RULES) | set(MAPPING_SETTINGS)

    assert set(Config.__dataclass_fields__) - covered - environment_only - checked_by_route == set()
    assert set(TRADING_AGENT_RULES) == set(TradingAgentConfig.__dataclass_fields__)
    assert set(TREND_WATCH_RULES) == set(TrendWatchConfig.__dataclass_fields__)
