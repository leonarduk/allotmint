"""Which settings come from environment variables, for the Support page (#11625)."""

import pytest

from backend.config import _ENV_ONLY, _ENV_OVERRIDES, Config, build_config, environment_sources
from backend.routes.config import serialise_config

_ALL_VARS = [var for _, var, _ in _ENV_OVERRIDES] + [var for _, var in _ENV_ONLY]


@pytest.fixture(autouse=True)
def clear_env(monkeypatch):
    for var in _ALL_VARS:
        monkeypatch.delenv(var, raising=False)


def test_every_listed_setting_is_a_config_key() -> None:
    keys = set(serialise_config(Config()))
    listed = {key for key, _, _ in _ENV_OVERRIDES} | {key for key, _ in _ENV_ONLY}
    assert listed <= keys


def test_nothing_is_overridden_without_variables() -> None:
    sources = environment_sources()
    assert sources["overridden"] == {}
    assert sources["env_only"]["chat_model"] == "CHAT_MODEL"


def test_lists_a_variable_only_when_build_config_would_use_it(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("DATA_ROOT", str(tmp_path))
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "   ")
    monkeypatch.setenv("LOG_FORMAT", "json")
    sources = environment_sources()
    assert sources["overridden"] == {"data_root": "DATA_ROOT", "log_format": "LOG_FORMAT"}

    cfg = build_config({"data_root": "elsewhere", "log_format": "text"}, check_google_auth=False)
    assert cfg.data_root == tmp_path.resolve()
    assert cfg.log_format == "json"
    # A blank GOOGLE_CLIENT_ID leaves the file's value in place, so it is not listed.
    blank = build_config({"google_client_id": "from-file"}, check_google_auth=False)
    assert blank.google_client_id == "from-file"


def test_never_returns_values(monkeypatch) -> None:
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "secret-chat-123")
    sources = environment_sources()
    assert "secret-chat-123" not in repr(sources)
    assert sources["overridden"]["telegram_chat_id"] == "TELEGRAM_CHAT_ID"


@pytest.mark.parametrize("key,var", _ENV_ONLY)
def test_env_only_settings_ignore_config_yaml(key, var) -> None:
    """A config.yaml value for an env-only setting never reaches Config."""
    file_value = "litellm" if key == "chat_provider" else "from-file"
    cfg = build_config({key: file_value}, check_google_auth=False)
    assert getattr(cfg, key) != file_value


@pytest.mark.parametrize(
    "key,var",
    [(key, var) for key, var, applies in _ENV_OVERRIDES if applies("")],
)
def test_an_empty_variable_listed_as_overriding_does_replace_the_file(monkeypatch, key, var) -> None:
    """Each variable listed when set to "" really does replace the file's value then."""
    if var == "GOOGLE_AUTH_ENABLED":
        pytest.skip('build_config rejects GOOGLE_AUTH_ENABLED="" outright')
    monkeypatch.setenv(var, "")
    assert environment_sources()["overridden"][key] == var
    file_values = {
        "disable_auth": True,
        "enforce_owner_access": True,
        "skip_snapshot_warm": True,
        "log_format": "json",
        "telegram_chat_id": "from-file",
        "local_login_email": "file@example.com",
        "allowed_emails": ["file@example.com"],
        "cors_origins": None,
        "cors_origin_regex": None,
    }
    data = {key: file_values[key]}
    if key == "cors_origins":
        data = {"cors": {"default": ["https://file.example"]}}
    elif key == "cors_origin_regex":
        data = {"cors": {"origin_regex": "https://file\\.example"}}
    cfg = build_config(data, check_google_auth=False)
    expected_file = {
        "cors_origins": ["https://file.example"],
        "cors_origin_regex": "https://file\\.example",
    }.get(key, file_values[key])
    assert getattr(cfg, key) != expected_file
