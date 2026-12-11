"""Who may call the endpoints behind the admin pages (#12162).

Real app, test identities only; the setup is shared with the operator
endpoints' tests (#11624).
"""

import pandas as pd
import pytest

import backend.routes.timeseries_admin as timeseries_admin
import backend.routes.timeseries_edit as timeseries_edit
from backend.config import config
from tests.routes.test_support_admin_access import (
    ADMIN,
    MEMBER,
    _call,
    _demo,
    _gateway_id_token,
    _signed_in,
    make_client,  # noqa: F401 - fixture
)

READS = [
    pytest.param("GET", "/data-explorer/tree", None, id="explorer-tree"),
    pytest.param("GET", "/timeseries/admin", None, id="series-list"),
    pytest.param("GET", "/timeseries/edit?ticker=ABC&exchange=L", None, id="series-read"),
]
ENDPOINTS = READS + [
    pytest.param("GET", "/data-explorer/file?path=config.yaml", None, id="explorer-file"),
    pytest.param("POST", "/timeseries/admin/ABC/L/rebuild_cache", None, id="rebuild-cache"),
    pytest.param("POST", "/timeseries/edit?ticker=ABC&exchange=L", [], id="series-write"),
    pytest.param("POST", "/timeseries/edit/move?ticker=ABC&exchange=L&to_exchange=N", None, id="series-move"),
]


@pytest.fixture(autouse=True)
def _no_real_series(monkeypatch):
    monkeypatch.setattr(timeseries_admin, "timeseries_admin", lambda: [])
    monkeypatch.setattr(timeseries_edit, "_load_timeseries", lambda ticker, exchange: pd.DataFrame())


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_anonymous_gets_401(make_client, method, path, body):  # noqa: F811
    assert _call(make_client(disable_auth=False), method, path, body).status_code == 401


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_non_admin_and_demo_get_403(make_client, method, path, body):  # noqa: F811
    client = make_client(disable_auth=False)
    assert _call(client, method, path, body, _signed_in(MEMBER)).status_code == 403
    assert _call(client, method, path, body, _demo()).status_code == 403


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
def test_lambda_non_admin_gets_403(make_client, method, path, body):  # noqa: F811
    client = make_client(disable_auth=True, app_env="aws")
    assert _call(client, method, path, body, _gateway_id_token(MEMBER)).status_code == 403


@pytest.mark.parametrize("method,path,body", READS)
def test_admin_and_local_install_are_allowed(make_client, monkeypatch, method, path, body):  # noqa: F811
    admin = _call(make_client(disable_auth=False), method, path, body, _signed_in(ADMIN))
    assert admin.status_code == 200, admin.text
    local_client = make_client(disable_auth=True)
    # The series list also needs the local login override that a local install sets.
    monkeypatch.setattr(config, "local_login_email", ADMIN)
    local = _call(local_client, method, path, body)
    assert local.status_code == 200, local.text


@pytest.mark.parametrize(
    "disable_auth,app_env,headers,expected",
    [
        pytest.param(False, "local", lambda: _signed_in(ADMIN), True, id="admin"),
        pytest.param(False, "local", lambda: _signed_in(MEMBER), False, id="member"),
        pytest.param(False, "local", _demo, False, id="demo"),
        pytest.param(True, "local", dict, True, id="local-no-sign-in"),
        pytest.param(True, "aws", lambda: _gateway_id_token(ADMIN), True, id="lambda-admin"),
        pytest.param(True, "aws", lambda: _gateway_id_token(MEMBER), False, id="lambda-member"),
    ],
)
def test_config_access_says_who_is_admin(make_client, disable_auth, app_env, headers, expected):  # noqa: F811
    client = make_client(disable_auth=disable_auth, app_env=app_env)
    response = client.get("/config/access", headers=headers())
    assert response.status_code == 200, response.text
    assert response.json() == {"is_admin": expected}


def test_config_access_needs_a_sign_in_when_auth_applies(make_client):  # noqa: F811
    assert make_client(disable_auth=False).get("/config/access").status_code == 401
