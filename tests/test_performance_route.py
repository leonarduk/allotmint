from __future__ import annotations

import datetime as dt

import pytest
from fastapi.testclient import TestClient

from backend.common import portfolio_utils
from backend.local_api.main import app


def _auth_client():
    client = TestClient(app)
    token = client.post("/token", json={"id_token": "good"}).json()["access_token"]
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client


@pytest.mark.parametrize(
    "path, func_name, expected_args, expected_kwargs, result_key, return_value, extra_keys",
    [
        (
            "/performance/alice/alpha?benchmark=SPY&days=30",
            "compute_alpha_vs_benchmark",
            ("alice", "SPY", 30),
            {"include_breakdown": True, "pricing_date": None},
            "alpha_vs_benchmark",
            (
                1.23,
                {
                    "series": [
                        {
                            "date": "2024-01-01",
                            "portfolio_cumulative_return": 0.1,
                            "benchmark_cumulative_return": 0.05,
                            "excess_cumulative_return": 0.05,
                        }
                    ],
                    "portfolio_cumulative_return": 0.1,
                    "benchmark_cumulative_return": 0.05,
                },
            ),
            [
                "series",
                "portfolio_cumulative_return",
                "benchmark_cumulative_return",
            ],
        ),
        (
            "/performance/alice/tracking-error?benchmark=SPY&days=30",
            "compute_tracking_error",
            ("alice", "SPY", 30),
            {"include_breakdown": True, "pricing_date": None},
            "tracking_error",
            (
                2.34,
                {
                    "active_returns": [
                        {
                            "date": "2024-01-02",
                            "portfolio_return": 0.01,
                            "benchmark_return": 0.005,
                            "active_return": 0.005,
                        }
                    ],
                    "daily_active_standard_deviation": 0.15,
                },
            ),
            ["active_returns", "daily_active_standard_deviation"],
        ),
        (
            "/performance/alice/max-drawdown?days=30",
            "compute_max_drawdown",
            ("alice", 30),
            {"include_breakdown": True, "pricing_date": None},
            "max_drawdown",
            (
                -5.0,
                {
                    "series": [
                        {
                            "date": "2024-01-01",
                            "portfolio_value": 100.0,
                            "running_max": 100.0,
                            "drawdown": 0.0,
                        }
                    ],
                    "peak": {"date": "2024-01-01", "value": 100.0},
                    "trough": {
                        "date": "2024-01-01",
                        "value": 95.0,
                        "drawdown": -0.05,
                    },
                },
            ),
            ["series", "peak", "trough"],
        ),
        (
            "/performance/alice/twr?days=90",
            "compute_time_weighted_return",
            ("alice", 90),
            {"pricing_date": None},
            "time_weighted_return",
            0.12,
            [],
        ),
    ],
)
def test_owner_metrics_success(
    path,
    func_name,
    expected_args,
    expected_kwargs,
    result_key,
    return_value,
    extra_keys,
    monkeypatch,
):
    def fake(*args, **kwargs):
        assert args == expected_args
        assert kwargs == expected_kwargs
        return return_value

    monkeypatch.setattr(portfolio_utils, func_name, fake)
    client = _auth_client()
    resp = client.get(path)
    assert resp.status_code == 200
    data = resp.json()
    assert data["owner"] == "alice"
    if "benchmark" in data:
        assert data["benchmark"] == "SPY"
    if isinstance(return_value, tuple):
        expected_val = return_value[0]
        assert data[result_key] == pytest.approx(expected_val)
        breakdown = return_value[1]
        for key in extra_keys:
            assert data[key] == breakdown.get(key)
    else:
        assert data[result_key] == pytest.approx(return_value)


