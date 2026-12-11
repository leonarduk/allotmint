import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.common.errors import OwnerNotFoundError
from backend.common.rebalance import suggest_trades


def test_suggest_trades_valid_target_sum():
    actual = {"AAA": 100.0, "BBB": 50.0}
    target = {"AAA": 0.5, "BBB": 0.5}
    trades = suggest_trades(actual, target)
    assert trades == [
        {"ticker": "AAA", "action": "sell", "amount": 25.0},
        {"ticker": "BBB", "action": "buy", "amount": 25.0},
    ]


def test_suggest_trades_invalid_target_sum():
    actual = {"AAA": 100.0}
    target = {"AAA": 0.9}
    with pytest.raises(ValueError):
        suggest_trades(actual, target)


def test_suggest_trades_negative_target_weight():
    actual = {"AAA": 100.0, "BBB": 50.0}
    target = {"AAA": -0.1, "BBB": 1.1}
    with pytest.raises(ValueError, match="AAA"):
        suggest_trades(actual, target)


def test_suggest_trades_target_weight_over_one():
    actual = {"AAA": 100.0, "BBB": 50.0}
    target = {"AAA": 1.5, "BBB": -0.5}
    with pytest.raises(ValueError, match="AAA"):
        suggest_trades(actual, target)


# ---------------------------------------------------------------- #9446 routes


def _owner_client(monkeypatch, tmp_path, portfolio=None):
    from backend.routes import rebalance as rebalance_route

    (tmp_path / "alex").mkdir()
    portfolio = portfolio or {
        "accounts": [
            {
                "account_type": "ISA",
                "_account_stem": "isa",
                "holdings": [
                    {"ticker": "CASH.GBP", "market_value_gbp": 200.0, "instrument_type": "Cash"},
                    {"ticker": "EQ1", "market_value_gbp": 800.0, "asset_class": "equity"},
                ],
            }
        ]
    }

    def fake_build(owner, root, **kwargs):
        # The plan's account ids are file stems, so the route must ask for them.
        assert kwargs.get("include_account_stem") is True
        return portfolio

    monkeypatch.setattr(rebalance_route.portfolio_mod, "build_owner_portfolio", fake_build)
    app = FastAPI()
    app.include_router(rebalance_route.router)
    app.state.accounts_root = tmp_path
    return TestClient(app)


