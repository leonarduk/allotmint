import json
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import backend.common.alerts as alerts
from backend import config as backend_config
from backend import config_module
from backend.app import create_app
from backend.common import data_loader
from backend.common.instruments import get_instrument_meta


@pytest.fixture
def isolated_accounts_root(tmp_path):
    """Return a private copy of the demo accounts the ``client`` fixture writes to."""
    accounts_root = tmp_path / "accounts"
    shutil.copytree(data_loader.resolve_paths(None, None).accounts_root, accounts_root)
    return accounts_root


@pytest.fixture
def client(mock_google_verify, monkeypatch, isolated_accounts_root):
    """Return a TestClient with offline mode enabled."""
    previous = backend_config.offline_mode
    backend_config.offline_mode = True
    from backend.local_api.main import app

    # Point the shared app at a private copy of the demo accounts so write
    # tests (POST /accounts, /transactions) can't land in the tracked
    # data/accounts tree. The app's own import-time temp copy is not enough:
    # any lifespan shutdown of the shared app deletes it, after which the
    # resolvers fall back to the repo's data dir.
    accounts_root = isolated_accounts_root
    monkeypatch.setattr(app.state, "accounts_root", accounts_root, raising=False)
    monkeypatch.setattr(app.state, "accounts_root_is_global", False, raising=False)
    monkeypatch.setattr(config_module.config, "accounts_root", accounts_root, raising=False)

    client = TestClient(app)
    token = client.post("/token", json={"id_token": "good"}).json()["access_token"]
    client.headers.update({"Authorization": f"Bearer {token}"})

    # allow alerts to operate without SNS configuration
    alerts.config.sns_topic_arn = None

    # Some tests rely on the absence of an owner directory to verify 404
    # responses. Ensure the fixture starts from a clean slate in case a
    # previous test run or developer environment left behind the scaffold.
    missing_owner = Path(client.app.state.accounts_root) / "noone"
    if missing_owner.exists():
        shutil.rmtree(missing_owner)
    try:
        yield client
    finally:
        backend_config.offline_mode = previous


@pytest.fixture(autouse=True)
def mock_group_portfolio(monkeypatch):
    """Provide a lightweight group portfolio for known slugs."""

    def _build(slug: str, *, pricing_date=None):
        if slug == "doesnotexist":
            raise ValueError("Group not found")
        return {
            "slug": slug,
            "members_summary": [],
            "subtotals_by_account_type": {"brokerage": 100.0},
            "accounts": [
                {
                    "name": "stub",
                    "account_type": "brokerage",
                    "value_estimate_gbp": 100.0,
                    "holdings": [
                        {
                            "ticker": "STUB",
                            "name": "Stub Corp",
                            "units": 1.0,
                            "market_value_gbp": 100.0,
                            "gain_gbp": 10.0,
                            "cost_basis_gbp": 90.0,
                            "day_change_gbp": 1.0,
                        }
                    ],
                }
            ],
            "total_value_estimate_gbp": 100.0,
        }

    monkeypatch.setattr("backend.common.group_portfolio.build_group_portfolio", _build)


@pytest.fixture
def mock_refresh_prices(monkeypatch):
    """Stub out refresh_prices to avoid expensive operations."""

    def _refresh(**_) -> dict:
        return {"tickers": [], "snapshot": {}, "timestamp": "stub"}

    monkeypatch.setattr("backend.common.prices.refresh_prices", _refresh)


@pytest.fixture
def mock_timeseries_for_ticker(monkeypatch):
    """Provide a small static timeseries for any ticker except FAKETICK."""

    def _fake_timeseries(ticker: str, days: int = 365):
        if ticker == "FAKETICK":
            return {"prices": [], "mini": {"7": [], "30": [], "180": []}}
        prices = [
            {"date": "2024-01-01", "close": 1.0},
            {"date": "2024-01-02", "close": 1.1},
        ]
        mini = {"7": prices[-7:], "30": prices[-30:], "180": prices[-180:]}
        return {"prices": prices, "mini": mini}

    monkeypatch.setattr("backend.common.instrument_api.timeseries_for_ticker", _fake_timeseries)


@pytest.fixture
def mock_positions_for_ticker(monkeypatch):
    """Return a minimal positions list for any ticker."""

    def _fake_positions(group_slug: str, ticker: str):
        return [{"gain_pct": 0.0}]

    monkeypatch.setattr("backend.common.instrument_api.positions_for_ticker", _fake_positions)


