"""The AI picked in the app: resolution, availability and GET/PUT /config/ai."""

import sys
from dataclasses import replace

import httpx
import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.chat import availability, providers
from backend.config import build_config, config
from backend.reconciliation import extract
from backend.routes import config as routes_config
from backend.routes._admin import require_deployment_admin


def _cfg(**overrides):
    base = {"app_env": "local", "chat_provider": None, "chat_model": None, "chat_base_url": None}
    base.update({"ai_provider": None, "ai_model": None, "bedrock_model_id": "amazon.nova-lite-v1:0"})
    base.update(overrides)
    return replace(config, **base)


def test_saved_choice_wins_over_the_environment():
    cfg = _cfg(chat_provider="deepseek", chat_model="deepseek-reasoner", ai_provider="ollama", ai_model="llama3:8b")

    assert providers.resolve_ai(cfg) == providers.AiChoice("ollama", "llama3:8b", "http://localhost:11434/v1")


def test_environment_model_and_url_stay_with_their_own_provider():
    cfg = _cfg(chat_provider="ollama", chat_model="qwen3:14b", chat_base_url="http://gpu-box:11434/v1")

    assert providers.resolve_ai(cfg).model == "qwen3:14b"
    other = providers.resolve_ai(replace(cfg, ai_provider="deepseek"))
    assert other == providers.AiChoice("deepseek", "deepseek-chat", "https://api.deepseek.com/v1")


async def test_statement_extraction_uses_the_saved_choice(monkeypatch):
    calls = []

    async def fake_post(self, url, json):
        calls.append((url, json["model"]))
        reply = {"choices": [{"message": {"content": "{}"}}]}
        return httpx.Response(200, json=reply, request=httpx.Request("POST", url))

    monkeypatch.setattr(extract.httpx.AsyncClient, "post", fake_post)
    cfg = _cfg(chat_provider="deepseek", ai_provider="ollama", ai_model="llama3:8b")

    await extract.complete_extraction("statement text", cfg)

    assert calls == [("http://localhost:11434/v1/chat/completions", "llama3:8b")]


def test_unknown_saved_provider_is_ignored():
    assert build_config({"ai_provider": "skynet"}).ai_provider is None


class _Ollama:
    """Stands in for httpx.AsyncClient against the Ollama model listing."""

    models = ["qwen3.5:9b", "nomic-embed-text:latest", "llama3:latest"]
    error = None

    def __init__(self, **_kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def get(self, url):
        if self.error:
            raise self.error
        return httpx.Response(200, json={"data": [{"id": m} for m in self.models]}, request=httpx.Request("GET", url))


class _Session:
    credentials = None

    def get_credentials(self):
        return self.credentials


@pytest.fixture
def server(monkeypatch):
    """Ollama answering, no DeepSeek key, no AWS credentials."""
    ollama = type("Ollama", (_Ollama,), {})
    session = type("Session", (_Session,), {})
    monkeypatch.setattr(availability.httpx, "AsyncClient", ollama)
    monkeypatch.setattr(availability.boto3, "Session", session)
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    return ollama, session


async def test_lists_only_configured_providers(server):
    state = await availability.describe_ai(_cfg())

    by_id = {p["id"]: p for p in state["providers"]}
    assert by_id["ollama"]["models"] == ["llama3:latest", "qwen3.5:9b"]
    assert by_id["deepseek"] == {"id": "deepseek", "available": False, "models": [], "reason": "no_api_key"}
    assert by_id["bedrock"]["reason"] == "no_credentials"
    assert state["current"] == {"provider": "ollama", "model": "qwen3.5:9b", "saved": False, "available": True}
    assert "plan_brief" in state["features"]


async def test_nothing_configured(server):
    ollama, _ = server
    ollama.error = httpx.ConnectError("refused")

    state = await availability.describe_ai(_cfg())

    assert not any(p["available"] for p in state["providers"])
    assert state["current"]["available"] is False


@pytest.fixture
def client(monkeypatch, tmp_path, server):
    path = tmp_path / "config.yaml"
    path.write_text("auth:\n  google_auth_enabled: false\n", encoding="utf-8")
    monkeypatch.setattr(sys.modules["backend.config"], "_project_config_path", lambda: path)
    monkeypatch.setattr(routes_config, "_project_config_path", lambda: path)
    for name in ("CHAT_PROVIDER", "CHAT_MODEL", "CHAT_BASE_URL", "GOOGLE_AUTH_ENABLED"):
        monkeypatch.delenv(name, raising=False)
    routes_config.config_module.reload_config()
    app = FastAPI()
    app.include_router(routes_config.router)
    app.include_router(routes_config.write_router)
    app.dependency_overrides[require_deployment_admin] = lambda: None
    yield TestClient(app), path
    monkeypatch.undo()
    routes_config.config_module.reload_config()


def test_put_saves_an_available_choice_and_it_is_used(client, monkeypatch):
    api, path = client
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-secret-key")

    response = api.put("/config/ai", json={"provider": "deepseek", "model": "deepseek-chat"})

    assert response.status_code == 200
    assert "test-secret-key" not in response.text
    assert yaml.safe_load(path.read_text(encoding="utf-8"))["ai_provider"] == "deepseek"
    assert providers.resolve_ai(routes_config.config_module.config).provider == "deepseek"
    assert response.json()["current"]["saved"] is True

    cleared = api.put("/config/ai", json={"provider": None, "model": None})

    assert cleared.json()["current"]["saved"] is False


@pytest.mark.parametrize(
    "payload",
    [
        {"provider": "deepseek", "model": "deepseek-chat"},
        {"provider": "ollama", "model": "not-installed"},
        {"provider": "skynet", "model": "t-800"},
        {"model": "qwen3.5:9b"},
        {"provider": "ollama", "model": ""},
        {"provider": "", "model": ""},
    ],
)
def test_put_refuses_what_is_not_configured(client, payload):
    api, path = client

    assert api.put("/config/ai", json=payload).status_code == 400
    assert "ai_provider" not in path.read_text(encoding="utf-8")


@pytest.mark.parametrize("payload", [{"ai_provider": "deepseek"}, {"chat": {"ai_model": "deepseek-chat"}}])
def test_generic_save_cannot_set_the_choice(client, payload):
    api, path = client

    assert api.put("/config", json=payload).status_code == 400
    assert "ai_" not in path.read_text(encoding="utf-8")


async def test_chat_turn_uses_the_saved_choice(monkeypatch):
    captured = {}

    async def fake_turn(message, history, **kwargs):
        captured.update(base_url=kwargs["base_url"], model=kwargs["model"])
        return "reply"

    monkeypatch.setattr(providers.openai_compat_agent, "run_chat_turn", fake_turn)
    cfg = _cfg(chat_provider="bedrock", ai_provider="ollama", ai_model="llama3:8b")

    await providers.run_configured_chat_turn("hi", [], cfg=cfg, mcp_server_url="http://localhost:8001/mcp")

    assert captured == {"base_url": "http://localhost:11434/v1", "model": "llama3:8b"}


def test_get_config_does_not_list_the_choice_as_a_generic_setting(client):
    api, _ = client

    assert not {"ai_provider", "ai_model"} & set(api.get("/config").json())


def test_ai_routes_are_admin_only():
    paths = {route.path for route in routes_config.router.routes}

    assert "/config/ai" not in paths
    assert "/config/ai" in {route.path for route in routes_config.write_router.routes}