def test_policy_put_get_round_trip(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    assert client.get("/rebalance/alex/policy").json() == {"targets": {}, "tolerance_pct": 5.0}

    resp = client.put("/rebalance/alex/policy", json={"targets": {"equity": 60, "bond": 40}, "tolerance_pct": 3})
    assert resp.status_code == 200
    assert client.get("/rebalance/alex/policy").json() == {
        "targets": {"equity": 60.0, "bond": 40.0},
        "tolerance_pct": 3.0,
    }


def test_policy_put_rejects_targets_not_summing_to_100(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    resp = client.put("/rebalance/alex/policy", json={"targets": {"equity": 60}})
    assert resp.status_code == 400
    assert "100%" in resp.json()["detail"]


def test_plan_uses_stored_policy(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    client.put("/rebalance/alex/policy", json={"targets": {"equity": 50, "bond": 50}})
    plan = client.get("/rebalance/alex/plan").json()
    assert plan["total_value"] == 1000.0
    assert [(t["account"], t["action"], t["asset_class"], t["amount"]) for t in plan["trades"]] == [
        ("ISA", "sell", "equity", 300.0),
        ("ISA", "buy", "bond", 500.0),
    ]


def test_plan_says_when_its_stored_prices_are_from(monkeypatch, tmp_path):
    portfolio = {
        "accounts": [
            {
                "account_type": "ISA",
                "_account_stem": "isa",
                "holdings": [
                    {"ticker": "EQ1", "units": 1, "market_value_gbp": 800.0, "last_price_date": "2026-09-16"},
                ],
            }
        ]
    }
    client = _owner_client(monkeypatch, tmp_path, portfolio)
    plan = client.get("/rebalance/alex/plan").json()
    assert plan["price_times"] == {"quote_time": None, "close_date": "2026-09-16"}


def test_new_cash_route(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    client.put("/rebalance/alex/policy", json={"targets": {"equity": 50, "bond": 50}})
    resp = client.get("/rebalance/alex/new-cash", params={"amount": 100, "account": "isa"})
    assert resp.status_code == 200
    assert [(t["asset_class"], t["amount"]) for t in resp.json()["trades"]] == [("bond", 100.0)]

    resp = client.get("/rebalance/alex/new-cash", params={"amount": 100, "account": "7"})
    assert resp.status_code == 400


def test_owner_routes_unknown_owner_returns_404(monkeypatch, tmp_path):
    from fastapi.responses import JSONResponse

    from backend.common.errors import AppError

    client = _owner_client(monkeypatch, tmp_path)
    # Mirror the app-level AppError handler (backend/bootstrap/middleware.py).
    client.app.add_exception_handler(
        AppError,
        lambda request, exc: JSONResponse(status_code=exc.status_code, content={"detail": exc.safe_detail}),
    )
    for method, path in [
        ("get", "/rebalance/nobody/policy"),
        ("get", "/rebalance/nobody/plan"),
        ("get", "/rebalance/nobody/new-cash?amount=1&account=0"),
    ]:
        assert getattr(client, method)(path).status_code == 404, path
    assert client.put("/rebalance/nobody/policy", json={"targets": {}}).status_code == 404


def test_policy_put_refuses_corrupt_settings_file(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    (tmp_path / "alex" / "settings.json").write_text("{not json")
    resp = client.put("/rebalance/alex/policy", json={"targets": {"equity": 100}})
    assert resp.status_code == 409
    assert (tmp_path / "alex" / "settings.json").read_text() == "{not json"


def test_sub_class_policy_round_trips_and_plans(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    resp = client.put("/rebalance/alex/policy", json={"targets": {"equity": 60, "long_gilts": 20, "gold": 20}})
    assert resp.status_code == 200
    plan = client.get("/rebalance/alex/plan").json()
    assert [row["asset_class"] for row in plan["classes"]] == ["equity", "long_gilts", "cash", "gold"]
    rows = {row["asset_class"]: row for row in plan["classes"]}
    # Every row carries its positions; a targeted class with none held has an empty list.
    assert all(isinstance(row["holdings"], list) for row in rows.values())
    assert {"ticker", "name", "account_id", "account", "value_gbp", "pct"} <= set(rows["equity"]["holdings"][0])
    assert rows["equity"]["holdings"][0]["account_id"] == "isa"
    totals = {row["asset_class"]: row for row in plan["class_totals"]}
    assert totals["equity"]["target_pct"] == 60.0
    assert {"label", "current_value", "current_pct", "drift_pct", "holdings"} <= set(totals["equity"])
    resp = client.get("/rebalance/alex/new-cash", params={"amount": 100, "account": "isa"})
    assert {t["asset_class"] for t in resp.json()["trades"]} <= {"long_gilts", "gold"}

    resp = client.put("/rebalance/alex/policy", json={"targets": {"bond": 50, "long_gilts": 50}})
    assert resp.status_code == 400
    assert "either as a whole or by sub-class" in resp.json()["detail"]


def test_policy_put_keeps_cash_with_short_gilts_when_the_body_omits_it(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    body = {"targets": {"equity": 80, "short_gilts": 20}, "cash_with_short_gilts": True}
    assert client.put("/rebalance/alex/policy", json=body).json()["cash_with_short_gilts"] is True

    # A client that only sends targets (copying plan targets, say) keeps the saved flag...
    kept = client.put("/rebalance/alex/policy", json={"targets": {"equity": 70, "short_gilts": 30}})
    assert kept.json()["cash_with_short_gilts"] is True
    # ...including when the new targets have a bond sub-class but no short-gilt target (#11493)...
    kept = client.put("/rebalance/alex/policy", json={"targets": {"equity": 80, "intermediate_gilts": 20}})
    assert kept.json()["cash_with_short_gilts"] is True
    # ...but it is dropped once Bond is no longer targeted by sub-class.
    dropped = client.put("/rebalance/alex/policy", json={"targets": {"equity": 60, "bond": 40}})
    assert "cash_with_short_gilts" not in dropped.json()


def test_policy_put_turns_cash_with_short_gilts_off_when_sent_false(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    body = {"targets": {"equity": 80, "short_gilts": 20}, "cash_with_short_gilts": True}
    client.put("/rebalance/alex/policy", json=body)
    off = client.put("/rebalance/alex/policy", json={**body, "cash_with_short_gilts": False})
    assert "cash_with_short_gilts" not in off.json()
    assert "cash_with_short_gilts" not in client.get("/rebalance/alex/policy").json()


def test_policy_put_rejects_cash_with_short_gilts_without_the_sleeve(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    resp = client.put("/rebalance/alex/policy", json={"targets": {"equity": 100}, "cash_with_short_gilts": True})
    assert resp.status_code == 400
    assert "only when Bond is targeted by sub-class" in resp.json()["detail"]


def test_policy_put_keeps_commodity_equities_flag_when_the_body_omits_it(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    body = {"targets": {"equity": 80, "gold": 20}, "commodity_equities_as_commodity": False}
    assert client.put("/rebalance/alex/policy", json=body).json()["commodity_equities_as_commodity"] is False

    kept = client.put("/rebalance/alex/policy", json={"targets": {"equity": 70, "commodity": 30}})
    assert kept.json()["commodity_equities_as_commodity"] is False

    back_on = client.put("/rebalance/alex/policy", json={**body, "commodity_equities_as_commodity": True})
    assert "commodity_equities_as_commodity" not in back_on.json()
    assert "commodity_equities_as_commodity" not in client.get("/rebalance/alex/policy").json()


def test_policy_put_keeps_group_positions_flag_when_the_body_omits_it(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    body = {"targets": {"equity": 100}, "group_positions_by_ticker": False}
    assert client.put("/rebalance/alex/policy", json=body).json()["group_positions_by_ticker"] is False

    kept = client.put("/rebalance/alex/policy", json={"targets": {"equity": 100}})
    assert kept.json()["group_positions_by_ticker"] is False

    back_on = client.put("/rebalance/alex/policy", json={**body, "group_positions_by_ticker": True})
    assert "group_positions_by_ticker" not in back_on.json()


def test_select_accounts_narrows_portfolio_and_lists_all():
    from fastapi import HTTPException

    from backend.routes.rebalance import _select_accounts

    portfolio = {
        "accounts": [
            {"account_type": "ISA", "_account_stem": "isa", "value_estimate_gbp": 100.0},
            {"account_type": "SIPP", "_account_stem": "sipp", "value_estimate_gbp": 300.0},
        ],
        "total_value_estimate_gbp": 400.0,
    }
    everything = [{"id": "isa", "label": "ISA"}, {"id": "sipp", "label": "SIPP"}]

    same, available = _select_accounts(portfolio, None)
    assert same is portfolio and available == everything

    narrowed, available = _select_accounts(portfolio, "sipp")
    assert [a["_account_stem"] for a in narrowed["accounts"]] == ["sipp"]
    assert narrowed["total_value_estimate_gbp"] == 300.0
    assert available == everything

    both, _ = _select_accounts(portfolio, "isa,sipp")
    assert len(both["accounts"]) == 2

    with pytest.raises(HTTPException) as exc:
        _select_accounts(portfolio, "nope")
    assert exc.value.status_code == 400


def test_plan_route_accepts_accounts_filter(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    plan = client.get("/rebalance/alex/plan", params={"accounts": "isa"}).json()
    assert plan["available_accounts"] == [{"id": "isa", "label": "ISA"}]
    assert client.get("/rebalance/alex/plan", params={"accounts": "zzz"}).status_code == 400


def test_plan_route_accounts_filter_narrows_plan_body(monkeypatch, tmp_path):
    portfolio = {
        "accounts": [
            {
                "account_type": "ISA",
                "_account_stem": "isa",
                "value_estimate_gbp": 1000.0,
                "holdings": [
                    {"ticker": "CASH.GBP", "market_value_gbp": 200.0, "instrument_type": "Cash"},
                    {"ticker": "EQ1", "market_value_gbp": 800.0, "asset_class": "equity"},
                ],
            },
            {
                "account_type": "SIPP",
                "_account_stem": "sipp",
                "value_estimate_gbp": 1000.0,
                "holdings": [
                    {"ticker": "BND1", "market_value_gbp": 1000.0, "asset_class": "bond"},
                ],
            },
        ],
        "total_value_estimate_gbp": 2000.0,
    }
    client = _owner_client(monkeypatch, tmp_path, portfolio)
    client.put("/rebalance/alex/policy", json={"targets": {"equity": 50, "bond": 50}})

    full = client.get("/rebalance/alex/plan").json()
    narrowed = client.get("/rebalance/alex/plan", params={"accounts": "isa"}).json()

    # available_accounts always lists everything; the plan body must follow the filter.
    assert narrowed["available_accounts"] == full["available_accounts"]
    assert len(full["available_accounts"]) == 2
    assert full["total_value"] == 2000.0
    assert narrowed["total_value"] == 1000.0

    def summary(plan):
        return [(t["account_id"], t["action"], t["asset_class"], t["amount"]) for t in plan["trades"]]

    # Whole portfolio: SIPP's bonds offset ISA's, so the only trade is topping up equity.
    assert summary(full) == [("isa", "buy", "equity", 200.0)]
    # ISA alone: it is measured against the targets on its own.
    assert summary(narrowed) == [("isa", "sell", "equity", 300.0), ("isa", "buy", "bond", 500.0)]
    narrowed_holdings = {h["account_id"] for row in narrowed["classes"] for h in row["holdings"]}
    assert narrowed_holdings == {"isa"}


def test_new_cash_route_accepts_accounts_filter(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    client.put("/rebalance/alex/policy", json={"targets": {"equity": 50, "bond": 50}})
    params = {"amount": 100, "account": "isa", "accounts": "isa"}
    assert client.get("/rebalance/alex/new-cash", params=params).status_code == 200
    assert client.get("/rebalance/alex/new-cash", params={**params, "accounts": "zzz"}).status_code == 400


def test_plan_targets_from_another_owner(monkeypatch, tmp_path):
    client = _owner_client(monkeypatch, tmp_path)
    (tmp_path / "joe").mkdir()
    client.put("/rebalance/alex/policy", json={"targets": {"equity": 50, "bond": 50}})
    client.put("/rebalance/joe/policy", json={"targets": {"equity": 100}})

    plan = client.get("/rebalance/joe/plan", params={"targets_from": "alex"}).json()
    assert plan["policy"]["targets"] == {"equity": 50.0, "bond": 50.0}
    assert {r["asset_class"]: r["target_pct"] for r in plan["classes"]}["equity"] == 50.0
    # Joe's own targets are untouched.
    assert client.get("/rebalance/joe/policy").json()["targets"] == {"equity": 100.0}

    with pytest.raises(OwnerNotFoundError):
        client.get("/rebalance/joe/plan", params={"targets_from": "nobody"})


def test_plan_targets_from_requires_access_to_that_owner(monkeypatch, tmp_path):
    from fastapi import HTTPException

    from backend.routes import rebalance as rebalance_route

    client = _owner_client(monkeypatch, tmp_path)
    (tmp_path / "joe").mkdir()

    def only_joe(identity, owner, root):
        if owner != "joe":
            raise HTTPException(status_code=403, detail="Forbidden")

    monkeypatch.setattr(rebalance_route, "ensure_owner_access", only_joe)
    assert client.get("/rebalance/joe/plan").status_code == 200
    assert client.get("/rebalance/joe/plan", params={"targets_from": "alex"}).status_code == 403


def test_plan_positions_carry_days_held(monkeypatch, tmp_path):
    """Positions get held_since/days_held from the account's ledger, null when undatable (#11862)."""
    import json
    from datetime import date, timedelta

    client = _owner_client(monkeypatch, tmp_path)
    bought = date.today() - timedelta(days=100)
    (tmp_path / "alex" / "isa_transactions.json").write_text(
        json.dumps({"transactions": [{"type": "BUY", "ticker": "EQ1", "date": bought.isoformat(), "units": 5}]}),
        encoding="utf-8",
    )
    client.put("/rebalance/alex/policy", json={"targets": {"equity": 50, "bond": 50}})
    plan = client.get("/rebalance/alex/plan").json()
    positions = [p for row in plan["classes"] for p in row.get("holdings", [])]
    eq = next(p for p in positions if p["ticker"] == "EQ1")
    assert (eq["days_held"], eq["held_since"]) == (100, bought.isoformat())
    assert eq["accounts"][0]["days_held"] == 100
    cash = [p for p in positions if p["ticker"] == "CASH.GBP"]
    assert all(p["days_held"] is None for p in cash)
