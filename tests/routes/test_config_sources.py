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


# Variables build_config reads that the Support page never marks, and why.
_NOT_SETTINGS = {
    "ALPHA_VANTAGE_KEY": "a secret; GET /config never returns it",
    "TELEGRAM_BOT_TOKEN": "a secret; GET /config never returns it",
    "ENVIRONMENT": "switches test-mode checks, not a setting",
    "UI_AUTH_DOMAIN": "feeds aws_ui_auth, which the page does not edit",
    "UI_AUTH_CLIENT_ID": "feeds aws_ui_auth, which the page does not edit",
}


def _variables_build_config_reads() -> set[str]:
    import ast
    import inspect

    import backend.config as config_module

    names: set[str] = set()
    for fn in (config_module.build_config, config_module._load_cors_origins, config_module._load_cors_origin_regex):
        for node in ast.walk(ast.parse(inspect.getsource(fn))):
            if not (isinstance(node, ast.Call) and node.args and isinstance(node.args[0], ast.Constant)):
                continue
            func = node.func
            called = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")
            if called in {"getenv", "_env_flag"} and isinstance(node.args[0].value, str):
                names.add(node.args[0].value)
    return names


def test_every_variable_build_config_reads_is_listed_or_excluded() -> None:
    """A new os.getenv in build_config must be listed here, or the page shows that setting as editable."""
    listed = {var for _, var, _ in _ENV_OVERRIDES} | {var for _, var in _ENV_ONLY}
    assert _variables_build_config_reads() - listed - set(_NOT_SETTINGS) == set()
    assert set(_NOT_SETTINGS) <= _variables_build_config_reads()


def test_an_empty_cors_origins_clears_the_file_origins(monkeypatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "")
    assert environment_sources()["overridden"]["cors_origins"] == "CORS_ORIGINS"
    cfg = build_config({"cors": {"default": ["https://file.example"]}}, check_google_auth=False)
    assert cfg.cors_origins == []


def test_an_invalid_google_auth_flag_is_not_listed(monkeypatch) -> None:
    """build_config rejects it rather than applying it, so nothing is overridden."""
    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", "maybe")
    assert "google_auth_enabled" not in environment_sources()["overridden"]
    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", " False ")
    assert environment_sources()["overridden"]["google_auth_enabled"] == "GOOGLE_AUTH_ENABLED"
