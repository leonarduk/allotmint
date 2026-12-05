from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Tuple

import pytest
import yaml
from fastapi import HTTPException

from backend.routes import config as routes_config


@dataclass
class _DummyConfig:
    google_auth_enabled: bool | None = None
    google_client_id: str | None = None
    auth: Dict[str, Any] = field(default_factory=dict)


class _DummyLoader:
    def __init__(self, result: _DummyConfig) -> None:
        self._result = result
        self.cleared = False

    def __call__(self) -> _DummyConfig:
        return self._result

    def cache_clear(self) -> None:
        self.cleared = True


def _write_config(path: Path, payload: Dict[str, Any] | None = None) -> None:
    data = payload or {}
    path.write_text(yaml.safe_dump(data, sort_keys=False))


def _patch_loader(monkeypatch: pytest.MonkeyPatch, result: _DummyConfig | None = None) -> _DummyLoader:
    loader = _DummyLoader(result or _DummyConfig())
    monkeypatch.setattr(routes_config.config_module, "load_config", loader)
    return loader


def _spy_validate(monkeypatch: pytest.MonkeyPatch) -> List[Tuple[bool | None, str | None]]:
    calls: List[Tuple[bool | None, str | None]] = []
    original = routes_config.validate_google_auth

    def _record(enabled: bool | None, client_id: str | None) -> None:
        calls.append((enabled, client_id))
        original(enabled, client_id)

    monkeypatch.setattr(routes_config, "validate_google_auth", _record)
    return calls


pytestmark = pytest.mark.asyncio


async def test_read_config_exposes_auth_enabled_bootstrap_fields(monkeypatch: pytest.MonkeyPatch) -> None:
    dummy_config = routes_config.config_module.Config(
        google_auth_enabled=True,
        google_client_id="client-123",
        disable_auth=False,
        allowed_emails=["user@example.com"],
        local_login_email=None,
    )
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)

    result = routes_config.read_config()

    assert result["google_auth_enabled"] is True
    assert result["google_client_id"] == "client-123"
    assert result["disable_auth"] is False
    assert result["allowed_emails"] == ["user@example.com"]
    assert result["local_login_email"] is None


async def test_read_config_redacts_secret_fields(monkeypatch: pytest.MonkeyPatch) -> None:
    dummy_config = routes_config.config_module.Config(
        sns_topic_arn="arn:aws:sns:eu-west-1:123456789012:alerts",
        telegram_bot_token="123456:ABC-DEF-super-secret-token",
        alpha_vantage_key="alpha-vantage-secret-key",
        yahoo_news_key="yahoo-news-secret-key",
        google_news_key="google-news-secret-key",
    )
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)

    result = routes_config.read_config()

    for secret_field in routes_config._SECRET_CONFIG_FIELDS:
        assert secret_field not in result


async def test_read_config_exposes_auth_disabled_local_login_fields(monkeypatch: pytest.MonkeyPatch) -> None:
    dummy_config = routes_config.config_module.Config(
        google_auth_enabled=False,
        google_client_id=None,
        disable_auth=True,
        local_login_email="demo@example.com",
    )
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)

    result = routes_config.read_config()

    assert result["google_auth_enabled"] is False
    assert result["google_client_id"] is None
    assert result["disable_auth"] is True
    assert result["local_login_email"] == "demo@example.com"


async def test_read_config_includes_aws_ui_auth_when_env_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.config import AwsUiAuthConfig

    cognito_domain = "https://allotmint-123-eu-west-1.auth.eu-west-1.amazoncognito.com"
    dummy_config = routes_config.config_module.Config(
        disable_auth=True,
        aws_ui_auth=AwsUiAuthConfig(enabled=True, domain=cognito_domain, client_id="abc123"),
    )
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)

    result = routes_config.read_config()

    assert "awsUiAuth" in result
    assert result["awsUiAuth"]["enabled"] is True
    assert result["awsUiAuth"]["domain"] == cognito_domain
    assert result["awsUiAuth"]["clientId"] == "abc123"
    assert "aws_ui_auth" not in result


async def test_read_config_omits_aws_ui_auth_when_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dummy_config = routes_config.config_module.Config(disable_auth=True)
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)

    result = routes_config.read_config()

    assert "awsUiAuth" not in result
    assert "aws_ui_auth" not in result


async def test_update_config_rejects_invalid_google_auth_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    _write_config(config_path)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    _patch_loader(monkeypatch)
    calls = _spy_validate(monkeypatch)

    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", "maybe")

    with pytest.raises(HTTPException) as exc:
        routes_config.update_config({"auth": {"disable_auth": True}})

    assert exc.value.status_code == 400
    assert calls == []


