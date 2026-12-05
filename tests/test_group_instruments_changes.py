import datetime as dt

import pytest  # needed for fixtures
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common import group_portfolio, instrument_api, portfolio_utils
from backend.common.constants import PRICE_CHANGE_WINDOWS


@pytest.fixture
def client():
    app = create_app()
    client = TestClient(app)
    token = client.post("/token", json={"id_token": "good"}).json()["access_token"]
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client


def test_group_instruments_populates_change_fields(monkeypatch, client):
    portfolio = {
        "accounts": [
            {
                "account_type": "TEST",
                "holdings": [{"ticker": "AAA.L", "units": 1.0, "cost_gbp": 90.0}],
            }
        ]
    }
    monkeypatch.setattr(group_portfolio, "build_group_portfolio", lambda slug, **_: portfolio)
    monkeypatch.setattr(portfolio_utils, "_PRICE_SNAPSHOT", {"AAA.L": {"last_price": 100.0}})
    monkeypatch.setattr(
        instrument_api,
        "price_change_pct",
        lambda t, d: {7: 5.0, 30: 10.0, 90: 15.0, 180: 17.5, 365: 20.0}.get(d),
    )
    resp = client.get("/portfolio-group/testslug/instruments")
    assert resp.status_code == 200
    instruments = resp.json()
    assert instruments[0]["change_7d_pct"] == 5.0
    assert instruments[0]["change_30d_pct"] == 10.0
    assert instruments[0]["change_90d_pct"] == 15.0
    assert instruments[0]["change_180d_pct"] == 17.5
    assert instruments[0]["change_1y_pct"] == 20.0


@pytest.mark.parametrize("history_days, expected", [(200, 25.0), (100, None)])
def test_six_month_change_needs_history_back_to_the_window_start(monkeypatch, history_days, expected):
    today = dt.date.today()
    first_day = today - dt.timedelta(days=history_days)

    def close_on(_sym, _ex, day):
        if day < first_day:
            return None
        return 125.0 if day > today - dt.timedelta(days=30) else 100.0

    monkeypatch.setattr(instrument_api, "_resolve_full_ticker", lambda *_: ("AAA", "L"))
    monkeypatch.setattr(instrument_api, "_close_on", close_on)

    result = instrument_api.price_change_pct("AAA.L", PRICE_CHANGE_WINDOWS["change_180d_pct"])

    assert result == (None if expected is None else pytest.approx(expected))


def test_group_instruments_blanks_changes_for_a_past_date(monkeypatch, client):
    """The % changes end today, so they must not be shown against a past date (#11628)."""
    portfolio = {"accounts": [{"account_type": "TEST", "holdings": [{"ticker": "AAA.L", "units": 1.0}]}]}
    monkeypatch.setattr(group_portfolio, "build_group_portfolio", lambda slug, **_: portfolio)
    monkeypatch.setattr(instrument_api, "price_change_pct", lambda t, d: 5.0)

    resp = client.get("/portfolio-group/testslug/instruments?as_of=2024-01-05")

    assert resp.status_code == 200
    row = resp.json()[0]
    assert {key: row[key] for key in PRICE_CHANGE_WINDOWS} == dict.fromkeys(PRICE_CHANGE_WINDOWS)