def validate_timeseries(prices):
    assert isinstance(prices, list)
    assert len(prices) > 0
    first = prices[0]
    assert "date" in first
    # Price data may be provided in different currencies, e.g. "close_gbp"
    price_keys = [key for key in first.keys() if key.startswith("close")]
    assert price_keys, "No price field starting with 'close' found"
    assert "date" in first and ("close" in first or "close_gbp" in first)
    dates = [p["date"] for p in prices]
    assert dates == sorted(dates), "Dates are not in ascending order"


def _get_owners(client):
    """Fetch owners and ensure the list is non-empty."""
    resp = client.get("/owners")
    assert resp.status_code == 200
    owners = resp.json()
    assert owners, "No owners returned"
    return owners


def _get_groups(client):
    """Fetch groups and ensure at least one grouping exists."""
    resp = client.get("/groups")
    assert resp.status_code == 200
    groups = resp.json()
    assert groups, "No groups returned"
    return groups


@pytest.mark.xfail(reason="To fix")
def test_owners_in_disable_auth_mode(monkeypatch):
    """When auth is disabled demo is only shown if no other owners exist."""

    monkeypatch.setattr(config_module.config, "disable_auth", True, raising=False)
    monkeypatch.setattr(config_module.config, "skip_snapshot_warm", True, raising=False)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/owners")

    assert resp.status_code == 200
    owners = resp.json()
    assert owners, "Owners list should not be empty"
    demo_lower = config_module.demo_identity().casefold()
    names = {entry.get("owner", "").casefold() for entry in owners}
    has_non_demo = any(name and name != demo_lower for name in names)
    if has_non_demo:
        assert demo_lower not in names
    else:
        assert demo_lower in names


def test_demo_owner_present_with_explicit_root(monkeypatch, tmp_path):
    """Disable auth with a custom accounts root exposes demo when alone."""

    demo_dir = tmp_path / "demo"
    demo_dir.mkdir()
    (demo_dir / "demo.json").write_text("{}")

    monkeypatch.setattr(config_module.config, "disable_auth", True, raising=False)
    monkeypatch.setattr(config_module.config, "skip_snapshot_warm", True, raising=False)
    monkeypatch.setattr(config_module.config, "accounts_root", tmp_path, raising=False)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/owners")

    assert resp.status_code == 200
    owners = resp.json()
    assert any(owner.get("owner") == "demo" for owner in owners)


def test_health(client):
    resp = client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert "status" in data and data["status"] == "ok"
    assert "env" in data


def test_owners(client):
    owners = _get_owners(client)
    assert isinstance(owners, list)


def test_groups(client):
    groups = _get_groups(client)
    assert isinstance(groups, list)


def test_valid_group_portfolio(client):
    groups = _get_groups(client)
    assert groups, "No groups found"
    group_slug = groups[0]["slug"]
    resp = client.get(f"/portfolio-group/{group_slug}")
    assert resp.status_code == 200
    data = resp.json()
    assert "slug" in data and data["slug"] == group_slug
    assert "group" not in data
    assert "accounts" in data and isinstance(data["accounts"], list)
    assert data["accounts"], "Accounts list should not be empty"
    assert "total_value_estimate_gbp" in data
    assert data["total_value_estimate_gbp"] > 0
    assert "members_summary" in data and isinstance(data["members_summary"], list)
    assert "subtotals_by_account_type" in data and isinstance(data["subtotals_by_account_type"], dict)
    assert "members_summary" in data
    assert isinstance(data["members_summary"], list)
    assert "subtotals_by_account_type" in data
    assert isinstance(data["subtotals_by_account_type"], dict)
    first_acct = data["accounts"][0]
    assert "value_estimate_gbp" in first_acct
    assert first_acct["account_type"] in data["subtotals_by_account_type"]
    first_holding = first_acct["holdings"][0]
    assert "day_change_gbp" in first_holding


def test_invalid_group_portfolio(client):
    resp = client.get("/portfolio-group/doesnotexist")
    assert resp.status_code == 404


def test_valid_portfolio(client):
    groups = _get_groups(client)
    assert groups, "No groups found"
    first_name = groups[0]["members"][0]
    resp = client.get(f"/portfolio/{first_name}")
    assert resp.status_code == 200


