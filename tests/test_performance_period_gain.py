"""Pounds gained over a window, for the gain/loss card (#11953)."""

from __future__ import annotations

from dataclasses import replace
from datetime import date

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from backend.common import ledger_performance as lp
from backend.common import portfolio_utils as pu

END = date(2026, 3, 31)


def _perf():
    """£10,000 in before the window; £5,000 paid in, £2,000 out and £100 interest inside it."""
    transactions = [
        {"date": "2026-02-02", "type": "DEPOSIT", "amount_minor": 1_000_000},
        {"date": "2026-03-10", "type": "DEPOSIT", "amount_minor": 500_000},
        {"date": "2026-03-12", "type": "WITHDRAWAL", "amount_minor": 200_000},
        {"date": "2026-03-16", "type": "INTEREST", "amount_minor": 10_000},
    ]
    ledger = lp.AccountLedger("isa", transactions, trade_cash=True)
    no_prices = lambda key, start, end: pd.Series(dtype=float)  # noqa: E731
    return lp.build_ledger_performance([ledger], END, price_loader=no_prices)


def _stub(monkeypatch, perf, *, value=13_100.0, missing=()):
    monkeypatch.setattr(pu, "_rebuilt_performance", lambda *a, **k: (perf, list(missing)))
    portfolio = {"total_value_estimate_gbp": value}
    monkeypatch.setattr(pu, "_performance_portfolio", lambda *a, **k: portfolio)


def test_money_paid_in_or_withdrawn_is_not_gain(monkeypatch):
    _stub(monkeypatch, _perf())

    result = pu.compute_period_gain("alice", 30)

    assert result == {
        "period_gain_gbp": 100.0,
        "period_gain_unavailable_reason": None,
        "period_gain_since": None,
    }


def test_a_history_shorter_than_the_window_says_when_it_starts(monkeypatch):
    _stub(monkeypatch, _perf())

    result = pu.compute_period_gain("alice", 365)

    assert result["period_gain_gbp"] == 100.0
    assert result["period_gain_since"] == "2026-02-02"


@pytest.mark.parametrize(
    ("perf", "value", "missing", "reason"),
    [
        (None, 13_100.0, (), "no_ledger"),
        (_perf(), 13_100.0, ("bob",), "missing_members"),
        (_perf(), 20_000.0, (), "partial_history"),
        (_perf(), 0.0, (), "partial_history"),
    ],
)
def test_no_figure_when_the_history_cannot_support_one(monkeypatch, perf, value, missing, reason):
    _stub(monkeypatch, perf, value=value, missing=missing)

    result = pu.compute_period_gain("family", 365, group=True)

    assert result["period_gain_gbp"] is None
    assert result["period_gain_unavailable_reason"] == reason


@pytest.mark.parametrize(
    "path",
    ["/performance-group/family/twr", "/performance/alice/total-return"],
)
def test_routes_return_the_period_gain(monkeypatch, path):
    from backend.app import create_app

    _stub(monkeypatch, _perf())
    monkeypatch.setattr(pu, "compute_total_return", lambda *a, **k: None)

    body = TestClient(create_app()).get(path).json()

    assert body["period_gain_gbp"] == 100.0
    assert body["period_gain_unavailable_reason"] is None


def test_group_twr_builds_the_ledger_and_portfolio_once(monkeypatch):
    from backend.app import create_app
    from backend.common.portfolio_cache import invalidate_performance_inputs

    perf, builds = _perf(), []

    def build_ledger(ledgers, end, **kwargs):
        builds.append("ledger")
        return replace(perf, end=end)  # as the real rebuild, which ends where asked

    def build_portfolio(*args, **kwargs):
        builds.append("portfolio")
        return {"accounts": [], "total_value_estimate_gbp": 13_100.0}

    monkeypatch.setattr(pu.group_portfolio, "group_members", lambda slug: ["alice"])
    monkeypatch.setattr(pu.group_portfolio, "build_group_portfolio", build_portfolio)
    monkeypatch.setattr(lp, "load_owner_ledgers", lambda owner: ["ledger"])
    monkeypatch.setattr(lp, "build_ledger_performance", build_ledger)
    invalidate_performance_inputs()

    body = TestClient(create_app()).get("/performance-group/family/twr").json()
    invalidate_performance_inputs()

    assert body["period_gain_gbp"] == 100.0
    assert sorted(builds) == ["ledger", "portfolio"]