@pytest.mark.parametrize(
    "result, reason",
    [
        ({"xirr": 0.34, "xirr_unavailable_reason": None, "missing_members": []}, None),
        (
            {"xirr": None, "xirr_unavailable_reason": "insufficient_cash_flows", "missing_members": []},
            "insufficient_cash_flows",
        ),
    ],
)
def test_owner_xirr_returns_value_and_reason(result, reason, monkeypatch):
    """#7214: ``/xirr`` says why the figure is null, so the page can explain its N/A."""

    def fake(*args, **kwargs):
        assert args == ("alice", 180)
        assert kwargs == {"pricing_date": None}
        return result

    monkeypatch.setattr(portfolio_utils, "compute_xirr_result", fake)
    resp = _auth_client().get("/performance/alice/xirr?days=180")
    assert resp.status_code == 200
    assert resp.json() == {"owner": "alice", "xirr": result["xirr"], "xirr_unavailable_reason": reason}


@pytest.mark.parametrize(
    "path, func_name, expected_args, expected_kwargs",
    [
        (
            "/performance/missing/alpha",
            "compute_alpha_vs_benchmark",
            ("missing", "VWRL.L", 365),
            {"include_breakdown": True, "pricing_date": None},
        ),
        (
            "/performance/missing/tracking-error",
            "compute_tracking_error",
            ("missing", "VWRL.L", 365),
            {"include_breakdown": True, "pricing_date": None},
        ),
        (
            "/performance/missing/max-drawdown",
            "compute_max_drawdown",
            ("missing", 365),
            {"include_breakdown": True, "pricing_date": None},
        ),
        (
            "/performance/missing/twr",
            "compute_time_weighted_return",
            ("missing", 365),
            {"pricing_date": None},
        ),
        (
            "/performance/missing/xirr",
            "compute_xirr_result",
            ("missing", 365),
            {"pricing_date": None},
        ),
        (
            "/performance/missing/total-return",
            "compute_total_return",
            ("missing", 365),
            {"pricing_date": None},
        ),
    ],
)
def test_owner_metrics_not_found(path, func_name, expected_args, expected_kwargs, monkeypatch, caplog):
    def fake(*args, **kwargs):
        assert args == expected_args
        assert kwargs == expected_kwargs
        raise FileNotFoundError

    monkeypatch.setattr(portfolio_utils, func_name, fake)
    client = _auth_client()

    with caplog.at_level("INFO", logger="backend.errors"):
        resp = client.get(path)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Owner not found"
    record = caplog.records[-1]
    assert record.error_code == "owner_not_found"
    assert record.error_category == "client"
    assert record.status_code == 404
    assert record.path == path.rsplit("?", 1)[0]


@pytest.mark.parametrize(
    "result, expected_gbp, expected_pct",
    [
        ({"total_return_gbp": 30.0, "total_return_pct": 0.03}, 30.0, 0.03),
        (None, None, None),  # no transaction ledger
    ],
)
def test_owner_total_return(result, expected_gbp, expected_pct, monkeypatch):
    def fake(owner, days, *, pricing_date):
        assert (owner, days, pricing_date) == ("alice", 90, None)
        return result

    monkeypatch.setattr(portfolio_utils, "compute_total_return", fake)
    gain = {"period_gain_gbp": expected_gbp}
    monkeypatch.setattr(portfolio_utils, "compute_period_gain", lambda *a, **k: gain)
    client = _auth_client()

    resp = client.get("/performance/alice/total-return?days=90")

    assert resp.status_code == 200
    assert resp.json() == {
        "owner": "alice",
        "days": 90,
        "total_return_gbp": expected_gbp,
        "total_return_pct": expected_pct,
        "period_gain_gbp": expected_gbp,
    }


def test_owner_account_total_returns(monkeypatch):
    accounts = [{"account_type": "ISA", "total_return_gbp": 30.0, "total_return_pct": 0.03}]

    def fake(owner, days, *, pricing_date):
        assert (owner, days, pricing_date) == ("alice", 90, None)
        return accounts

    monkeypatch.setattr(portfolio_utils, "compute_account_total_returns", fake)
    client = _auth_client()

    resp = client.get("/performance/alice/total-return/accounts?days=90")

    assert resp.status_code == 200
    assert resp.json() == {"owner": "alice", "days": 90, "accounts": accounts}


