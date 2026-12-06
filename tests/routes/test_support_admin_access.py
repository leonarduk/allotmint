"""Who may call the Support page's operator endpoints (#11624).

Runs against the real app so router registration, the demo-scope middleware
and the admin dependency are exercised together, with test identities only.
"""

import jwt
import pytest
from fastapi.testclient import TestClient

import backend.auth as auth
import backend.routes.config as config_route
import backend.routes.support as support
from backend.app import create_app
from backend.config import config

ADMIN = "admin@example.com"
MEMBER = "member@example.com"

ENDPOINTS = [
    pytest.param("GET", "/logs", None, id="logs"),
    pytest.param("POST", "/support/telegram", {"text": "test"}, id="telegram"),
    pytest.param("POST", "/support/portfolio-health", {}, id="portfolio-health"),
    pytest.param("PUT", "/config", {}, id="put-config"),
    pytest.param("GET", "/config/sources", None, id="config-sources"),
]


@pytest.fixture()
def make_client(tmp_path, monkeypatch):
    """Build the app for one auth setup, with every side effect stubbed."""

    log_file = tmp_path / "logs" / "backend.log"
    log_file.parent.mkdir()
    log_file.write_text("line\n", encoding="utf-8")
    config_file = tmp_path / "config.yaml"
    config_file.write_text("auth:\n  google_auth_enabled: false\n", encoding="utf-8")

    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    monkeypatch.setattr(auth, "_allowed_emails", lambda: {ADMIN, MEMBER})
    monkeypatch.setattr(support, "deliver_message", lambda text: None)
    monkeypatch.setattr(support, "_portfolio_health_cache", None)
    monkeypatch.setattr(support, "_portfolio_health_refresh", None)
    monkeypatch.setattr("scripts.check_portfolio_health.run_check", lambda threshold: [])
    monkeypatch.setattr(config_route, "_project_config_path", lambda: config_file)
    monkeypatch.setattr(config_route.config_module, "reload_config", lambda: config)

    def _make(*, disable_auth: bool, app_env: str = "local") -> TestClient:
        monkeypatch.setattr(config, "disable_auth", disable_auth)
        monkeypatch.setattr(config, "app_env", "local")
        app = create_app()
        # Switched after startup: only the request-time rules differ on AWS,
        # and building the app as "aws" would reach for real AWS resources.
        monkeypatch.setattr(config, "app_env", app_env)
        monkeypatch.setattr(config, "repo_root", tmp_path)
        monkeypatch.setattr(config, "allowed_emails", [ADMIN])
        monkeypatch.setattr(config, "local_login_email", "")
        monkeypatch.setattr(config, "demo_link_enabled", True)
        monkeypatch.setattr(config, "demo_link_owner", "demo")
        monkeypatch.delenv("BACKEND_LOG_GROUP_NAME", raising=False)
        return TestClient(app)

    return _make


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _signed_in(email: str) -> dict[str, str]:
    return _bearer(auth.create_access_token(email))


def _gateway_id_token(email: str) -> dict[str, str]:
    """Stand-in for a Cognito ID token, which API Gateway verifies before the Lambda."""

    return _bearer(jwt.encode({"email": email}, "not-the-backend-secret-key-0123456789", algorithm="HS256"))


def _demo() -> dict[str, str]:
    return _bearer(auth.create_demo_access_token("demo"))


def _call(client: TestClient, method: str, path: str, body, headers=None):
    kwargs = {"headers": headers or {}}
    if body is not None:
        kwargs["json"] = body
    return client.request(method, path, **kwargs)


def _assert_allowed(response, path: str) -> None:
    # Past the gate. On "aws" without a log group /logs answers its own 404.
    if path == "/logs" and response.status_code == 404:
        assert response.json()["detail"] == "CloudWatch log group not configured"
    else:
        assert response.status_code == 200, response.text


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_auth_enabled_anonymous_gets_401(make_client, method, path, body):
    assert _call(make_client(disable_auth=False), method, path, body).status_code == 401


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_auth_enabled_non_admin_gets_403(make_client, method, path, body):
    assert _call(make_client(disable_auth=False), method, path, body, _signed_in(MEMBER)).status_code == 403


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_auth_enabled_admin_is_allowed(make_client, method, path, body):
    _assert_allowed(_call(make_client(disable_auth=False), method, path, body, _signed_in(ADMIN)), path)


@pytest.mark.parametrize("disable_auth,app_env", [(False, "local"), (True, "local"), (True, "aws")])
@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_demo_token_gets_403(make_client, method, path, body, disable_auth, app_env):
    client = make_client(disable_auth=disable_auth, app_env=app_env)
    assert _call(client, method, path, body, _demo()).status_code == 403


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_local_without_sign_in_is_allowed(make_client, method, path, body):
    _assert_allowed(_call(make_client(disable_auth=True), method, path, body), path)


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_local_without_sign_in_ignores_a_leftover_token(make_client, method, path, body):
    client = make_client(disable_auth=True)
    _assert_allowed(_call(client, method, path, body, _bearer("not-a-token")), path)


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_lambda_non_admin_gets_403(make_client, method, path, body):
    client = make_client(disable_auth=True, app_env="aws")
    assert _call(client, method, path, body, _gateway_id_token(MEMBER)).status_code == 403
    assert _call(client, method, path, body).status_code == 403


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_lambda_admin_is_allowed(make_client, method, path, body):
    client = make_client(disable_auth=True, app_env="aws")
    _assert_allowed(_call(client, method, path, body, _gateway_id_token(ADMIN)), path)


def test_admin_emails_replaces_the_allowed_emails_list(make_client, monkeypatch):
    client = make_client(disable_auth=False)
    monkeypatch.setenv("ADMIN_EMAILS", MEMBER)
    assert client.get("/logs", headers=_signed_in(ADMIN)).status_code == 403
    assert client.get("/logs", headers=_signed_in(MEMBER)).status_code == 200


def test_admin_emails_does_not_admit_an_unprovisioned_email_on_lambda(make_client, monkeypatch):
    client = make_client(disable_auth=True, app_env="aws")
    outsider = "outsider@example.com"
    monkeypatch.setenv("ADMIN_EMAILS", outsider)
    response = client.get("/logs", headers=_gateway_id_token(outsider))
    assert response.status_code == 403
    assert response.json()["detail"] == "Unauthorized email"


def test_no_allowlist_means_nobody_when_auth_applies(make_client, monkeypatch):
    client = make_client(disable_auth=False)
    monkeypatch.setattr(config, "allowed_emails", None)
    assert client.get("/logs", headers=_signed_in(ADMIN)).status_code == 403


@pytest.mark.parametrize("disable_auth,app_env", [(False, "local"), (True, "aws")])
def test_get_config_stays_public(make_client, disable_auth, app_env):
    assert make_client(disable_auth=disable_auth, app_env=app_env).get("/config").status_code == 200