def test_invalid_portfolio(client):
    missing_owner = "noone"
    accounts_root = Path(client.app.state.accounts_root)
    missing_dir = accounts_root / missing_owner
    assert not missing_dir.exists()
    resp = client.get(f"/portfolio/{missing_owner}")

    assert resp.status_code == 404
    assert not missing_dir.exists()


def test_valid_account(client):
    groups = _get_groups(client)
    assert groups, "No groups found"
    owner = groups[0]["members"][0]
    portfolio = client.get(f"/portfolio/{owner}").json()
    accounts = portfolio.get("accounts", [])
    assert accounts, "No accounts found for owner"
    account_name = accounts[0]["account_type"]
    resp = client.get(f"/account/{owner}/{account_name}")
    assert resp.status_code == 200


def test_invalid_account(client):
    resp = client.get("/account/noone/noacct")
    assert resp.status_code == 404


def test_prices_refresh(client, mock_refresh_prices):
    resp = client.post("/prices/refresh")
    assert resp.status_code == 200
    assert "status" in resp.json()


def test_prices_refresh_progress_reports_idle_state(client):
    from backend.common import refresh_progress

    refresh_progress.start(0)
    refresh_progress.finish()
    resp = client.get("/prices/refresh/progress")
    assert resp.status_code == 200
    assert resp.json() == {
        "running": False,
        "total": 0,
        "completed": 0,
        "current_ticker": None,
    }


def test_prices_refresh_progress_reports_in_flight_state(client):
    from backend.common import refresh_progress

    refresh_progress.start(5)
    refresh_progress.update("ABC.L", 2)
    try:
        resp = client.get("/prices/refresh/progress")
        assert resp.status_code == 200
        assert resp.json() == {
            "running": True,
            "total": 5,
            "completed": 2,
            "current_ticker": "ABC.L",
        }
    finally:
        refresh_progress.finish()


@pytest.fixture
def auth_enabled_client(monkeypatch, mock_refresh_prices):
    """TestClient for an app built with auth enforced and no credentials attached.

    The shared test ``config.yaml`` sets ``disable_auth: true``, so the
    ``client`` fixture cannot observe router-level auth.
    """
    from unittest.mock import patch

    monkeypatch.setattr(config_module.config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config_module.config, "disable_auth", False)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    with patch("backend.common.portfolio_utils.refresh_snapshot_async"):
        app = create_app()
        with TestClient(app, raise_server_exceptions=False) as client:
            yield client


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/prices/refresh/progress"),
        ("GET", "/prices/refresh"),
        ("POST", "/prices/refresh"),
    ],
)
def test_prices_refresh_routes_reject_unauthenticated(auth_enabled_client, method, path):
    """``current_ticker`` reveals holdings, so unauthenticated polls must be rejected (#8057).

    None of these routes declare per-route auth; all rely on ``portfolio_router``
    being mounted with ``Depends(auth.get_current_user)`` in
    ``backend/bootstrap/routers.py``. The progress poll must reject with the
    same status as its ``/prices/refresh`` siblings.
    """
    from backend.common import refresh_progress

    refresh_progress.start(5)
    refresh_progress.update("ABC.L", 2)
    try:
        resp = auth_enabled_client.request(method, path)
        assert resp.status_code == 401
        assert "ABC.L" not in resp.text
    finally:
        refresh_progress.finish()