@pytest.mark.parametrize(
    "env_value, expected",
    [("YES", True), ("0", False)],
)
async def test_update_config_supported_env_values(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, env_value: str, expected: bool
) -> None:
    config_path = tmp_path / "config.yaml"
    _write_config(config_path, {"auth": {"disable_auth": True}})
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    loader = _patch_loader(
        monkeypatch,
        _DummyConfig(
            google_auth_enabled=expected,
            google_client_id="payload-id",
            auth={"disable_auth": True, "allowed_emails": ["user@example.com"]},
        ),
    )
    calls = _spy_validate(monkeypatch)

    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", env_value)

    result = routes_config.update_config(
        {
            "auth": {
                "google_auth_enabled": not expected,
                "google_client_id": "payload-id",
                "allowed_emails": ["user@example.com"],
            }
        }
    )

    assert loader.cleared is True
    assert result["google_auth_enabled"] is expected
    if expected:
        assert calls == []
    else:
        assert calls == [(True, "payload-id")]

    written = yaml.safe_load(config_path.read_text())
    assert written["auth"]["disable_auth"] is True
    assert written["auth"]["allowed_emails"] == ["user@example.com"]
    assert written["auth"]["google_auth_enabled"] is not expected
    assert written["auth"]["google_client_id"] == "payload-id"