def test_owner_account_total_returns_unknown_owner(monkeypatch):
    def fake(*args, **kwargs):
        raise FileNotFoundError

    monkeypatch.setattr(portfolio_utils, "compute_account_total_returns", fake)

    resp = _auth_client().get("/performance/missing/total-return/accounts")

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Owner not found"


def test_owner_metrics_with_as_of(monkeypatch):
    captured: dict[str, dt.date | None] = {}

    def fake(owner, benchmark, days, *, include_breakdown, pricing_date):
        assert owner == "alice"
        assert benchmark == "SPY"
        assert days == 365
        assert include_breakdown is True
        captured["pricing_date"] = pricing_date
        return 0.42, {"series": []}

    monkeypatch.setattr(portfolio_utils, "compute_alpha_vs_benchmark", fake)
    client = _auth_client()
    resp = client.get(
        "/performance/alice/alpha",
        params={"benchmark": "SPY", "as_of": "2024-09-08"},
    )
    assert resp.status_code == 200
    assert captured["pricing_date"] == dt.date(2024, 9, 6)


def test_owner_metrics_future_date_rejected(monkeypatch):
    client = _auth_client()
    resp = client.get(
        "/performance/alice/alpha",
        params={"as_of": (dt.date.today() + dt.timedelta(days=1)).isoformat()},
    )
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Date cannot be in the future"


@pytest.mark.parametrize(
    "path, func_name, expected_args, expected_kwargs, result_key, return_value, extra_keys",
    [
        (
            "/performance-group/demo/alpha?benchmark=SPY&days=30",
            "compute_group_alpha_vs_benchmark",
            ("demo", "SPY", 30),
            {"include_breakdown": True, "pricing_date": None},
            "alpha_vs_benchmark",
            (
                0.5,
                {
                    "series": [],
                    "portfolio_cumulative_return": 0.2,
                    "benchmark_cumulative_return": -0.3,
                },
            ),
            [
                "series",
                "portfolio_cumulative_return",
                "benchmark_cumulative_return",
            ],
        ),
        (
            "/performance-group/demo/tracking-error?benchmark=SPY&days=30",
            "compute_group_tracking_error",
            ("demo", "SPY", 30),
            {"include_breakdown": True, "pricing_date": None},
            "tracking_error",
            (
                0.7,
                {
                    "active_returns": [],
                    "daily_active_standard_deviation": 0.2,
                },
            ),
            ["active_returns", "daily_active_standard_deviation"],
        ),
        (
            "/performance-group/demo/max-drawdown?days=30",
            "compute_group_max_drawdown",
            ("demo", 30),
            {"include_breakdown": True, "pricing_date": None},
            "max_drawdown",
            (
                -1.0,
                {
                    "series": [],
                    "peak": None,
                    "trough": None,
                },
            ),
            ["series", "peak", "trough"],
        ),
    ],
)
def test_group_metrics_success(
    path,
    func_name,
    expected_args,
    expected_kwargs,
    result_key,
    return_value,
    extra_keys,
    monkeypatch,
):
    def fake(*args, **kwargs):
        assert args == expected_args
        assert kwargs == expected_kwargs
        return return_value

    monkeypatch.setattr(portfolio_utils, func_name, fake)
    client = _auth_client()
    resp = client.get(path)
    assert resp.status_code == 200
    data = resp.json()
    assert data["group"] == "demo"
    if "benchmark" in data:
        assert data["benchmark"] == "SPY"
    expected_val = return_value[0]
    assert data[result_key] == pytest.approx(expected_val)
    breakdown = return_value[1]
    for key in extra_keys:
        assert data[key] == breakdown.get(key)


@pytest.mark.parametrize(
    "path, func_name, expected_args, expected_kwargs",
    [
        (
            "/performance-group/missing/alpha",
            "compute_group_alpha_vs_benchmark",
            ("missing", "VWRL.L", 365),
            {"include_breakdown": True, "pricing_date": None},
        ),
        (
            "/performance-group/missing/tracking-error",
            "compute_group_tracking_error",
            ("missing", "VWRL.L", 365),
            {"include_breakdown": True, "pricing_date": None},
        ),
        (
            "/performance-group/missing/max-drawdown",
            "compute_group_max_drawdown",
            ("missing", 365),
            {"include_breakdown": True, "pricing_date": None},
        ),
    ],
)
def test_group_metrics_not_found(path, func_name, expected_args, expected_kwargs, monkeypatch):
    def fake(*args, **kwargs):
        assert args == expected_args
        assert kwargs == expected_kwargs
        raise FileNotFoundError

    monkeypatch.setattr(portfolio_utils, func_name, fake)
    client = _auth_client()
    resp = client.get(path)
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Group not found"