def test_prices_refresh_progress_authenticated_returns_payload(auth_enabled_client):
    """With a valid bearer token the auth-enabled app still serves the progress payload."""
    from backend import auth
    from backend.common import refresh_progress

    token = auth.create_access_token("user@example.com")
    refresh_progress.start(5)
    refresh_progress.update("ABC.L", 2)
    try:
        resp = auth_enabled_client.get(
            "/prices/refresh/progress",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 200
        assert resp.json() == {
            "running": True,
            "total": 5,
            "completed": 2,
            "current_ticker": "ABC.L",
        }
    finally:
        refresh_progress.finish()


def test_prices_live_explicit_tickers(client, monkeypatch):
    import datetime as dt

    live_ts = dt.datetime.now(dt.UTC)
    stale_ts = dt.datetime.now(dt.UTC) - dt.timedelta(hours=1)

    def _fake_live(full_tickers):
        return {
            "HFEL.L": {"price": 12.5, "timestamp": live_ts},
            "STALE.L": {"price": 3.0, "timestamp": stale_ts},
        }

    def _fake_latest(full_tickers):
        return {"HFEL.L": 12.0, "STALE.L": 2.9, "NODATA.L": 5.0}

    monkeypatch.setattr("backend.common.holding_utils.load_live_prices", _fake_live)
    monkeypatch.setattr("backend.common.holding_utils.load_latest_prices", _fake_latest)

    resp = client.get("/prices/live", params={"tickers": "HFEL.L,STALE.L,NODATA.L"})
    assert resp.status_code == 200
    prices = resp.json()["prices"]

    assert prices["HFEL.L"]["live_price"] == 12.5
    assert prices["HFEL.L"]["stored_price"] == 12.0
    assert prices["HFEL.L"]["is_stale"] is False
    assert prices["HFEL.L"]["last_price_time"] is not None

    assert prices["STALE.L"]["live_price"] == 3.0
    assert prices["STALE.L"]["is_stale"] is True

    assert prices["NODATA.L"]["live_price"] is None
    assert prices["NODATA.L"]["stored_price"] == 5.0
    assert prices["NODATA.L"]["last_price_time"] is None
    assert prices["NODATA.L"]["is_stale"] is True


def test_prices_live_missing_timestamp(client, monkeypatch):
    """A ticker present in live prices but whose entry has no timestamp key
    must not crash the endpoint (`(now - None)` would raise TypeError) --
    it should be treated the same as "no live data": no last_price_time,
    stale (#4944)."""

    def _fake_live(full_tickers):
        return {"MISSING_TS.L": {"price": 7.5}}

    def _fake_latest(full_tickers):
        return {"MISSING_TS.L": 7.0}

    monkeypatch.setattr("backend.common.holding_utils.load_live_prices", _fake_live)
    monkeypatch.setattr("backend.common.holding_utils.load_latest_prices", _fake_latest)

    resp = client.get("/prices/live", params={"tickers": "MISSING_TS.L"})
    assert resp.status_code == 200
    prices = resp.json()["prices"]

    assert prices["MISSING_TS.L"]["live_price"] == 7.5
    assert prices["MISSING_TS.L"]["stored_price"] == 7.0
    assert prices["MISSING_TS.L"]["last_price_time"] is None
    assert prices["MISSING_TS.L"]["is_stale"] is True


def test_prices_live_defaults_to_portfolio_universe(client, monkeypatch):
    monkeypatch.setattr("backend.common.portfolio_utils.list_all_unique_tickers", lambda: ["STUB.L"])
    monkeypatch.setattr("backend.common.holding_utils.load_live_prices", lambda t: {})
    monkeypatch.setattr("backend.common.holding_utils.load_latest_prices", lambda t: {})

    resp = client.get("/prices/live")
    assert resp.status_code == 200
    prices = resp.json()["prices"]
    assert list(prices.keys()) == ["STUB.L"]
    assert prices["STUB.L"]["live_price"] is None
    assert prices["STUB.L"]["is_stale"] is True


def test_prices_live_quotes(client, monkeypatch):
    import datetime as dt

    seen: list[list[str]] = []

    def _fake_quotes(full_tickers):
        seen.append(full_tickers)
        return {
            "ADBE.N": {
                "price": 410.0,
                "price_gbp": 328.0,
                "currency": "USD",
                "previous_close": 400.0,
                "change_pct": 2.5,
                "timestamp": dt.datetime(2026, 10, 8, 14, 30, tzinfo=dt.UTC),
                "market_state": "REGULAR",
                "is_stale": False,
            }
        }

    monkeypatch.setattr("backend.common.live_prices.load_live_quotes", _fake_quotes)

    resp = client.get("/prices/live/quotes", params={"tickers": "adbe.n, NODATA.L,ADBE.N"})
    assert resp.status_code == 200
    assert seen == [["ADBE.N", "NODATA.L"]]
    quotes = resp.json()["quotes"]
    assert list(quotes) == ["ADBE.N"]
    assert quotes["ADBE.N"]["price_gbp"] == 328.0
    assert quotes["ADBE.N"]["timestamp"] == "2026-10-08T14:30:00Z"


def test_prices_live_quotes_rejects_oversized_batch(client):
    tickers = ",".join(f"T{i}.L" for i in range(101))
    resp = client.get("/prices/live/quotes", params={"tickers": tickers})
    assert resp.status_code == 400


def test_group_instruments(client):
    groups = _get_groups(client)
    slug = groups[0]["slug"]
    resp = client.get(f"/portfolio-group/{slug}/instruments")
    assert resp.status_code == 200
    instruments = resp.json()
    assert isinstance(instruments, list)
    assert len(instruments) > 0
    assert "ticker" in instruments[0]
    assert "gain_pct" in instruments[0]
    # At least one instrument should have a market value once holdings are
    # aggregated, even if no explicit price snapshot exists.
    assert any((inst.get("market_value_gbp") or 0) > 0 for inst in instruments)

    # if metadata contains a name, it should be reflected in the API output
    for inst in instruments:
        meta = get_instrument_meta(inst["ticker"])
        if meta.get("name"):
            assert inst["name"] == meta["name"]


def test_transactions_endpoint(client):
    resp = client.get("/transactions")
    assert resp.status_code == 200
    assert isinstance(resp.json(), list)


def _post_sample_tx(client, owner: str, account: str, **overrides):
    payload = {
        "owner": owner,
        "account": account,
        "ticker": "ZZZZ.L",
        "units": 1.0,
        "price_gbp": 10.0,
        "date": "2024-01-01",
        "reason": "test transaction",
    }
    payload.update(overrides)
    return client.post("/transactions", json=payload)


def _find_holding(portfolio: dict, account: str, ticker: str) -> dict | None:
    for acct in portfolio.get("accounts", []):
        if str(acct.get("account_type", "")).lower() != account.lower():
            continue
        for holding in acct.get("holdings", []):
            if holding.get("ticker") == ticker:
                return holding
    return None


def test_post_transaction_persists_and_updates_portfolio(client, monkeypatch):
    import backend.common.portfolio_utils as pu

    # ZZZZ.L has no price data, so seed one. It differs from the £10 cost so
    # the total below can only match if the holding is valued at this price.
    price = 12.0
    snapshot = {**pu._PRICE_SNAPSHOT, "ZZZZ.L": {"last_price": price, "is_stale": False}}
    monkeypatch.setattr(pu, "_PRICE_SNAPSHOT", snapshot)

    owner = _get_owners(client)[0]["owner"]
    # Post into a fresh, empty account: a transaction write rebuilds the whole
    # account from its transaction log, so posting into a real account (CI
    # syncs real data from S3) would also revalue its existing holdings.
    account = "zztestacct"
    resp = client.post("/accounts", json={"owner": owner, "account_type": account})
    assert resp.status_code == 201

    portfolio = client.get(f"/portfolio/{owner}").json()
    before = portfolio["total_value_estimate_gbp"]
    assert _find_holding(portfolio, account, "ZZZZ.L") is None

    resp = _post_sample_tx(client, owner, account)
    assert resp.status_code == 201

    txs = client.get(f"/transactions?owner={owner}").json()
    assert any(t.get("ticker") == "ZZZZ.L" for t in txs)

    after_portfolio = client.get(f"/portfolio/{owner}").json()
    holding = _find_holding(after_portfolio, account, "ZZZZ.L")
    assert holding is not None, "Posted BUY was not rebuilt into the account's holdings"
    assert holding["units"] == pytest.approx(1.0)
    assert holding["cost_basis_gbp"] == pytest.approx(10.0)
    assert holding["market_value_gbp"] == pytest.approx(price)
    assert after_portfolio["total_value_estimate_gbp"] == pytest.approx(before + price)


_REPO_ACCOUNTS = Path(__file__).resolve().parents[1] / "data" / "accounts"


def _tracked_file_snapshot(path: Path) -> bytes | None:
    return path.read_bytes() if path.exists() else None


def test_client_fixture_writes_land_in_isolated_root(client, isolated_accounts_root):
    """POST writes via ``client`` go to the fixture's tmp copy, never the tracked tree (#8913)."""
    owner = _get_owners(client)[0]["owner"]
    account = client.get(f"/portfolio/{owner}").json()["accounts"][0]["account_type"]
    tx_file = f"{account}_transactions.json"
    tracked_before = _tracked_file_snapshot(_REPO_ACCOUNTS / owner / tx_file)

    resp = _post_sample_tx(client, owner, account)
    assert resp.status_code == 201

    written = isolated_accounts_root / owner / tx_file
    assert written.exists(), f"expected POST /transactions to write {written}"
    assert any(t.get("ticker") == "ZZZZ.L" for t in json.loads(written.read_text())["transactions"])
    assert _tracked_file_snapshot(_REPO_ACCOUNTS / owner / tx_file) == tracked_before


def test_client_fixture_account_creation_lands_in_isolated_root(client, isolated_accounts_root):
    """POST /accounts via ``client`` writes to the fixture's tmp copy, never the tracked tree."""
    owner = _get_owners(client)[0]["owner"]
    account_type = "isolationcheck"
    account_file = f"{account_type}.json"
    written = isolated_accounts_root / owner / account_file
    assert not written.exists(), "account type must be new so POST /accounts returns 201, not 409"
    tracked_before = _tracked_file_snapshot(_REPO_ACCOUNTS / owner / account_file)

    resp = client.post("/accounts", json={"owner": owner, "account_type": account_type})
    assert resp.status_code == 201

    assert written.exists(), f"expected POST /accounts to write {written}"
    doc = json.loads(written.read_text())
    assert doc["owner"] == owner
    assert doc["account_type"] == account_type
    assert _tracked_file_snapshot(_REPO_ACCOUNTS / owner / account_file) == tracked_before


@pytest.mark.parametrize(
    "field,value",
    [
        ("date", "not-a-date"),
        ("units", -5),
    ],
)
def test_post_transaction_invalid_fields(client, field, value):
    owners = _get_owners(client)
    owner = owners[0]["owner"]
    account = client.get(f"/portfolio/{owner}").json()["accounts"][0]["account_type"]
    resp = _post_sample_tx(client, owner, account, **{field: value})
    assert resp.status_code == 422


def test_post_transaction_missing_reason(client):
    owners = _get_owners(client)
    owner = owners[0]["owner"]
    account = client.get(f"/portfolio/{owner}").json()["accounts"][0]["account_type"]
    payload = {
        "owner": owner,
        "account": account,
        "ticker": "ZZZZ.L",
        "units": 1.0,
        "price_gbp": 10.0,
        "date": "2024-01-01",
    }
    resp = client.post("/transactions", json=payload)
    # missing required field triggers FastAPI validation before our handler
    # and returns a 400 from the global validation_exception_handler
    assert resp.status_code == 400


def test_compliance_endpoint(client):
    pytest.importorskip("allotmint_pro")
    owners = _get_owners(client)
    assert owners, "No owners returned"
    owner = owners[0]["owner"]
    resp = client.get(f"/compliance/{owner}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["owner"].lower() == owner.lower()
    assert "warnings" in data and isinstance(data["warnings"], list)


def test_compliance_invalid_owner(client):
    pytest.importorskip("allotmint_pro")
    missing_owner = "noone"
    accounts_root = Path(client.app.state.accounts_root)
    missing_dir = accounts_root / missing_owner
    assert not missing_dir.exists()
    resp = client.get(f"/compliance/{missing_owner}")

    assert resp.status_code == 404
    assert not missing_dir.exists()


def test_instrument_detail_valid(client):
    groups = _get_groups(client)
    slug = groups[0]["slug"]
    instruments = client.get(f"/portfolio-group/{slug}/instruments").json()
    if not instruments:
        pytest.skip("No instruments available for this group")

    for inst in instruments:
        ticker = inst["ticker"]
        resp = client.get(f"/portfolio-group/{slug}/instrument/{ticker}")
        if resp.status_code == 200:
            json = resp.json()
            assert "prices" in json and isinstance(json["prices"], list)
            assert "positions" in json and isinstance(json["positions"], list)
            if json["positions"]:
                assert "gain_pct" in json["positions"][0]
            validate_timeseries(json["prices"])
            return
    pytest.skip("No instrument with available price data")


def test_instrument_detail_not_found(client):
    groups = _get_groups(client)
    slug = groups[0]["slug"]
    resp = client.get(f"/portfolio-group/{slug}/instrument/FAKETICK")
    assert resp.status_code == 404


def test_yahoo_timeseries_html(client):
    ticker = "PFE"
    resp = client.get(f"/timeseries/html?ticker={ticker}&period=1y&interval=1d")
    assert resp.status_code == 200
    html = resp.text.lower()
    assert "<html" in html and "<table" in html
    assert ticker.lower() in html


def test_alerts_endpoint(client, monkeypatch, mock_refresh_prices):
    alerts._RECENT_ALERTS.clear()
    alerts.clear_state()
    monkeypatch.setattr(alerts, "publish_alert", lambda alert: alerts._RECENT_ALERTS.append(alert))
    client.post("/prices/refresh")
    resp = client.get("/alerts")
    assert resp.status_code == 200
    assert isinstance(resp.json(), list)


def test_screener_endpoint(client, monkeypatch):
    pytest.importorskip("allotmint_pro")
    from backend.screener import Fundamentals

    def mock_fetch(ticker: str) -> Fundamentals:
        if ticker == "AAA":
            return Fundamentals(ticker="AAA", peg_ratio=0.5, roe=0.2)
        return Fundamentals(ticker="BBB", peg_ratio=2.0, roe=0.1)

    monkeypatch.setattr("allotmint_pro.screener.fetch_fundamentals", mock_fetch)

    resp = client.get("/screener?tickers=AAA,BBB&peg_max=1&roe_min=0.15")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["ticker"] == "AAA"


def test_hash_params_helper(monkeypatch):
    pytest.importorskip("allotmint_pro")
    from backend.routes.screener import _hash_params
    from backend.screener import Fundamentals

    def mock_fetch(ticker: str) -> Fundamentals:
        if ticker == "AAA":
            return Fundamentals(ticker="AAA", peg_ratio=0.5, roe=0.2)
        return Fundamentals(ticker="BBB", peg_ratio=2.0, roe=0.1)

    monkeypatch.setattr("allotmint_pro.screener.fetch_fundamentals", mock_fetch)

    symbols = ["AAA", "BBB"]
    page1, call1 = _hash_params(
        symbols,
        peg_max=1,
        pe_max=None,
        de_max=None,
        lt_de_max=None,
        interest_coverage_min=None,
        current_ratio_min=None,
        quick_ratio_min=None,
        fcf_min=None,
        eps_min=None,
        gross_margin_min=None,
        operating_margin_min=None,
        net_margin_min=None,
        ebitda_margin_min=None,
        roa_min=None,
        roe_min=0.15,
        roi_min=None,
        dividend_yield_min=None,
        dividend_payout_ratio_max=None,
        beta_max=None,
        shares_outstanding_min=None,
        float_shares_min=None,
        market_cap_min=None,
        high_52w_max=None,
        low_52w_min=None,
        avg_volume_min=None,
        pb_max=None,
        ps_max=None,
        ev_ebitda_max=None,
        revenue_growth_min=None,
        earnings_growth_min=None,
    )
    page2, _ = _hash_params(
        symbols,
        peg_max=1,
        pe_max=None,
        de_max=None,
        lt_de_max=None,
        interest_coverage_min=None,
        current_ratio_min=None,
        quick_ratio_min=None,
        fcf_min=None,
        eps_min=None,
        gross_margin_min=None,
        operating_margin_min=None,
        net_margin_min=None,
        ebitda_margin_min=None,
        roa_min=None,
        roe_min=0.15,
        roi_min=None,
        dividend_yield_min=None,
        dividend_payout_ratio_max=None,
        beta_max=None,
        shares_outstanding_min=None,
        float_shares_min=None,
        market_cap_min=None,
        high_52w_max=None,
        low_52w_min=None,
        avg_volume_min=None,
        pb_max=None,
        ps_max=None,
        ev_ebitda_max=None,
        revenue_growth_min=None,
        earnings_growth_min=None,
    )
    assert page1 == page2
    payload = call1()
    assert [d["ticker"] for d in payload] == ["AAA"]


def test_var_endpoint_default(client):
    if backend_config.offline_mode:
        pytest.skip("VaR endpoint requires data unavailable in offline mode")
    owners = _get_owners(client)
    assert owners, "No owners returned"
    owner = owners[0]["owner"]
    resp = client.get(f"/var/{owner}")
    assert resp.status_code == 200
    data = resp.json()
    assert "var" in data and isinstance(data["var"], dict)


@pytest.mark.parametrize("days,confidence", [(10, 0.9), (30, 0.99)])
def test_var_endpoint_params(client, days, confidence):
    if backend_config.offline_mode:
        pytest.skip("VaR endpoint requires data unavailable in offline mode")
    owners = _get_owners(client)
    assert owners, "No owners returned"
    owner = owners[0]["owner"]
    resp = client.get(f"/var/{owner}?days={days}&confidence={confidence}")
    assert resp.status_code == 200
    data = resp.json()
    assert "var" in data
    var = data["var"]
    assert var.get("window_days") == days
    assert var.get("confidence") == confidence