async def test_update_config_rejects_blank_client_id(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    _write_config(config_path)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    _patch_loader(monkeypatch)
    calls = _spy_validate(monkeypatch)

    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", "true")

    payload = {"auth": {"google_auth_enabled": True, "google_client_id": "   "}}

    with pytest.raises(HTTPException) as exc:
        routes_config.update_config(payload)

    assert exc.value.status_code == 400
    assert exc.value.detail == "google_auth_enabled is true but google_client_id is missing"
    assert calls == [(True, None)]


async def test_update_config_validates_with_env_client_id(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    _write_config(config_path, {"auth": {"google_auth_enabled": True}})
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    loader = _patch_loader(
        monkeypatch,
        _DummyConfig(
            google_auth_enabled=True,
            google_client_id="client-from-env",
            auth={"google_auth_enabled": True},
        ),
    )
    calls = _spy_validate(monkeypatch)

    monkeypatch.delenv("GOOGLE_AUTH_ENABLED", raising=False)
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "client-from-env")

    result = routes_config.update_config({"auth": {"allowed_emails": ["user@example.com"]}})

    assert loader.cleared is True
    assert result["google_auth_enabled"] is True
    assert result["google_client_id"] == "client-from-env"
    assert calls == [(True, "client-from-env")]

    written = yaml.safe_load(config_path.read_text())
    assert written["auth"]["google_auth_enabled"] is True
    assert written["auth"]["allowed_emails"] == ["user@example.com"]
    assert "google_client_id" not in written["auth"]


async def test_update_config_env_provides_client_id(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    _write_config(config_path, {"auth": {"disable_auth": True}})
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    loader = _patch_loader(
        monkeypatch,
        _DummyConfig(
            google_auth_enabled=True,
            google_client_id="client-from-env",
            auth={"disable_auth": True, "allowed_emails": ["user@example.com"]},
        ),
    )
    calls = _spy_validate(monkeypatch)

    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", "true")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "client-from-env")

    result = routes_config.update_config({"auth": {"allowed_emails": ["user@example.com"]}})

    assert loader.cleared is True
    assert result["google_auth_enabled"] is True
    assert result["google_client_id"] == "client-from-env"
    assert calls == []

    written = yaml.safe_load(config_path.read_text())
    assert written["auth"]["disable_auth"] is True
    assert written["auth"]["allowed_emails"] == ["user@example.com"]


async def test_update_config_noop_payload_preserves_config(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    base_config = {
        "auth": {
            "google_auth_enabled": False,
            "disable_auth": True,
            "google_client_id": "",
            "allowed_emails": ["user@example.com"],
        },
        "ui": {
            "theme": "system",
            "tabs": {"instrument": True, "market": True},
        },
    }
    _write_config(config_path, base_config)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    loader = _patch_loader(monkeypatch, _DummyConfig(google_auth_enabled=False, google_client_id=None))
    dummy_config = _DummyConfig(google_auth_enabled=False, google_client_id=None)
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)
    calls = _spy_validate(monkeypatch)

    original_contents = config_path.read_text()

    routes_config.update_config({})

    assert calls == []
    assert loader.cleared is True
    assert config_path.read_text() == original_contents


async def test_update_config_top_level_tabs_overrides_existing_value(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Regression test for #6844: a top-level ``tabs`` payload must actually
    change an existing tab's stored value. ``_normalise_config_structure``
    used to merge the *stored* ``ui.tabs`` on top of the *incoming* payload
    (backwards), so a key present in both silently kept its old value."""
    config_path = tmp_path / "config.yaml"
    base_config = {
        "auth": {"google_auth_enabled": False, "disable_auth": True},
        "ui": {
            "theme": "system",
            "tabs": {"instrument": True, "market": True, "reports": False},
        },
    }
    _write_config(config_path, base_config)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    _patch_loader(monkeypatch, _DummyConfig(google_auth_enabled=False, google_client_id=None))
    monkeypatch.setattr(
        routes_config.config_module,
        "config",
        _DummyConfig(google_auth_enabled=False, google_client_id=None),
    )

    routes_config.update_config({"tabs": {"reports": True}})

    persisted = yaml.safe_load(config_path.read_text())
    assert persisted["ui"]["tabs"]["reports"] is True
    # Keys the payload didn't touch must be left exactly as they were.
    assert persisted["ui"]["tabs"]["instrument"] is True
    assert persisted["ui"]["tabs"]["market"] is True


async def test_update_config_normalises_string_google_auth_flag(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config_path = tmp_path / "config.yaml"
    _write_config(config_path, {"auth": {"google_auth_enabled": "false"}})

    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    monkeypatch.setattr(routes_config.config_module, "_project_config_path", lambda: config_path)

    monkeypatch.delenv("GOOGLE_AUTH_ENABLED", raising=False)
    monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)

    routes_config.config_module.load_config.cache_clear()
    monkeypatch.setattr(routes_config.config_module, "config", routes_config.config_module.Config())
    monkeypatch.setattr(routes_config.config_module, "settings", routes_config.config_module.Config())

    result = routes_config.update_config({})

    written = yaml.safe_load(config_path.read_text())
    assert written["auth"]["google_auth_enabled"] is False
    assert result["google_auth_enabled"] is False
    assert result["google_client_id"] is None


async def test_update_config_accepts_string_false_flag(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config_path = tmp_path / "config.yaml"
    _write_config(config_path, {"auth": {"google_auth_enabled": "false"}})
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    loader = _patch_loader(
        monkeypatch,
        _DummyConfig(google_auth_enabled=False, google_client_id=None),
    )
    dummy_config = _DummyConfig(google_auth_enabled=False, google_client_id=None)
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)
    calls = _spy_validate(monkeypatch)

    result = routes_config.update_config({})

    assert loader.cleared is True
    assert calls == []
    assert result["google_auth_enabled"] is False
    assert result["google_client_id"] is None


async def test_update_config_empty_payload_env_toggle_requires_client_id(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config_path = tmp_path / "config.yaml"
    base_config = {
        "auth": {
            "google_auth_enabled": False,
            "disable_auth": True,
            "google_client_id": "",
            "allowed_emails": ["user@example.com"],
        },
        "ui": {
            "theme": "system",
            "tabs": {"instrument": True, "market": True},
        },
    }
    _write_config(config_path, base_config)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    loader = _patch_loader(monkeypatch, _DummyConfig(google_auth_enabled=False, google_client_id=None))
    dummy_config = _DummyConfig(google_auth_enabled=False, google_client_id=None)
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)
    calls = _spy_validate(monkeypatch)

    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", "true")

    result = routes_config.update_config({})

    assert result["google_auth_enabled"] is False
    assert result["google_client_id"] is None
    assert calls == []
    assert loader.cleared is False


async def test_update_config_type_error_returns_generic_message(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A TypeError from validate_config_data (e.g. an unknown key already in
    the stored ``trading_agent`` section) must not leak internal Python details
    such as class or argument names into the 400 response body."""
    config_path = tmp_path / "config.yaml"
    _write_config(config_path, {"auth": {"disable_auth": True}})
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    _patch_loader(monkeypatch)

    def _raise_type_error(_data: Dict[str, Any]) -> None:
        raise TypeError("TradingAgentConfig.__init__() got an unexpected keyword argument 'foo'")

    monkeypatch.setattr(routes_config.config_module, "validate_config_data", _raise_type_error)

    with pytest.raises(HTTPException) as exc:
        routes_config.update_config({"base_currency": "USD"})

    assert exc.value.status_code == 400
    detail = exc.value.detail
    assert "TradingAgentConfig" not in detail
    assert "__init__" not in detail
    assert "unexpected keyword argument" not in detail
    assert "incorrect types or unknown keys" in detail


async def test_update_config_treats_blank_google_auth_env_as_absent(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    config_path = tmp_path / "config.yaml"
    base_config = {
        "auth": {
            "google_auth_enabled": False,
            "disable_auth": True,
            "google_client_id": "",
            "allowed_emails": ["user@example.com"],
        },
        "ui": {
            "theme": "system",
            "tabs": {"instrument": True, "market": True},
        },
    }
    _write_config(config_path, base_config)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: config_path)
    loader = _patch_loader(monkeypatch, _DummyConfig(google_auth_enabled=False, google_client_id=None))
    dummy_config = _DummyConfig(google_auth_enabled=False, google_client_id=None)
    monkeypatch.setattr(routes_config.config_module, "config", dummy_config)
    calls = _spy_validate(monkeypatch)

    monkeypatch.setenv("GOOGLE_AUTH_ENABLED", "   ")

    result = routes_config.update_config({})

    assert calls == []
    assert loader.cleared is True
    assert result["google_auth_enabled"] is False
    assert result["google_client_id"] is None