def test_owner_performance_success(monkeypatch):
    def fake(owner, *, days, include_cash, pricing_date=None, ledger_cumulative_return=False):
        assert owner == "alice"
        assert days == 30
        assert include_cash is False
        assert pricing_date is None
        # The route asks for the ledger total-return basis (#10128).
        assert ledger_cumulative_return is True
        return {
            "total_return": 9.9,
            "reporting_date": "2024-03-01",
            "previous_date": "2024-02-29",
        }

    monkeypatch.setattr(portfolio_utils, "compute_owner_performance", fake)
    client = _auth_client()
    resp = client.get("/performance/alice?days=30&exclude_cash=true")
    assert resp.status_code == 200
    assert resp.json() == {
        "owner": "alice",
        "total_return": 9.9,
        "reporting_date": "2024-03-01",
        "previous_date": "2024-02-29",
    }


def test_owner_performance_not_found(monkeypatch):
    def fake(owner, *, days, include_cash, pricing_date=None, ledger_cumulative_return=False):
        assert owner == "missing"
        assert days == 365
        assert include_cash is True
        assert pricing_date is None
        raise FileNotFoundError

    monkeypatch.setattr(portfolio_utils, "compute_owner_performance", fake)
    client = _auth_client()
    resp = client.get("/performance/missing")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Owner not found"


def test_owner_holdings_success(monkeypatch):
    expected_rows = [
        {"ticker": "PFE", "value": 1234.56},
        {"ticker": "TSLA", "value": 789.01},
    ]

    def fake(owner, date):
        assert owner == "alice"
        assert date == "2024-01-31"
        return expected_rows

    monkeypatch.setattr(portfolio_utils, "portfolio_value_breakdown", fake)
    client = _auth_client()
    resp = client.get("/performance/alice/holdings", params={"date": "2024-01-31"})
    assert resp.status_code == 200
    assert resp.json() == {
        "owner": "alice",
        "date": "2024-01-31",
        "holdings": expected_rows,
    }


def test_owner_holdings_bad_request(monkeypatch):
    def fake(owner, date):
        assert owner == "alice"
        assert date == "2024-01-31"
        raise ValueError("Invalid date")

    monkeypatch.setattr(portfolio_utils, "portfolio_value_breakdown", fake)
    client = _auth_client()
    resp = client.get("/performance/alice/holdings", params={"date": "2024-01-31"})
    assert resp.status_code == 400
    assert resp.json() == {"detail": "Invalid date"}


def test_returns_compare_success(monkeypatch):
    def fake_cagr(owner, days):
        assert owner == "alice"
        assert days == 180
        return 0.11

    def fake_cash(owner, days):
        assert owner == "alice"
        assert days == 180
        return 0.03

    monkeypatch.setattr(portfolio_utils, "compute_cagr", fake_cagr)
    monkeypatch.setattr(portfolio_utils, "compute_cash_apy", fake_cash)
    client = _auth_client()
    resp = client.get("/returns/compare", params={"owner": "alice", "days": 180})
    assert resp.status_code == 200
    assert resp.json() == {"owner": "alice", "cagr": 0.11, "cash_apy": 0.03}


def test_returns_compare_not_found(monkeypatch):
    def fake(owner, days):
        assert owner == "missing"
        raise FileNotFoundError

    monkeypatch.setattr(portfolio_utils, "compute_cagr", fake)
    monkeypatch.setattr(portfolio_utils, "compute_cash_apy", fake)
    client = _auth_client()
    resp = client.get("/returns/compare", params={"owner": "missing"})
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Owner not found"
