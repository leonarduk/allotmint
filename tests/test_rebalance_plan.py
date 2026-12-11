"""Tests for asset-class drift and per-account trade planning (#9446)."""

import json
import random

import pytest

from backend.common.account_identity import holds_only_cash
from backend.common.allocation_policy import (
    AllocationPolicy,
    SettingsUnreadableError,
    load_allocation_policy,
    parse_policy,
    save_allocation_policy,
)
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY
from backend.common.rebalance_plan import (
    UNCLASSIFIED,
    InsufficientCashError,
    _water_fill,
    bucket_for_policy,
    bucket_holdings,
    build_plan,
    group_by_ticker,
    latest_price_times,
    split_classes,
    suggest_account_trades,
    suggest_new_cash,
)


def _h(ticker, value, asset_class=None, instrument_type=None):
    return {
        "ticker": ticker,
        "market_value_gbp": value,
        "asset_class": asset_class,
        "instrument_type": instrument_type,
    }


def _portfolio(*accounts):
    # The route builds portfolios with include_account_stem=True; the stem
    # (here the lower-cased name) is each account's stable id (#9496).
    return {
        "accounts": [
            {"account_type": name, ACCOUNT_STEM_KEY: name.lower(), "holdings": list(holdings)}
            for name, holdings in accounts
        ]
    }


def _policy(tolerance=5.0, **targets):
    return AllocationPolicy(targets={k.replace("_", "-"): v for k, v in targets.items()}, tolerance_pct=tolerance)


def _by_account(trades):
    grouped = {}
    for trade in trades:
        grouped.setdefault(trade["account"], []).append(trade)
    return grouped


# ----------------------------------------------------------------- policy


def test_parse_policy_normalises_aliases_and_drops_zero_targets():
    policy = parse_policy({"targets": {"Equities": 60, "Fixed Income": 40, "cash": 0}, "tolerance_pct": 3})
    assert policy.targets == {"equity": 60.0, "bond": 40.0}
    assert policy.tolerance_pct == 3.0


@pytest.mark.parametrize(
    "data, match",
    [
        ({"targets": {"equity": 60, "bond": 30}}, "total 100"),
        ({"targets": {"equity": -10, "bond": 110}}, "between 0% and 100%"),
        ({"targets": {"fund": 100}}, "Unknown asset class"),
        ({"targets": {"equity": 50, "equities": 50}}, "more than once"),
        ({"targets": {"equity": 100}, "tolerance_pct": -1}, "tolerance_pct"),
    ],
)
def test_parse_policy_rejects_invalid(data, match):
    with pytest.raises(ValueError, match=match):
        parse_policy(data)


def test_parse_policy_reads_other_commodities_without_gold():
    # The #9718 key is an exact sub-class match: no gold sibling needed.
    policy = parse_policy({"targets": {"equity": 90, "other_commodities": 10}})
    assert policy.targets == {"equity": 90.0, "other_commodities": 10.0}


def test_parse_policy_reads_legacy_commodities_beside_gold_as_the_sub_class():
    # Pre-#9718 "commodities" beside gold was the "other commodities" sub-class (#9653).
    policy = parse_policy({"targets": {"equity": 85, "gold": 7.5, "commodities": 7.5}})
    assert policy.targets == {"equity": 85.0, "gold": 7.5, "other_commodities": 7.5}


@pytest.mark.parametrize("key", ["commodities", "Commodities", " commodities "])
def test_parse_policy_reads_lone_commodities_as_the_whole_class(key):
    # Without another commodity sub-class beside it, "commodities" keeps its
    # pre-#9653 meaning (the Commodity class, gold included), so a policy sent
    # through the API or hand-edited before the change is not reinterpreted.
    policy = parse_policy({"targets": {"equity": 80, key: 20}})
    assert policy.targets == {"equity": 80.0, "commodity": 20.0}


def test_parse_policy_zero_gold_still_marks_commodities_as_the_sub_class():
    policy = parse_policy({"targets": {"equity": 90, "gold": 0, "commodities": 10}})
    assert policy.targets == {"equity": 90.0, "other_commodities": 10.0}


def test_parse_policy_rejects_legacy_and_new_other_commodities_together():
    with pytest.raises(ValueError, match="more than once"):
        parse_policy({"targets": {"equity": 80, "commodities": 10, "other_commodities": 10}})


def test_saved_legacy_sub_class_policy_loads_and_saves_with_the_new_key(tmp_path):
    (tmp_path / "alex").mkdir()
    legacy = {"allocation_policy": {"targets": {"equity": 85, "gold": 7.5, "commodities": 7.5}, "tolerance_pct": 5}}
    (tmp_path / "alex" / "settings.json").write_text(json.dumps(legacy))
    policy = load_allocation_policy("alex", tmp_path)
    assert policy.targets == {"equity": 85.0, "gold": 7.5, "other_commodities": 7.5}
    stored = json.loads((tmp_path / "alex" / "settings.json").read_text())["allocation_policy"]["targets"]
    assert "commodities" in stored  # read-side migration only
    save_allocation_policy("alex", policy, tmp_path)
    stored = json.loads((tmp_path / "alex" / "settings.json").read_text())["allocation_policy"]["targets"]
    assert stored == {"equity": 85.0, "gold": 7.5, "other_commodities": 7.5}


def test_saved_whole_commodity_target_keeps_its_meaning(tmp_path):
    # Saves have always stored the canonical class key ("commodity"), never the
    # "commodities" alias, so reading "commodities" as the sub-class (#9653)
    # cannot change a policy saved by the app.
    (tmp_path / "alex").mkdir()
    save_allocation_policy("alex", parse_policy({"targets": {"Equity": 80, "Commodity": 20}}), tmp_path)
    stored = json.loads((tmp_path / "alex" / "settings.json").read_text())["allocation_policy"]["targets"]
    assert stored == {"equity": 80.0, "commodity": 20.0}
    assert load_allocation_policy("alex", tmp_path).targets == {"equity": 80.0, "commodity": 20.0}


def test_parse_policy_allows_empty_targets():
    assert parse_policy({}).targets == {}


def test_policy_round_trips_and_preserves_other_settings(tmp_path):
    owner_dir = tmp_path / "alex"
    owner_dir.mkdir()
    (owner_dir / "settings.json").write_text(json.dumps({"hold_days_min": 30}))

    save_allocation_policy("alex", _policy(4, equity=70, bond=30), tmp_path)

    stored = json.loads((owner_dir / "settings.json").read_text())
    assert stored["hold_days_min"] == 30
    loaded = load_allocation_policy("alex", tmp_path)
    assert loaded.targets == {"equity": 70.0, "bond": 30.0}
    assert loaded.tolerance_pct == 4.0


def test_load_policy_ignores_invalid_stored_policy(tmp_path):
    owner_dir = tmp_path / "alex"
    owner_dir.mkdir()
    (owner_dir / "settings.json").write_text(json.dumps({"allocation_policy": {"targets": {"equity": 10}}}))
    assert load_allocation_policy("alex", tmp_path).targets == {}


def test_save_policy_refuses_to_overwrite_corrupt_settings(tmp_path):
    owner_dir = tmp_path / "alex"
    owner_dir.mkdir()
    settings = owner_dir / "settings.json"
    settings.write_text('{"hold_days_min": 30,')  # truncated JSON

    with pytest.raises(SettingsUnreadableError):
        save_allocation_policy("alex", _policy(5, equity=100), tmp_path)
    assert settings.read_text() == '{"hold_days_min": 30,'
    # Reads degrade to "no policy" instead of failing the page.
    assert load_allocation_policy("alex", tmp_path).targets == {}


def test_load_policy_missing_owner_raises(tmp_path):
    with pytest.raises(FileNotFoundError):
        load_allocation_policy("nobody", tmp_path)


# ----------------------------------------------------------------- bucketing


def test_bucket_holdings_cash_unclassified_and_unpriced():
    holdings = bucket_holdings(
        _portfolio(
            (
                "ISA",
                [
                    _h("CASH.GBP", 100, instrument_type="Cash"),
                    _h("AAA", 300, "Equity"),
                    _h("ZZZ", None, "equity"),
                ],
            ),
            ("SIPP", [_h("BBB", 200, "bond"), _h("QQQ", 50, None)]),
        )
    )
    assert holdings.total == pytest.approx(650)
    assert holdings.class_total("cash") == pytest.approx(100)
    assert holdings.class_total("equity") == pytest.approx(300)
    assert holdings.class_total(UNCLASSIFIED) == pytest.approx(50)
    assert holdings.unpriced == ["ZZZ"]
    assert holdings.accounts[0].cash == pytest.approx(100)


def test_account_ids_are_stable_when_accounts_are_reordered():
    isa = ("ISA", [_h("EQ1", 700, "equity"), _h("BD1", 100, "bond")])
    sipp = ("SIPP", [_h("EQ2", 200, "equity"), _h("BD2", 100, "bond")])
    first = bucket_holdings(_portfolio(isa, sipp))
    reordered = bucket_holdings(_portfolio(sipp, isa))

    assert [a.id for a in first.accounts] == ["isa", "sipp"]
    assert {a.id: a.label for a in reordered.accounts} == {"isa": "ISA", "sipp": "SIPP"}

    # A new-cash request made with the id from the first plan still targets
    # the SIPP after the order changes.
    policy = _policy(5, equity=60, bond=40)
    result = suggest_new_cash(reordered, policy, 500, first.accounts[1].id)
    assert result["account"] == "SIPP"
    assert {t["ticker"] for t in result["trades"]} <= {"EQ2", "BD2"}


def test_accounts_with_the_same_type_get_distinct_ids():
    portfolio = {
        "accounts": [
            {"account_type": "ISA", ACCOUNT_STEM_KEY: "isa", "holdings": [_h("EQ1", 100, "equity")]},
            {"account_type": "ISA", ACCOUNT_STEM_KEY: "isa_2", "holdings": [_h("EQ2", 100, "equity")]},
        ]
    }
    assert [a.id for a in bucket_holdings(portfolio).accounts] == ["isa", "isa_2"]


def test_missing_account_id_raises_instead_of_using_the_index():
    with pytest.raises(ValueError, match="include_account_stem"):
        bucket_holdings({"accounts": [{"account_type": "ISA", "holdings": []}]})


def test_duplicate_account_id_raises():
    portfolio = {
        "accounts": [
            {"account_type": "ISA", ACCOUNT_STEM_KEY: "isa", "holdings": []},
            {"account_type": "SIPP", ACCOUNT_STEM_KEY: "isa", "holdings": []},
        ]
    }
    with pytest.raises(ValueError, match="Duplicate account id 'isa'"):
        bucket_holdings(portfolio)


def test_plan_without_policy_shows_current_weights_only():
    plan = build_plan(_portfolio(("ISA", [_h("AAA", 750, "equity"), _h("CASH.GBP", 250)])), AllocationPolicy())
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["equity"]["current_pct"] == 75.0
    assert rows["equity"]["target_pct"] is None
    assert rows["equity"]["in_band"] is None
    assert plan["trades"] == []


def test_unclassified_bucket_is_reported_not_dropped():
    plan = build_plan(
        _portfolio(("ISA", [_h("AAA", 800, "equity"), _h("QQQ", 200, None)])),
        _policy(equity=100),
    )
    assert plan["unclassified_value"] == 200.0
    assert plan["unclassified_pct"] == 20.0
    assert any("no asset class" in note for note in plan["notes"])


def test_unclassified_holdings_listed_for_classify_page():
    # #9495: the classify page lists each unclassified instrument once, summed
    # across accounts, largest first, with the symbol/exchange to save it under.
    plan = build_plan(
        _portfolio(
            ("ISA", [_h("AAA.L", 500, "equity"), _h("QQQ.N", 100, None), _h("ZZZ", 300, None)]),
            ("SIPP", [_h("QQQ.N", 150, None), _h("CASH.GBP", 50)]),
        ),
        _policy(equity=100),
    )
    assert plan["unclassified_holdings"] == [
        {"ticker": "ZZZ", "symbol": "ZZZ", "exchange": None, "name": None, "value": 300.0},
        {"ticker": "QQQ.N", "symbol": "QQQ", "exchange": "N", "name": None, "value": 250.0},
    ]
    assert plan["unclassified_value"] == 550.0


# ----------------------------------------------------------------- trades


def test_in_band_classes_produce_no_trades():
    holdings = bucket_holdings(_portfolio(("ISA", [_h("AAA", 620, "equity"), _h("BBB", 380, "bond")])))
    result = suggest_account_trades(holdings, _policy(5, equity=60, bond=40))
    assert result["trades"] == []


def test_out_of_band_trades_stay_within_each_account():
    holdings = bucket_holdings(
        _portfolio(
            ("ISA", [_h("EQ1", 800, "equity"), _h("BD1", 200, "bond")]),
            ("SIPP", [_h("EQ2", 800, "equity"), _h("BD2", 200, "bond")]),
        )
    )
    trades = suggest_account_trades(holdings, _policy(5, equity=60, bond=40))["trades"]

    by_account = _by_account(trades)
    assert set(by_account) == {"ISA", "SIPP"}
    for account_trades in by_account.values():
        sells = sum(t["amount"] for t in account_trades if t["action"] == "sell")
        buys = sum(t["amount"] for t in account_trades if t["action"] == "buy")
        assert sells == pytest.approx(200)
        assert buys == pytest.approx(sells)
    isa = {(t["action"], t["asset_class"]): t for t in by_account["ISA"]}
    assert isa[("sell", "equity")]["ticker"] == "EQ1"
    assert isa[("buy", "bond")]["ticker"] == "BD1"


def test_trades_carry_the_hinted_instrument_name():
    named = {**_h("EQ1", 800, "equity"), "name": "  Equity Fund One  "}
    unnamed = _h("BD1", 200, "bond")
    holdings = bucket_holdings(_portfolio(("ISA", [named, unnamed])))
    trades = suggest_account_trades(holdings, _policy(5, equity=60, bond=40))["trades"]

    by_key = {(t["action"], t["asset_class"]): t for t in trades}
    assert by_key[("sell", "equity")]["name"] == "Equity Fund One"
    assert by_key[("buy", "bond")]["ticker"] == "BD1"
    assert by_key[("buy", "bond")]["name"] is None


def test_trade_without_ticker_hint_has_no_name():
    holdings = bucket_holdings(
        _portfolio(("ISA", [{**_h("EQ1", 900, "equity"), "name": "Eq"}, _h("CASH.GBP", 100, instrument_type="Cash")]))
    )
    trades = suggest_account_trades(holdings, _policy(5, equity=60, bond=40))["trades"]
    bond_buy = next(t for t in trades if t["asset_class"] == "bond")
    assert bond_buy["ticker"] is None
    assert bond_buy["name"] is None


def test_buys_never_exceed_account_cash_plus_sells():
    # ISA has the spare cash; SIPP has nothing to fund a buy with.
    holdings = bucket_holdings(
        _portfolio(
            ("ISA", [_h("CASH.GBP", 400, instrument_type="Cash"), _h("EQ1", 300, "equity")]),
            ("SIPP", [_h("EQ2", 300, "equity")]),
        )
    )
    result = suggest_account_trades(holdings, _policy(5, equity=100))
    by_account = _by_account(result["trades"])
    assert "SIPP" not in by_account
    isa_buys = sum(t["amount"] for t in by_account["ISA"] if t["action"] == "buy")
    assert isa_buys == pytest.approx(400)
    assert result["unfunded_amount"] == 0.0


def test_cash_is_never_sold_and_only_excess_cash_is_deployed():
    holdings = bucket_holdings(
        _portfolio(("ISA", [_h("CASH.GBP", 300, instrument_type="Cash"), _h("EQ1", 700, "equity")]))
    )
    trades = suggest_account_trades(holdings, _policy(5, equity=90, cash=10))["trades"]
    assert all(not (t["asset_class"] == "cash" and t["action"] == "sell") for t in trades)
    assert all(not t["ticker"] or not t["ticker"].startswith("CASH") for t in trades)
    buys = [t for t in trades if t["action"] == "buy"]
    # Equity needs +200 to reach 900; cash above its 10% target is exactly 200.
    assert buys == [
        {
            "account_id": "isa",
            "account": "ISA",
            "asset_class": "equity",
            "action": "buy",
            "amount": 200.0,
            "ticker": "EQ1",
            "name": None,
        }
    ]


def test_unfunded_when_only_buy_side_is_out_of_band():
    holdings = bucket_holdings(
        _portfolio(("ISA", [_h("EQ1", 840, "equity"), _h("PR1", 100, "property"), _h("BD1", 60, "bond")]))
    )
    # equity +4pp and property +2pp are inside a 5pp band, so nothing is sold;
    # bond is -6pp (out of band, needs +60) and there is no cash to fund it.
    result = suggest_account_trades(holdings, _policy(5, equity=80, property=8, bond=12))
    assert result["trades"] == []
    assert result["unfunded_amount"] == pytest.approx(60.0)


def test_both_sides_out_of_band_are_traded_and_funded():
    holdings = bucket_holdings(_portfolio(("ISA", [_h("EQ1", 900, "equity"), _h("BD1", 100, "bond")])))
    assert suggest_account_trades(holdings, _policy(2, equity=88, bond=12))["trades"] == []
    result = suggest_account_trades(holdings, _policy(1, equity=88, bond=12))
    assert result["unfunded_amount"] == 0.0
    assert sorted((t["action"], t["asset_class"], t["amount"]) for t in result["trades"]) == [
        ("buy", "bond", 20.0),
        ("sell", "equity", 20.0),
    ]


def test_cash_class_fund_is_sold_only_to_fund_buys():
    # A money-market fund classified as cash is a sellable instrument, not
    # literal cash: it must be sold before its value can fund a buy.
    holdings = bucket_holdings(_portfolio(("ISA", [_h("MMF1", 500, "cash", "ETF"), _h("EQ1", 500, "equity")])))
    assert holdings.accounts[0].cash == 0.0
    trades = suggest_account_trades(holdings, _policy(5, equity=90, cash=10))["trades"]
    assert sorted((t["action"], t["asset_class"], t["amount"], t["ticker"]) for t in trades) == [
        ("buy", "equity", 400.0, "EQ1"),
        ("sell", "cash", 400.0, "MMF1"),
    ]

    # Nothing to buy: the fund is left alone even though cash is over target.
    assert suggest_account_trades(holdings, _policy(50, equity=90, cash=10))["trades"] == []


def test_literal_cash_is_spent_before_cash_class_funds_are_sold():
    holdings = bucket_holdings(
        _portfolio(
            (
                "ISA",
                [
                    _h("CASH.GBP", 100, instrument_type="Cash"),
                    _h("MMF1", 400, "cash", "ETF"),
                    _h("EQ1", 500, "equity"),
                ],
            )
        )
    )
    trades = suggest_account_trades(holdings, _policy(5, equity=90, cash=10))["trades"]
    by_key = {(t["action"], t["asset_class"]): t for t in trades}
    assert by_key[("sell", "cash")]["amount"] == 300.0
    assert by_key[("sell", "cash")]["ticker"] == "MMF1"
    assert by_key[("buy", "equity")]["amount"] == 400.0
    assert not any(t["ticker"] and t["ticker"].startswith("CASH") for t in trades)


def _assert_accounts_self_funded(holdings, trades):
    """Every account's buys are covered by its own sales plus its own literal cash."""
    for account in holdings.accounts:
        mine = [t for t in trades if t["account_id"] == account.id]
        buys = sum(t["amount"] for t in mine if t["action"] == "buy")
        sells = sum(t["amount"] for t in mine if t["action"] == "sell")
        assert buys <= sells + account.cash + 0.01 * (len(mine) + 1), (account.label, mine)
        for t in mine:
            if t["action"] == "sell":
                assert t["amount"] <= account.class_values.get(t["asset_class"], 0.0) + 0.01


def test_cash_in_one_account_never_funds_a_buy_in_another():
    # ISA has spare cash; SIPP has none. Whatever SIPP buys must come from
    # SIPP's own sales, never from the ISA's cash.
    holdings = bucket_holdings(
        _portfolio(
            ("ISA", [_h("CASH.GBP", 400, instrument_type="Cash"), _h("EQ1", 600, "equity")]),
            ("SIPP", [_h("EQ2", 1000, "equity")]),
        )
    )
    trades = suggest_account_trades(holdings, _policy(5, equity=70, bond=20, cash=10))["trades"]
    _assert_accounts_self_funded(holdings, trades)
    sipp = [t for t in trades if t["account"] == "SIPP"]
    sipp_sold = sum(t["amount"] for t in sipp if t["action"] == "sell")
    sipp_bought = sum(t["amount"] for t in sipp if t["action"] == "buy")
    assert sipp_bought == pytest.approx(sipp_sold, abs=0.02)


def test_buys_are_self_funded_per_account_across_random_portfolios():
    rng = random.Random(9446)
    classes = ["equity", "bond", "property", "commodity", "cash"]
    for _ in range(300):
        accounts = []
        for name in ("ISA", "SIPP", "GIA")[: rng.randint(1, 3)]:
            holdings = [_h(f"{name}-{c}", rng.choice([0, rng.uniform(1, 5000)]), c) for c in classes]
            holdings.append(_h(f"CASH.{name}", rng.choice([0, rng.uniform(1, 3000)]), instrument_type="Cash"))
            accounts.append((name, holdings))
        weights = [rng.choice([0, rng.randint(1, 10)]) for _ in classes] or [1]
        if not any(weights):
            weights[0] = 1
        total = sum(weights)
        targets = {c: w * 100 / total for c, w in zip(classes, weights) if w}
        drift = sum(targets.values()) - 100
        targets[next(iter(targets))] -= drift
        policy = AllocationPolicy(targets=targets, tolerance_pct=rng.choice([0.5, 2, 5, 10]))

        holdings = bucket_holdings(_portfolio(*accounts))
        trades = suggest_account_trades(holdings, policy)["trades"]
        _assert_accounts_self_funded(holdings, trades)
        assert not any(t["ticker"] and t["ticker"].startswith("CASH.") for t in trades)


def test_held_class_without_target_is_sold_when_out_of_band():
    holdings = bucket_holdings(_portfolio(("ISA", [_h("EQ1", 800, "equity"), _h("GLD", 200, "commodity")])))
    trades = suggest_account_trades(holdings, _policy(5, equity=100))["trades"]
    assert {(t["action"], t["asset_class"], t["amount"]) for t in trades} == {
        ("sell", "commodity", 200.0),
        ("buy", "equity", 200.0),
    }


# ----------------------------------------------------------------- new cash


def test_water_fill_tops_up_largest_gaps_first():
    assert _water_fill({"a": 100, "b": 40, "c": 10}, 50) == {"a": pytest.approx(50)}
    allocation = _water_fill({"a": 100, "b": 40, "c": 10}, 80)
    assert allocation == {"a": pytest.approx(70), "b": pytest.approx(10)}
    assert _water_fill({"a": -5}, 10) == {}


def test_new_cash_is_buy_only_in_chosen_account_and_reduces_drift():
    portfolio = _portfolio(
        ("ISA", [_h("EQ1", 700, "equity"), _h("BD1", 100, "bond")]),
        ("SIPP", [_h("EQ2", 200, "equity"), _h("BD2", 100, "bond")]),
    )
    policy = _policy(5, equity=60, bond=40)
    holdings = bucket_holdings(portfolio)
    result = suggest_new_cash(holdings, policy, 500, "sipp")

    assert result["account"] == "SIPP"
    assert all(t["action"] == "buy" and t["account"] == "SIPP" for t in result["trades"])
    assert sum(t["amount"] for t in result["trades"]) + result["keep_as_cash"] == pytest.approx(500)
    # After the 500 the total is 1600: bond needs 640 (holds 200), equity 960
    # (holds 900). Those gaps sum to exactly 500, so both are fully closed.
    amounts = {t["asset_class"]: (t["amount"], t["ticker"]) for t in result["trades"]}
    assert amounts == {"bond": (440.0, "BD2"), "equity": (60.0, "EQ2")}


def _held_cash_holdings():
    # Synthetic: £10,000 literal cash already in the ISA, £40,000 in all.
    return bucket_holdings(
        _portfolio(
            (
                "ISA",
                [
                    _h("CASH.GBP", 10_000, instrument_type="Cash"),
                    _h("EQ1", 20_000, "equity"),
                    _h("BD1", 10_000, "bond"),
                ],
            )
        )
    )


def test_held_cash_tranche_is_split_against_the_unchanged_total():
    """#10507: £1,000 of cash already held is not counted twice."""
    holdings = _held_cash_holdings()
    policy = _policy(5, equity=60, bond=35, cash=5)

    result = suggest_new_cash(holdings, policy, 1_000, "isa", from_held_cash=True)

    # Total stays £40,000: equity needs 24,000 (holds 20,000), bond 14,000 (holds 10,000),
    # so the two equal £4,000 gaps share the £1,000 equally.
    amounts = {t["asset_class"]: t["amount"] for t in result["trades"]}
    assert amounts == {"equity": 500.0, "bond": 500.0}
    assert result["keep_as_cash"] == 0.0
    # As new money the total would be £41,000 and the split different.
    new_money = {t["asset_class"]: t["amount"] for t in suggest_new_cash(holdings, policy, 1_000, "isa")["trades"]}
    assert new_money == {"equity": 625.0, "bond": 375.0}


def test_held_cash_measures_the_cash_class_without_the_tranche():
    # Cash target 30% of £40,000 = £12,000; after taking £1,000 out the account holds £9,000,
    # so the whole tranche stays cash (no buys) instead of being invested.
    result = suggest_new_cash(
        _held_cash_holdings(), _policy(5, equity=45, bond=25, cash=30), 1_000, "isa", from_held_cash=True
    )
    assert result["trades"] == []
    assert result["keep_as_cash"] == 1_000.0


def test_held_cash_needs_enough_literal_cash():
    holdings = _held_cash_holdings()
    with pytest.raises(InsufficientCashError, match="less than the £10,000.01 to invest"):
        suggest_new_cash(holdings, _policy(5, equity=60, bond=40), 10_000.01, "isa", from_held_cash=True)
    # A money-market fund in the cash class is not literal cash.
    fund_only = bucket_holdings(_portfolio(("ISA", [_h("MMF", 5_000, "cash"), _h("EQ1", 5_000, "equity")])))
    with pytest.raises(InsufficientCashError):
        suggest_new_cash(fund_only, _policy(5, equity=60, cash=40), 100, "isa", from_held_cash=True)
    assert isinstance(InsufficientCashError("x"), ValueError)  # routes still map it to a 400


def _total_abs_drift(holdings, policy, extra=None):
    extra = extra or {}
    total = holdings.total + sum(extra.values())
    return sum(
        abs((holdings.class_total(c) + extra.get(c, 0.0)) / total * 100 - pct) for c, pct in policy.targets.items()
    )


def test_new_cash_reduces_total_absolute_drift():
    holdings = bucket_holdings(
        _portfolio(("ISA", [_h("EQ1", 900, "equity"), _h("BD1", 50, "bond"), _h("PR1", 50, "property")]))
    )
    policy = _policy(5, equity=60, bond=30, property=10)
    before = _total_abs_drift(holdings, policy)
    result = suggest_new_cash(holdings, policy, 300, "isa")
    bought = {t["asset_class"]: t["amount"] for t in result["trades"]}
    after = _total_abs_drift(holdings, policy, bought)
    assert sum(bought.values()) == pytest.approx(300)
    assert after < before


def test_water_fill_never_allocates_more_than_the_gaps():
    # Amount larger than every positive gap: each gap is filled exactly and
    # the remainder is left unallocated (the caller keeps it as cash).
    assert _water_fill({"a": 100, "b": 40, "c": 10}, 200) == {
        "a": pytest.approx(100),
        "b": pytest.approx(40),
        "c": pytest.approx(10),
    }


def test_new_cash_allocates_to_cash_target_as_keep():
    holdings = bucket_holdings(_portfolio(("ISA", [_h("EQ1", 1000, "equity")])))
    result = suggest_new_cash(holdings, _policy(5, equity=50, cash=50), 400, "isa")
    assert result["trades"] == []
    assert result["keep_as_cash"] == 400.0


@pytest.mark.parametrize(
    "policy, amount, account, match",
    [
        (AllocationPolicy(), 100, "isa", "Set target"),
        (_policy(equity=100), 0, "isa", "positive"),
        (_policy(equity=100), float("nan"), "isa", "positive"),
        (_policy(equity=100), 100, "0", "Unknown account"),
    ],
)
def test_new_cash_rejects_invalid_input(policy, amount, account, match):
    holdings = bucket_holdings(_portfolio(("ISA", [_h("EQ1", 100, "equity")])))
    with pytest.raises(ValueError, match=match):
        suggest_new_cash(holdings, policy, amount, account)


def test_plan_notes_cash_only_when_still_overweight_after_trades():
    deployed = build_plan(
        _portfolio(("ISA", [_h("CASH.GBP", 500, instrument_type="Cash"), _h("EQ1", 500, "equity")])),
        _policy(5, equity=90, cash=10),
    )
    # Equity needs +400, exactly the cash above its 10% target.
    assert [(t["action"], t["amount"]) for t in deployed["trades"]] == [("buy", 400.0)]
    assert not any("Cash would still be" in note for note in deployed["notes"])

    idle = build_plan(
        _portfolio(
            (
                "ISA",
                [
                    _h("CASH.GBP", 600, instrument_type="Cash"),
                    _h("EQ1", 200, "equity"),
                    _h("BD1", 200, "bond"),
                ],
            )
        ),
        _policy(20, equity=40, bond=30, cash=30),
    )
    # Equity -20pp and bond -10pp sit inside the 20pp band, so no trades, but
    # cash is +30pp over target.
    assert idle["trades"] == []
    assert any("Cash would still be 60.00%" in note for note in idle["notes"])


# ----------------------------------------------------------------- sub-classes (#9543)


def _hs(ticker, value, asset_class, sub_asset_class=None):
    return {**_h(ticker, value, asset_class), "sub_asset_class": sub_asset_class}


def _gilt_portfolio():
    return _portfolio(
        (
            "ISA",
            [
                _hs("EQ1", 400, "equity", "broad_equity"),
                _hs("GLTL.L", 50, "bond", "long_gilts"),
                _hs("IGLT.L", 150, "bond", "intermediate_gilts"),
                _hs("SEGA.L", 100, "bond", "overseas_government"),
                _hs("PHGP.L", 100, "commodity", "gold"),
                _hs("PHSP.L", 50, "commodity", "other_commodities"),
                _h("CASH.GBP", 150, instrument_type="Cash"),
            ],
        )
    )


def test_parse_policy_accepts_sub_class_targets():
    policy = parse_policy(
        {"targets": {"equity": 40, "Long_Gilts": 10, "intermediate_gilts": 10, "short_gilts": 20, "gold": 20}}
    )
    assert policy.targets == {
        "equity": 40.0,
        "long_gilts": 10.0,
        "intermediate_gilts": 10.0,
        "short_gilts": 20.0,
        "gold": 20.0,
    }


@pytest.mark.parametrize(
    "targets, match",
    [
        ({"bond": 50, "long_gilts": 50}, "Bond either as a whole or by sub-class"),
        ({"commodity": 50, "gold": 50}, "Commodity either as a whole or by sub-class"),
        ({"equity": 50, "short_gilt": 50}, "Unknown asset class"),
    ],
)
def test_parse_policy_rejects_mixed_levels_and_unknown_sub_classes(targets, match):
    with pytest.raises(ValueError, match=match):
        parse_policy({"targets": targets})


def test_parse_policy_zero_parent_does_not_conflict_with_sub_classes():
    policy = parse_policy({"targets": {"bond": 0, "long_gilts": 100}})
    assert policy.targets == {"long_gilts": 100.0}


def test_class_level_policy_ignores_sub_classes():
    """A class-level policy plans exactly as before sub-classes existed."""
    policy = _policy(5, equity=40, bond=20, commodity=20, cash=20)
    with_subs = build_plan(_gilt_portfolio(), policy)
    stripped = _portfolio(
        (
            "ISA",
            [
                {k: v for k, v in h.items() if k != "sub_asset_class"}
                for h in _gilt_portfolio()["accounts"][0]["holdings"]
            ],
        )
    )
    without_subs = build_plan(stripped, policy)
    assert with_subs["classes"] == without_subs["classes"]
    assert with_subs["trades"] == without_subs["trades"]
    assert with_subs["notes"] == without_subs["notes"]
    assert [row["asset_class"] for row in with_subs["classes"]] == ["equity", "bond", "cash", "commodity"]
    assert all(row["parent"] is None for row in with_subs["classes"])


def test_sub_class_policy_drift_rows_and_trades():
    policy = AllocationPolicy(
        targets={"equity": 40, "long_gilts": 10, "intermediate_gilts": 10, "short_gilts": 20, "gold": 20},
        tolerance_pct=5,
    )
    plan = build_plan(_gilt_portfolio(), policy)
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert list(rows) == [
        "equity",
        "long_gilts",
        "intermediate_gilts",
        "short_gilts",
        "overseas_government",
        "cash",
        "gold",
        "other_commodities",
    ]
    assert rows["long_gilts"]["parent"] == "bond"
    assert rows["long_gilts"]["label"] == "Long gilts"
    assert rows["intermediate_gilts"]["drift_pct"] == 5.0
    assert rows["overseas_government"]["target_pct"] == 0.0
    assert rows["gold"]["drift_pct"] == -10.0

    trades = {(t["action"], t["asset_class"]): t for t in plan["trades"]}
    # Untargeted overseas government (10pp over) and cash fund buys.
    assert trades[("sell", "overseas_government")]["amount"] == 100.0
    assert trades[("sell", "overseas_government")]["ticker"] == "SEGA.L"
    assert ("buy", "short_gilts") in trades
    assert trades[("buy", "gold")]["ticker"] == "PHGP.L"
    assert ("sell", "other_commodities") not in trades  # 5pp over: inside the band


def test_split_class_holding_without_sub_class_is_reported_not_dropped():
    portfolio = _portfolio(
        ("ISA", [_hs("EQ1", 500, "equity"), _hs("GLTL.L", 300, "bond", "long_gilts"), _hs("MYST", 200, "bond")])
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 50, "long_gilts": 50}, tolerance_pct=5))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert plan["total_value"] == 1000.0
    assert rows["bond"]["label"] == "Bond \u2014 no sub-class"
    assert rows["bond"]["parent"] == "bond"
    assert rows["bond"]["current_pct"] == 20.0
    assert rows["bond"]["target_pct"] is None
    assert not any(t["asset_class"] == "bond" for t in plan["trades"])
    assert any("(MYST) has no sub-class" in note for note in plan["notes"])


def test_sub_class_from_wrong_parent_falls_back_to_parent():
    portfolio = _portfolio(("ISA", [_hs("ODD", 100, "bond", "gold")]))
    holdings = bucket_holdings(portfolio, frozenset({"bond"}))
    assert holdings.class_total("bond") == pytest.approx(100)
    assert holdings.class_total("gold") == 0


def test_plan_reports_sub_class_breakdown_for_class_level_policy():
    plan = build_plan(_gilt_portfolio(), _policy(5, equity=40, bond=20, commodity=20, cash=20))
    breakdown = {row["asset_class"]: row["current_pct"] for row in plan["sub_classes"]}
    assert breakdown == {
        "broad_equity": 40.0,
        "long_gilts": 5.0,
        "intermediate_gilts": 15.0,
        "overseas_government": 10.0,
        "gold": 10.0,
        "other_commodities": 5.0,
    }


def test_golden_butterfly_drift_splits_equity_by_sub_class():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _hs("VWRL.L", 300, "equity", "broad_equity"),
                _hs("ZPRV.L", 100, "equity", "small_cap_value"),
                _hs("GLTL.L", 200, "bond", "long_gilts"),
                _hs("IGLS.L", 200, "bond", "short_gilts"),
                _hs("PHGP.L", 200, "commodity", "gold"),
            ],
        )
    )
    targets = {"broad_equity": 20, "small_cap_value": 20, "long_gilts": 20, "short_gilts": 20, "gold": 20}
    plan = build_plan(portfolio, AllocationPolicy(targets=targets, tolerance_pct=5))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["broad_equity"]["drift_pct"] == 10.0
    assert rows["small_cap_value"]["drift_pct"] == -10.0
    assert rows["small_cap_value"]["parent"] == "equity"


def test_new_cash_fills_sub_class_targets():
    policy = AllocationPolicy(targets={"equity": 40, "long_gilts": 30, "gold": 30}, tolerance_pct=5)
    holdings = bucket_holdings(_gilt_portfolio(), split_classes(policy))
    result = suggest_new_cash(holdings, policy, 500, "isa")
    bought = {t["asset_class"]: t["amount"] for t in result["trades"]}
    # Gaps on the new 1,500 total: long gilts 400, gold 350, equity 200.
    # Water-filling 500 levels them all at 150 short of target.
    assert bought == {"long_gilts": 250.0, "gold": 200.0, "equity": 50.0}
    assert result["trades"][0]["ticker"] == "GLTL.L"


def test_untargeted_no_sub_class_bucket_never_offsets_sub_class_drift():
    # The unresolved bond bucket is 30pp of the portfolio and has no target:
    # it must neither be sold nor count towards long gilts' drift.
    portfolio = _portfolio(
        ("ISA", [_hs("EQ1", 600, "equity"), _hs("GLTL.L", 100, "bond", "long_gilts"), _hs("MYST", 300, "bond")])
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 60, "long_gilts": 40}, tolerance_pct=5))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["long_gilts"]["drift_pct"] == -30.0
    assert rows["bond"]["in_band"] is None
    assert {t["asset_class"] for t in plan["trades"]} <= {"long_gilts"}


def test_parse_policy_accepts_one_class_whole_and_another_by_sub_class():
    policy = parse_policy({"targets": {"bond": 50, "gold": 50}})
    assert policy.targets == {"bond": 50.0, "gold": 50.0}


def test_sub_class_breakdown_includes_no_sub_class_row():
    portfolio = _portfolio(("ISA", [_hs("GLTL.L", 300, "bond", "long_gilts"), _hs("MYST", 100, "bond")]))
    plan = build_plan(portfolio, AllocationPolicy())
    breakdown = {row["asset_class"]: row for row in plan["sub_classes"]}
    assert breakdown["long_gilts"]["current_pct"] == 75.0
    assert breakdown["bond"]["parent"] == "bond"
    assert breakdown["bond"]["label"] == "Bond \u2014 no sub-class"
    assert breakdown["bond"]["current_pct"] == 25.0


# ------------------------------------------------------- class positions


def _named(ticker, value, asset_class, name=None, sub_asset_class=None):
    holding = _h(ticker, value, asset_class)
    holding["name"] = name
    holding["sub_asset_class"] = sub_asset_class
    return holding


def test_drift_rows_list_their_positions_by_value_across_accounts():
    portfolio = _portfolio(
        ("ISA", [_named("VWRL.L", 300, "equity", "FTSE All-World"), _named("SGLN.L", 100, "commodity", "Gold")]),
        ("SIPP", [_named("IWDA.L", 500, "equity"), _named("SGLN.L", 100, "commodity", "Gold")]),
    )
    plan = build_plan(portfolio, _policy(5, equity=80, commodity=20))
    rows = {row["asset_class"]: row for row in plan["classes"]}

    sipp_iwda = {"account_id": "sipp", "account": "SIPP", "value_gbp": 500.0, "pct": 50.0}
    isa_vwrl = {"account_id": "isa", "account": "ISA", "value_gbp": 300.0, "pct": 30.0}
    assert rows["equity"]["holdings"] == [
        {"ticker": "IWDA.L", "name": None, **sipp_iwda, "accounts": [sipp_iwda]},
        {"ticker": "VWRL.L", "name": "FTSE All-World", **isa_vwrl, "accounts": [isa_vwrl]},
    ]
    # Same ticker in two accounts is one position with both accounts in it (#11480).
    assert rows["commodity"]["holdings"] == [
        {
            "ticker": "SGLN.L",
            "name": "Gold",
            "account_id": None,
            "account": None,
            "value_gbp": 200.0,
            "pct": 20.0,
            "accounts": [
                {"account_id": "isa", "account": "ISA", "value_gbp": 100.0, "pct": 10.0},
                {"account_id": "sipp", "account": "SIPP", "value_gbp": 100.0, "pct": 10.0},
            ],
        }
    ]
    for row in rows.values():
        assert sum(p["value_gbp"] for p in row["holdings"]) == pytest.approx(row["current_value"])


def test_drift_rows_list_positions_per_account_when_grouping_is_off():
    portfolio = _portfolio(
        ("ISA", [_named("SGLN.L", 100, "commodity", "Gold"), _named("VWRL.L", 300, "equity")]),
        ("SIPP", [_named("SGLN.L", 100, "commodity", "Gold"), _named("IWDA.L", 500, "equity")]),
    )
    policy = AllocationPolicy(targets={"equity": 80, "commodity": 20}, group_positions_by_ticker=False)
    plan = build_plan(portfolio, policy)
    rows = {row["asset_class"]: row for row in plan["classes"]}
    # Ties sort by ticker then account, each with a one-account list.
    assert [(p["account_id"], p["value_gbp"]) for p in rows["commodity"]["holdings"]] == [
        ("isa", 100.0),
        ("sipp", 100.0),
    ]
    for position in rows["commodity"]["holdings"]:
        assert position["accounts"] == [{k: position[k] for k in ("account_id", "account", "value_gbp", "pct")}]
    totals = {row["asset_class"]: row for row in plan["class_totals"]}
    assert len(totals["commodity"]["holdings"]) == 2
    assert plan["policy"]["group_positions_by_ticker"] is False


def test_sub_class_rows_list_positions_per_account_when_grouping_is_off():
    portfolio = _portfolio(
        ("ISA", [_named("SGLN.L", 100, "commodity", sub_asset_class="gold"), _named("VWRL.L", 700, "equity")]),
        ("SIPP", [_named("SGLN.L", 200, "commodity", sub_asset_class="gold")]),
    )
    targets = {"equity": 70, "gold": 30}
    rows = {r["asset_class"]: r for r in build_plan(portfolio, AllocationPolicy(targets=targets))["classes"]}
    assert [(p["account_id"], p["value_gbp"]) for p in rows["gold"]["holdings"]] == [(None, 300.0)]
    off = AllocationPolicy(targets=targets, group_positions_by_ticker=False)
    rows = {r["asset_class"]: r for r in build_plan(portfolio, off)["classes"]}
    assert [(p["account_id"], p["value_gbp"]) for p in rows["gold"]["holdings"]] == [("sipp", 200.0), ("isa", 100.0)]


def test_sub_class_rows_list_only_their_own_positions():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _named("SGLN.L", 200, "commodity", sub_asset_class="gold"),
                _named("THX.L", 50, "commodity", sub_asset_class="gold"),
                _named("CMOD.L", 150, "commodity", sub_asset_class="other_commodities"),
                _named("VWRL.L", 600, "equity"),
            ],
        )
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 60, "gold": 25, "other_commodities": 15}))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert [p["ticker"] for p in rows["gold"]["holdings"]] == ["SGLN.L", "THX.L"]
    assert [p["pct"] for p in rows["gold"]["holdings"]] == [20.0, 5.0]
    assert [p["ticker"] for p in rows["other_commodities"]["holdings"]] == ["CMOD.L"]
    # The sub-class breakdown stays a summary without positions.
    assert all("holdings" not in row for row in plan["sub_classes"])


def test_unpriced_positions_are_listed_last_in_their_class():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _named("SGLN.L", None, "commodity", "iShares Physical Gold", sub_asset_class="gold"),
                _named("THX.L", 40, "commodity", sub_asset_class="gold"),
                _named("VWRL.L", 60, "equity"),
            ],
        )
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 75, "gold": 25}))
    gold = next(row for row in plan["classes"] if row["asset_class"] == "gold")
    assert gold["current_value"] == 40.0
    assert [(p["ticker"], p["value_gbp"], p["pct"]) for p in gold["holdings"]] == [
        ("THX.L", 40.0, 40.0),
        ("SGLN.L", None, None),
    ]
    assert gold["holdings"][1]["name"] == "iShares Physical Gold"
    assert plan["unpriced_tickers"] == ["SGLN.L"]


def test_class_totals_sum_sub_classes_into_whole_classes():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _named("VWRL.L", 500, "equity", sub_asset_class="broad_equity"),
                _named("ZPRV.L", 100, "equity", sub_asset_class="small_cap_value"),
                _named("SGLN.L", 150, "commodity", sub_asset_class="gold"),
                _named("CMOD.L", 50, "commodity", sub_asset_class="other_commodities"),
                _named("IGLS.L", 200, "bond"),
            ],
        ),
        ("SIPP", [_named("SGLN.L", None, "commodity", sub_asset_class="gold")]),
    )
    policy = AllocationPolicy(
        targets={"broad_equity": 40, "small_cap_value": 20, "bond": 20, "gold": 15, "other_commodities": 5},
        tolerance_pct=5,
    )
    totals = {row["asset_class"]: row for row in build_plan(portfolio, policy)["class_totals"]}

    assert list(totals) == ["equity", "bond", "commodity"]
    assert totals["equity"]["current_value"] == 600.0
    assert totals["equity"]["current_pct"] == 60.0
    assert totals["equity"]["target_pct"] == 60.0
    assert totals["equity"]["drift_pct"] == 0.0
    assert totals["commodity"]["label"] == "Commodity"
    assert totals["commodity"]["target_pct"] == 20.0
    # All the class's positions, priced ones by value, unpriced last.
    # SGLN.L is priced in the ISA and unpriced in the SIPP: one entry, valued from the ISA alone.
    assert [(p["ticker"], p["account_id"], p["value_gbp"]) for p in totals["commodity"]["holdings"]] == [
        ("SGLN.L", None, 150.0),
        ("CMOD.L", "isa", 50.0),
    ]
    assert [(a["account_id"], a["value_gbp"]) for a in totals["commodity"]["holdings"][0]["accounts"]] == [
        ("isa", 150.0),
        ("sipp", None),
    ]
    assert "in_band" not in totals["equity"]


def test_class_totals_without_targets_have_no_target_or_drift():
    plan = build_plan(_portfolio(("ISA", [_named("VWRL.L", 100, "equity")])), AllocationPolicy())
    assert plan["class_totals"] == [
        {
            "asset_class": "equity",
            "label": "Equity",
            "current_value": 100.0,
            "current_pct": 100.0,
            "target_pct": None,
            "drift_pct": None,
            "holdings": [
                {
                    "ticker": "VWRL.L",
                    "name": None,
                    "account_id": "isa",
                    "account": "ISA",
                    "value_gbp": 100.0,
                    "pct": 100.0,
                    "accounts": [{"account_id": "isa", "account": "ISA", "value_gbp": 100.0, "pct": 100.0}],
                }
            ],
        }
    ]


def test_class_totals_give_untargeted_held_classes_the_same_zero_target_as_their_rows():
    portfolio = _portfolio(("ISA", [_named("VWRL.L", 800, "equity"), _named("IGLS.L", 200, "bond")]))
    plan = build_plan(portfolio, _policy(5, equity=100))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    totals = {row["asset_class"]: row for row in plan["class_totals"]}
    # Bond has no target: its bucket row reads 0% (and is sold back towards it), and so does its total.
    assert rows["bond"]["target_pct"] == 0.0
    assert totals["bond"]["target_pct"] == 0.0
    assert totals["bond"]["drift_pct"] == rows["bond"]["drift_pct"] == 20.0


def test_class_totals_include_a_class_held_only_through_unpriced_holdings():
    portfolio = _portfolio(
        ("ISA", [_named("VWRL.L", 100, "equity"), _named("SGLN.L", None, "commodity", sub_asset_class="gold")])
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 80, "gold": 20}))
    commodity = next(row for row in plan["class_totals"] if row["asset_class"] == "commodity")
    assert commodity["current_value"] == 0.0
    assert commodity["target_pct"] == 20.0
    assert [(p["ticker"], p["value_gbp"]) for p in commodity["holdings"]] == [("SGLN.L", None)]


def test_untargeted_bucket_held_only_unpriced_gets_a_zero_row_with_its_positions():
    portfolio = _portfolio(
        ("ISA", [_named("VWRL.L", 100, "equity"), _named("SGLN.L", None, "commodity", "iShares Physical Gold")])
    )
    plan = build_plan(portfolio, AllocationPolicy())
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["commodity"]["current_value"] == 0.0
    assert rows["commodity"]["target_pct"] is None
    assert [(p["ticker"], p["value_gbp"]) for p in rows["commodity"]["holdings"]] == [("SGLN.L", None)]
    # It adds nothing to the total or the trades.
    assert plan["total_value"] == 100.0
    assert rows["equity"]["current_pct"] == 100.0
    assert plan["trades"] == []


def test_a_ticker_held_priced_and_unpriced_in_one_account_is_listed_once():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _named("SGLN.L", 50, "commodity", sub_asset_class="gold"),
                _named("SGLN.L", None, "commodity", sub_asset_class="gold"),
                _named("VWRL.L", 50, "equity"),
            ],
        )
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 50, "gold": 50}))
    gold = next(row for row in plan["classes"] if row["asset_class"] == "gold")
    commodity = next(row for row in plan["class_totals"] if row["asset_class"] == "commodity")
    assert [(p["ticker"], p["value_gbp"]) for p in gold["holdings"]] == [("SGLN.L", 50.0)]
    assert [(p["ticker"], p["value_gbp"]) for p in commodity["holdings"]] == [("SGLN.L", 50.0)]


def test_class_totals_combine_a_ticker_held_in_a_sub_class_and_its_no_sub_class_bucket():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _named("SGLN.L", 150, "commodity", "iShares Physical Gold", sub_asset_class="gold"),
                _named("SGLN.L", 50, "commodity", "iShares Physical Gold"),
                _named("VWRL.L", 800, "equity"),
            ],
        )
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 80, "gold": 20}))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    # The bucket rows keep each part where it is bucketed...
    assert [p["value_gbp"] for p in rows["gold"]["holdings"]] == [150.0]
    assert [p["value_gbp"] for p in rows["commodity"]["holdings"]] == [50.0]
    # ...and the class total lists the pair once, with the summed value.
    commodity = next(row for row in plan["class_totals"] if row["asset_class"] == "commodity")
    assert commodity["holdings"] == [
        {
            "ticker": "SGLN.L",
            "name": "iShares Physical Gold",
            "account_id": "isa",
            "account": "ISA",
            "value_gbp": 200.0,
            "pct": 20.0,
            "accounts": [{"account_id": "isa", "account": "ISA", "value_gbp": 200.0, "pct": 20.0}],
        }
    ]


def test_class_totals_merge_is_order_independent_when_the_unpriced_part_comes_first():
    # Sub-class buckets are merged before the class's own bucket, so the
    # unpriced gold entry is seen before the priced no-sub-class one.
    portfolio = _portfolio(
        (
            "ISA",
            [
                _named("SGLN.L", None, "commodity", sub_asset_class="gold"),
                _named("SGLN.L", 100, "commodity"),
                _named("VWRL.L", 900, "equity"),
            ],
        )
    )
    plan = build_plan(portfolio, AllocationPolicy(targets={"equity": 80, "gold": 20}))
    commodity = next(row for row in plan["class_totals"] if row["asset_class"] == "commodity")
    assert [(p["ticker"], p["value_gbp"], p["pct"]) for p in commodity["holdings"]] == [("SGLN.L", 100.0, 10.0)]


# ------------------------------------------------- cash with short gilts (#11463)


def _cash_short_policy(**targets):
    return AllocationPolicy(targets=targets, tolerance_pct=5.0, cash_with_short_gilts=True)


def _cash_short_portfolio():
    # Total 1000: equity 500 (50%), short gilts 150 + cash 350 = 500 (50%).
    return _portfolio(
        (
            "ISA",
            [
                _hs("EQ1", 300, "equity", "broad_equity"),
                _hs("ERNS.L", 50, "bond", "short_gilts"),
                _h("CASH.GBP", 50, instrument_type="Cash"),
            ],
        ),
        (
            "SIPP",
            [
                _hs("EQ2", 200, "equity", "broad_equity"),
                _hs("IGLS.L", 100, "bond", "short_gilts"),
                _h("CASH.GBP", 300, instrument_type="Cash"),
            ],
        ),
    )


def test_parse_policy_reads_cash_with_short_gilts():
    policy = parse_policy({"targets": {"equity": 60, "short_gilts": 40}, "cash_with_short_gilts": True})
    assert policy.cash_with_short_gilts is True
    assert policy.to_dict() == {
        "targets": {"equity": 60.0, "short_gilts": 40.0},
        "tolerance_pct": 5.0,
        "cash_with_short_gilts": True,
    }


def test_policy_without_cash_with_short_gilts_keeps_its_old_shape():
    policy = parse_policy({"targets": {"equity": 60, "short_gilts": 40}})
    assert policy.cash_with_short_gilts is False
    assert "cash_with_short_gilts" not in policy.to_dict()


@pytest.mark.parametrize(
    "data, match",
    [
        # Bond targeted only as a whole has no sub-class row to join; nor does no Bond target.
        ({"targets": {"equity": 60, "bond": 40}, "cash_with_short_gilts": True}, "only when Bond is targeted"),
        ({"targets": {"equity": 100}, "cash_with_short_gilts": True}, "only when Bond is targeted"),
        ({"targets": {}, "cash_with_short_gilts": True}, "only when Bond is targeted"),
        ({"targets": {"equity": 50, "short_gilts": 40, "cash": 10}, "cash_with_short_gilts": True}, "own target"),
        ({"targets": {"equity": 60, "short_gilts": 40}, "cash_with_short_gilts": "yes"}, "true or false"),
    ],
)
def test_parse_policy_rejects_invalid_cash_with_short_gilts(data, match):
    with pytest.raises(ValueError, match=match):
        parse_policy(data)


@pytest.mark.parametrize(
    "targets",
    [
        {"equity": 60, "intermediate_gilts": 40},  # no short-gilt target (#11493)
        {"equity": 60, "long_gilts": 20, "corporate_bonds": 20},
        {"equity": 60, "short_gilts": 40},
    ],
)
def test_cash_with_short_gilts_is_allowed_with_any_bond_sub_class_target(targets):
    policy = parse_policy({"targets": targets, "cash_with_short_gilts": True})
    assert policy.cash_with_short_gilts is True


def test_cash_with_short_gilts_round_trips(tmp_path):
    (tmp_path / "alex").mkdir()
    save_allocation_policy("alex", _cash_short_policy(equity=60.0, short_gilts=40.0), tmp_path)
    assert load_allocation_policy("alex", tmp_path).cash_with_short_gilts is True


def test_combined_sleeve_row_includes_cash_and_hides_the_cash_row():
    plan = build_plan(_cash_short_portfolio(), _cash_short_policy(equity=60.0, short_gilts=40.0))
    keys = [row["asset_class"] for row in plan["classes"]]
    assert "cash" not in keys
    short = next(row for row in plan["classes"] if row["asset_class"] == "short_gilts")
    assert short["current_value"] == 500.0
    assert short["current_pct"] == 50.0
    assert short["drift_pct"] == 10.0
    assert short["label"] == "Short gilts / ultrashort + cash"
    # Cash in both accounts is one position (#11480).
    assert [(p["ticker"], p["account"], p["value_gbp"]) for p in short["holdings"]] == [
        ("CASH.GBP", None, 350.0),
        ("IGLS.L", "SIPP", 100.0),
        ("ERNS.L", "ISA", 50.0),
    ]
    assert [(a["account"], a["value_gbp"]) for a in short["holdings"][0]["accounts"]] == [
        ("SIPP", 300.0),
        ("ISA", 50.0),
    ]
    # The Bond total takes in the cash too, so it matches its Short gilts row; no Cash total.
    totals = {row["asset_class"]: row for row in plan["class_totals"]}
    assert "cash" not in totals
    assert totals["bond"]["current_value"] == 500.0
    assert totals["bond"]["target_pct"] == 40.0
    assert len(totals["bond"]["holdings"]) == 3
    assert any("counts as part of Short gilts" in note for note in plan["notes"])
    assert not any("Cash would still be" in note for note in plan["notes"])


def test_combined_sleeve_excess_funds_buys_and_is_never_traded_itself():
    holdings = bucket_holdings(_cash_short_portfolio(), frozenset({"bond"}))
    result = suggest_account_trades(holdings, _cash_short_policy(equity=60.0, short_gilts=40.0))
    trades = result["trades"]
    assert {t["asset_class"] for t in trades} == {"equity"}
    assert all(t["action"] == "buy" for t in trades)
    # Only the sleeve's 100 above its 40% target is spare, split by each account's cash.
    by_account = {t["account"]: t["amount"] for t in trades}
    assert by_account == pytest.approx({"ISA": 100 * 50 / 350, "SIPP": 100 * 300 / 350}, abs=0.01)
    assert result["unfunded_amount"] == 0.0


def test_cash_the_combined_sleeve_needs_is_not_spent():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _hs("EQ1", 300, "equity", "broad_equity"),
                _hs("IGLS.L", 100, "bond", "short_gilts"),
                _h("CASH.GBP", 400, instrument_type="Cash"),
                _hs("SGLN.L", 200, "commodity", "gold"),
            ],
        )
    )
    policy = _cash_short_policy(equity=40.0, short_gilts=50.0, gold=10.0)
    holdings = bucket_holdings(portfolio, frozenset({"bond", "commodity"}))
    result = suggest_account_trades(holdings, policy)
    buys = [t for t in result["trades"] if t["action"] == "buy"]
    sells = [t for t in result["trades"] if t["action"] == "sell"]
    # The sleeve (500) is exactly on target, so equity's 100 buy is funded by the gold sale alone.
    assert [(t["asset_class"], t["amount"]) for t in sells] == [("gold", 100.0)]
    assert [(t["asset_class"], t["amount"]) for t in buys] == [("equity", 100.0)]


def test_without_the_flag_cash_stays_a_separate_row():
    plan = build_plan(_cash_short_portfolio(), AllocationPolicy(targets={"equity": 60.0, "short_gilts": 40.0}))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["short_gilts"]["current_value"] == 150.0
    assert rows["short_gilts"]["label"] == "Short gilts / ultrashort"
    assert rows["cash"]["current_value"] == 350.0


def test_new_cash_allotted_to_the_combined_sleeve_is_kept_as_cash():
    portfolio = _portfolio(
        ("ISA", [_hs("EQ1", 500, "equity", "broad_equity"), _h("CASH.GBP", 500, instrument_type="Cash")])
    )
    holdings = bucket_holdings(portfolio, frozenset({"bond"}))
    result = suggest_new_cash(holdings, _cash_short_policy(equity=50.0, short_gilts=50.0), 100.0, "isa")
    assert [(t["asset_class"], t["amount"]) for t in result["trades"]] == [("equity", 50.0)]
    assert result["keep_as_cash"] == 50.0


def test_held_cash_invested_leaves_the_combined_sleeve():
    portfolio = _portfolio(
        ("ISA", [_hs("EQ1", 400, "equity", "broad_equity"), _h("CASH.GBP", 600, instrument_type="Cash")])
    )
    holdings = bucket_holdings(portfolio, frozenset({"bond"}))
    policy = _cash_short_policy(equity=50.0, short_gilts=50.0)
    result = suggest_new_cash(holdings, policy, 100.0, "isa", from_held_cash=True)
    # Equity is 100 short of 50% and the sleeve is 100 over once the 100 leaves it: all of it buys equity.
    assert [(t["asset_class"], t["amount"]) for t in result["trades"]] == [("equity", 100.0)]
    assert result["keep_as_cash"] == 0.0


def test_cash_is_not_spent_while_the_combined_sleeve_is_under_target():
    portfolio = _portfolio(
        (
            "ISA",
            [
                _hs("EQ1", 200, "equity", "broad_equity"),
                _hs("IGLS.L", 100, "bond", "short_gilts"),
                _h("CASH.GBP", 300, instrument_type="Cash"),
                _hs("SGLN.L", 400, "commodity", "gold"),
            ],
        )
    )
    # Sleeve 400 (40%) is under its 50% target; equity 20% is under 30%; gold 40% is over 20%.
    policy = _cash_short_policy(equity=30.0, short_gilts=50.0, gold=20.0)
    holdings = bucket_holdings(portfolio, frozenset({"bond", "commodity"}))
    result = suggest_account_trades(holdings, policy)
    buys = [(t["asset_class"], t["amount"]) for t in result["trades"] if t["action"] == "buy"]
    sells = [(t["asset_class"], t["amount"]) for t in result["trades"] if t["action"] == "sell"]
    assert sells == [("gold", 200.0)]
    # Only the gold proceeds fund equity's 100 buy; none of the sleeve's cash is spent,
    # and the unspent 100 of proceeds stays as cash, topping the sleeve up.
    assert buys == [("equity", 100.0)]
    assert result["unfunded_amount"] == 0.0


def test_new_cash_tops_up_an_under_target_combined_sleeve_as_cash():
    portfolio = _portfolio(
        ("ISA", [_hs("EQ1", 700, "equity", "broad_equity"), _h("CASH.GBP", 300, instrument_type="Cash")])
    )
    holdings = bucket_holdings(portfolio, frozenset({"bond"}))
    result = suggest_new_cash(holdings, _cash_short_policy(equity=50.0, short_gilts=50.0), 200.0, "isa")
    # The sleeve (300 of a 1200 total) is the only gap, so the 200 is kept as cash, not spent on short gilts.
    assert result["trades"] == []
    assert result["keep_as_cash"] == 200.0


# ------------------------------------------ commodity producers' shares (#11468)


def _producer(ticker, value, sub_asset_class):
    return {**_hs(ticker, value, "commodity", sub_asset_class), "commodity_equity": True}


def _producer_portfolio():
    # Total 1000: equity 500, gold miner 150, oil producer 50, physical gold ETC 300.
    return _portfolio(
        (
            "ISA",
            [
                _hs("EQ1", 500, "equity", "broad_equity"),
                _producer("B.N", 150, "gold"),
                _producer("BP.L", 50, "other_commodities"),
                {**_hs("SGLN.L", 300, "commodity", "gold"), "instrument_type": "ETC"},
            ],
        )
    )


def _producer_policy(as_commodity, **targets):
    return AllocationPolicy(targets=targets, tolerance_pct=5.0, commodity_equities_as_commodity=as_commodity)


def test_parse_policy_reads_commodity_equities_as_commodity():
    policy = parse_policy({"targets": {"equity": 60, "gold": 40}, "commodity_equities_as_commodity": False})
    assert policy.commodity_equities_as_commodity is False
    assert policy.to_dict() == {
        "targets": {"equity": 60.0, "gold": 40.0},
        "tolerance_pct": 5.0,
        "commodity_equities_as_commodity": False,
    }


def test_policy_counting_producers_as_commodity_keeps_its_old_shape():
    for data in ({"targets": {"equity": 100}}, {"targets": {"equity": 100}, "commodity_equities_as_commodity": True}):
        policy = parse_policy(data)
        assert policy.commodity_equities_as_commodity is True
        assert "commodity_equities_as_commodity" not in policy.to_dict()


def test_parse_policy_rejects_a_non_bool_commodity_equities_flag():
    with pytest.raises(ValueError, match="true or false"):
        parse_policy({"targets": {"equity": 100}, "commodity_equities_as_commodity": "no"})


def test_commodity_equities_flag_round_trips(tmp_path):
    (tmp_path / "alex").mkdir()
    save_allocation_policy("alex", _producer_policy(False, equity=100.0), tmp_path)
    assert load_allocation_policy("alex", tmp_path).commodity_equities_as_commodity is False
    stored = json.loads((tmp_path / "alex" / "settings.json").read_text())
    assert stored["allocation_policy"]["commodity_equities_as_commodity"] is False


def test_producers_count_as_commodity_by_default():
    plan = build_plan(_producer_portfolio(), _producer_policy(True, equity=60.0, gold=30.0, other_commodities=10.0))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["equity"]["current_value"] == 500.0
    assert rows["gold"]["current_value"] == 450.0
    assert rows["other_commodities"]["current_value"] == 50.0
    totals = {row["asset_class"]: row["current_value"] for row in plan["class_totals"]}
    assert totals == {"equity": 500.0, "commodity": 500.0}


def test_producers_count_as_equity_when_the_flag_is_off():
    plan = build_plan(_producer_portfolio(), _producer_policy(False, equity=60.0, gold=30.0, other_commodities=10.0))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["equity"]["current_value"] == 700.0
    assert sorted(p["ticker"] for p in rows["equity"]["holdings"]) == ["B.N", "BP.L", "EQ1"]
    # The physical ETC stays in gold; other commodities keeps only its target.
    assert [p["ticker"] for p in rows["gold"]["holdings"]] == ["SGLN.L"]
    assert rows["gold"]["current_value"] == 300.0
    assert rows["other_commodities"]["current_value"] == 0.0
    totals = {row["asset_class"]: row["current_value"] for row in plan["class_totals"]}
    assert totals == {"equity": 700.0, "commodity": 300.0}
    subs = {row["asset_class"]: row["current_value"] for row in plan["sub_classes"]}
    assert subs["broad_equity"] == 700.0
    assert subs["gold"] == 300.0


def test_producers_go_to_broad_equity_when_equity_is_split():
    policy = _producer_policy(False, broad_equity=50.0, small_cap_value=10.0, gold=40.0)
    plan = build_plan(_producer_portfolio(), policy)
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["broad_equity"]["current_value"] == 700.0
    assert "equity" not in rows
    assert rows["gold"]["current_value"] == 300.0


def test_trades_follow_the_producer_flag():
    # As commodity: gold 45% vs 30% is over, so it is sold. As equity: equity 70% vs 60% is over instead.
    targets = {"equity": 60.0, "gold": 30.0, "other_commodities": 10.0}
    on = build_plan(_producer_portfolio(), _producer_policy(True, **targets))
    off = build_plan(_producer_portfolio(), _producer_policy(False, **targets))
    on_trades = {(t["asset_class"], t["action"]) for t in on["trades"]}
    off_trades = {(t["asset_class"], t["action"]) for t in off["trades"]}
    assert ("gold", "sell") in on_trades
    assert ("equity", "sell") in off_trades
    assert ("gold", "sell") not in off_trades


def test_new_cash_follows_the_producer_flag():
    portfolio = _producer_portfolio()
    targets = {"equity": 50.0, "commodity": 50.0}
    off = _producer_policy(False, **targets)
    on = _producer_policy(True, **targets)
    # Off: equity 700, commodity 300; with 400 new the total is 1400, so commodity is 400 short.
    result = suggest_new_cash(
        bucket_holdings(portfolio, split_classes(off), commodity_equities_as_commodity=False), off, 400.0, "isa"
    )
    assert [(t["asset_class"], t["amount"]) for t in result["trades"]] == [("commodity", 400.0)]
    # On: 500 / 500, so the 400 is split evenly.
    result = suggest_new_cash(bucket_holdings(portfolio, split_classes(on)), on, 400.0, "isa")
    assert sorted((t["asset_class"], t["amount"]) for t in result["trades"]) == [
        ("commodity", 200.0),
        ("equity", 200.0),
    ]


def test_unmarked_commodity_holdings_never_move():
    portfolio = _portfolio(("ISA", [_hs("EQ1", 500, "equity"), _hs("GLD", 500, "commodity", "gold")]))
    plan = build_plan(portfolio, _producer_policy(False, equity=50.0, commodity=50.0))
    totals = {row["asset_class"]: row["current_value"] for row in plan["class_totals"]}
    assert totals == {"equity": 500.0, "commodity": 500.0}


# ------------------------------------------------- positions grouped by ticker (#11480)


def _pos(ticker, account_id, value, name=None, total=1000.0):
    return {
        "ticker": ticker,
        "name": name,
        "account_id": account_id,
        "account": account_id.upper(),
        "value_gbp": value,
        "pct": round(value / total * 100.0, 2) if value is not None else None,
    }


def test_group_by_ticker_sums_a_ticker_held_in_two_accounts():
    grouped = group_by_ticker(
        [_pos("IEFV.L", "isa", 145.86, "Europe Value"), _pos("IEFV.L", "sipp", 292.07, "Europe Value")], 1000.0
    )
    assert grouped == [
        {
            "ticker": "IEFV.L",
            "name": "Europe Value",
            "account_id": None,
            "account": None,
            "value_gbp": 437.93,
            "pct": 43.79,
            # Largest account first.
            "accounts": [
                {"account_id": "sipp", "account": "SIPP", "value_gbp": 292.07, "pct": 29.21},
                {"account_id": "isa", "account": "ISA", "value_gbp": 145.86, "pct": 14.59},
            ],
        }
    ]


def test_group_by_ticker_keeps_a_single_account_holding_as_it_was():
    single = _pos("VWRL.L", "isa", 250.0, "All-World")
    assert group_by_ticker([single], 1000.0) == [
        {**single, "accounts": [{"account_id": "isa", "account": "ISA", "value_gbp": 250.0, "pct": 25.0}]}
    ]


def test_group_by_ticker_sorts_by_combined_value_with_unpriced_last():
    grouped = group_by_ticker(
        [
            _pos("BIG.L", "isa", 300.0),
            _pos("SPLIT.L", "isa", 200.0),
            _pos("SPLIT.L", "sipp", 200.0),
            _pos("NOPRICE.L", "sipp", None, "Unpriced fund"),
            _pos("NOPRICE.L", "isa", None),
            # Priced in one account and not the other: valued from the priced part.
            _pos("HALF.L", "sipp", None),
            _pos("HALF.L", "isa", 50.0),
        ],
        1000.0,
    )
    assert [(p["ticker"], p["value_gbp"], p["pct"]) for p in grouped] == [
        ("SPLIT.L", 400.0, 40.0),
        ("BIG.L", 300.0, 30.0),
        ("HALF.L", 50.0, 5.0),
        ("NOPRICE.L", None, None),
    ]
    half, unpriced = grouped[2], grouped[3]
    assert [(a["account_id"], a["value_gbp"]) for a in half["accounts"]] == [("isa", 50.0), ("sipp", None)]
    # An all-unpriced ticker lists its accounts by id, and takes a name from whichever account has one.
    assert [a["account_id"] for a in unpriced["accounts"]] == ["isa", "sipp"]
    assert unpriced["name"] == "Unpriced fund"


def test_group_positions_by_ticker_defaults_on_and_is_only_saved_when_off(tmp_path):
    policy = parse_policy({"targets": {"equity": 100}})
    assert policy.group_positions_by_ticker is True
    assert "group_positions_by_ticker" not in policy.to_dict()
    off = parse_policy({"targets": {"equity": 100}, "group_positions_by_ticker": False})
    assert off.to_dict()["group_positions_by_ticker"] is False
    (tmp_path / "alex").mkdir()
    save_allocation_policy("alex", off, tmp_path)
    assert load_allocation_policy("alex", tmp_path).group_positions_by_ticker is False
    with pytest.raises(ValueError, match="true or false"):
        parse_policy({"targets": {"equity": 100}, "group_positions_by_ticker": "no"})


# ------------------------- cash with short gilts, no short-gilt target (#11493)


def _alex_like_portfolio():
    # Total 1000: equity 400, an ultrashort fund 300, cash 300; intermediate gilts held 0.
    return _portfolio(
        (
            "ISA",
            [
                _hs("EQ1", 400, "equity", "broad_equity"),
                _hs("ERNS.L", 300, "bond", "short_gilts"),
                _h("CASH.GBP", 300, instrument_type="Cash"),
            ],
        )
    )


def _alex_policy(flag=True):
    # The built-in 80/20: equity and intermediate gilts only, no short-gilt target.
    return AllocationPolicy(
        targets={"equity": 80.0, "intermediate_gilts": 20.0}, tolerance_pct=5.0, cash_with_short_gilts=flag
    )


def test_cash_joins_the_ultrashort_row_without_a_short_gilt_target():
    plan = build_plan(_alex_like_portfolio(), _alex_policy())
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert "cash" not in rows
    short = rows["short_gilts"]
    assert short["label"] == "Short gilts / ultrashort + cash"
    assert short["current_value"] == 600.0 and short["current_pct"] == 60.0
    assert short["target_pct"] == 0.0 and short["drift_pct"] == 60.0
    assert sorted(p["ticker"] for p in short["holdings"]) == ["CASH.GBP", "ERNS.L"]
    assert rows["intermediate_gilts"]["current_value"] == 0.0
    totals = {row["asset_class"]: row for row in plan["class_totals"]}
    assert "cash" not in totals and totals["bond"]["current_value"] == 600.0
    assert any("counts as part of Short gilts" in note for note in plan["notes"])


def test_without_the_flag_the_same_portfolio_keeps_cash_separate():
    plan = build_plan(_alex_like_portfolio(), _alex_policy(flag=False))
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert rows["short_gilts"]["current_value"] == 300.0
    assert rows["cash"]["current_value"] == 300.0


def test_the_ultrashort_row_appears_for_cash_alone_when_no_short_gilt_is_held():
    portfolio = _portfolio(
        ("ISA", [_hs("EQ1", 700, "equity", "broad_equity"), _h("CASH.GBP", 300, instrument_type="Cash")])
    )
    plan = build_plan(portfolio, _alex_policy())
    rows = {row["asset_class"]: row for row in plan["classes"]}
    assert "cash" not in rows  # the cash must not vanish from the table...
    assert rows["short_gilts"]["current_value"] == 300.0  # ...it sits in the ultrashort row
    assert [p["ticker"] for p in rows["short_gilts"]["holdings"]] == ["CASH.GBP"]


def test_trades_and_new_cash_work_without_a_short_gilt_target():
    holdings = bucket_holdings(_alex_like_portfolio(), frozenset({"bond"}))
    result = suggest_account_trades(holdings, _alex_policy())  # used to index a missing short-gilt target
    assert {t["asset_class"] for t in result["trades"]} <= {"equity", "intermediate_gilts"}
    assert all(t["action"] == "buy" for t in result["trades"])
    # Cash is the only spendable money here, so buys never exceed it.
    assert sum(t["amount"] for t in result["trades"]) <= 300.0 + 0.01

    plan = suggest_new_cash(holdings, _alex_policy(), 100.0, "isa")
    assert plan["account_id"] == "isa"
    assert sum(t["amount"] for t in plan["trades"]) + plan["keep_as_cash"] == pytest.approx(100.0)


@pytest.mark.parametrize(
    "targets, expected",
    [
        ({"broad_equity": 100}, {"broad_equity": 300.0}),
        ({"broad_equity": 50, "equity_income": 50}, {"broad_equity": 200.0, "equity_income": 100.0}),
        ({"broad_equity": 50, "equity_growth": 50}, {"broad_equity": 100.0, "equity_growth": 200.0}),
    ],
)
def test_untargeted_equity_styles_count_as_broad_equity(targets, expected):
    growth = {**_h("GRW.L", 200, "equity"), "sub_asset_class": "equity_growth"}
    income = {**_h("INC.L", 100, "equity"), "sub_asset_class": "equity_income"}
    holdings = bucket_for_policy(_portfolio(("isa", [growth, income])), AllocationPolicy(targets=targets))
    assert holdings.accounts[0].class_values == expected


def test_overdrawn_cash_is_left_out_of_the_total_and_reported():
    # Invented figures. The portfolio itself is worth 900: this is the gap a
    # reader sees between Strategy and the Dashboard or Pension Forecast (#11963).
    portfolio = _portfolio(
        ("ISA", [_h("VWRL.L", 1000, "equity")]),
        ("SIPP", [_h("CASH.GBP", -100, instrument_type="Cash")]),
    )

    plan = build_plan(portfolio, _policy(equity=100))

    assert plan["total_value"] == 1000
    assert plan["excluded_negative_value"] == -100
    assert plan["total_value"] + plan["excluded_negative_value"] == 900


def test_nothing_is_reported_excluded_without_negative_values():
    plan = build_plan(_portfolio(("ISA", [_h("VWRL.L", 1000, "equity"), _h("CASH.GBP", 0)])), _policy(equity=100))

    assert plan["excluded_negative_value"] == 0


def _cash_only_portfolio():
    cash = lambda value: _h("CASH.GBP", value, instrument_type="Cash")  # noqa: E731
    portfolio = _portfolio(
        ("ISA", [_h("EQ1", 400, "equity"), _h("BD1", 100, "bond"), cash(100)]),
        ("isa-2", [cash(300)]),
        ("SAVINGS", [cash(100)]),
    )
    portfolio["accounts"][1]["isa_kind"] = "cash"
    return portfolio


def test_cash_only_accounts_get_no_buys_and_fund_none():
    plan = build_plan(_cash_only_portfolio(), _policy(equity=80, bond=20))

    assert {t["account_id"] for t in plan["trades"]} == {"isa"}
    assert sum(t["amount"] for t in plan["trades"] if t["action"] == "buy") == pytest.approx(100)
    assert plan["unfunded_amount"] == pytest.approx(400 + 100 - 100)
    assert any("money held in other accounts is not counted" in n for n in plan["notes"])
    assert any("£400.00 of cash in isa-2, SAVINGS can only be held as cash" in n for n in plan["notes"])


def test_cash_only_accounts_still_count_in_drift():
    plan = build_plan(_cash_only_portfolio(), _policy(equity=80, bond=20))
    cash_row = next(r for r in plan["classes"] if r["asset_class"] == "cash")
    assert (cash_row["current_value"], cash_row["current_pct"]) == (500, 50.0)
    assert [a["cash"] for a in plan["accounts"]] == [100, 300, 100]


def test_new_cash_into_a_cash_only_account_stays_cash():
    holdings = bucket_holdings(_cash_only_portfolio())
    for account_id in ("isa-2", "savings"):
        result = suggest_new_cash(holdings, _policy(equity=80, bond=20), 100, account_id, from_held_cash=True)
        assert result["trades"] == []
        assert result["keep_as_cash"] == 100


def test_a_fund_in_a_cash_isa_is_not_sold_to_fund_buys():
    portfolio = _portfolio(("ISA", [_h("EQ1", 500, "equity")]), ("isa-2", [_h("MMF1", 500, "cash", "ETF")]))
    portfolio["accounts"][1]["isa_kind"] = "cash"

    plan = build_plan(portfolio, _policy(equity=100))

    assert plan["trades"] == []
    assert plan["unfunded_amount"] == pytest.approx(500)
    assert any("£500.00 of cash in isa-2 can only be held as cash" in n for n in plan["notes"])


def test_unfunded_when_the_only_cash_is_in_cash_only_accounts():
    portfolio = _portfolio(
        ("ISA", [_h("EQ1", 500, "equity")]),
        ("savings", [_h("MMF1", 500, "cash", "ETF")]),
    )

    plan = build_plan(portfolio, _policy(equity=100))

    assert plan["trades"] == []
    assert plan["unfunded_amount"] == pytest.approx(500)
    assert any("could not be funded" in n for n in plan["notes"])


def test_cash_only_note_needs_targets():
    plan = build_plan(_cash_only_portfolio(), AllocationPolicy())
    assert not any("can only be held as cash" in n for n in plan["notes"])


@pytest.mark.parametrize(
    "account, expected",
    [
        ({"account_type": "ISA", "isa_kind": "cash"}, True),
        ({"account_type": "ISA", "isa_kind": "stocks_and_shares"}, False),
        ({"account_type": "ISA", "holdings": [_h("CASH.GBP", 1)]}, False),
        ({"account_type": "savings", "holdings": []}, True),
        ({"account_type": "SAVINGS", "holdings": [_h("CASH.GBP", 1)]}, True),
        ({"account_type": "savings", "holdings": [_h("MMF1", 1, "cash", "ETF")]}, True),
        ({"account_type": "savings", "holdings": [_h("EQ1", 1, "equity")]}, False),
        ({"account_type": "SIPP", "holdings": [_h("CASH.GBP", 1)]}, False),
    ],
)
def test_holds_only_cash(account, expected):
    assert holds_only_cash(account) is expected


# ----------------------------------------------------------------- suggested instruments (#12056)


def _listed(ticker, value, asset_class, sub_class=None, name=None, **extra):
    return {**_h(ticker, value, asset_class), "sub_asset_class": sub_class, "name": name, **extra}


def _buy_hints(holdings, **targets):
    """Ticker named for each class bought, from one account holding ``holdings`` and spare cash."""
    portfolio = _portfolio(("ISA", [_h("CASH.GBP", 10_000, "cash"), *holdings]))
    plan = build_plan(portfolio, AllocationPolicy(targets=targets, tolerance_pct=1))
    return {t["asset_class"]: t["ticker"] for t in plan["trades"] if t["action"] == "buy"}


PRODUCERS = _listed("MINE.L", 100, "commodity", "gold", "Example Gold Producers UCITS ETF", commodity_equity=True)
BULLION = _listed("BAR.L", 10, "commodity", "gold", "Example Physical Gold ETC")


def test_gold_buy_never_names_a_producers_fund():
    assert _buy_hints([PRODUCERS], gold=100) == {"gold": None}
    # A smaller true match beats a larger holding that is not one.
    assert _buy_hints([PRODUCERS, BULLION], gold=100) == {"gold": "BAR.L"}


def test_unmarked_miners_are_not_a_commodity_buy():
    miners = _listed("MINE.L", 100, "commodity", name="Example Gold Miners UCITS ETF")
    assert _buy_hints([miners], commodity=100) == {"commodity": None}


@pytest.mark.parametrize("name", ["Example Credit Investments plc", "Example Income Fund"])
def test_equity_income_buy_never_names_a_credit_fund(name):
    fund = _listed("LEND.L", 100, "equity", "equity_income", name)
    assert _buy_hints([fund], equity_income=100) == {"equity_income": None}


def test_equity_income_buy_names_a_dividend_fund():
    fund = _listed("DIVI.L", 100, "equity", "equity_income", "Example Global Dividend UCITS ETF")
    assert _buy_hints([fund], equity_income=100) == {"equity_income": "DIVI.L"}


def test_broad_equity_buy_skips_a_folded_value_fund():
    value = _listed("VALU.L", 100, "equity", "equity_value", "Example Europe Value Factor UCITS ETF")
    world = _listed("WRLD.L", 10, "equity", "broad_equity", "Example World UCITS ETF")
    assert _buy_hints([value], broad_equity=100) == {"broad_equity": None}
    assert _buy_hints([value, world], broad_equity=100) == {"broad_equity": "WRLD.L"}


def test_sell_still_names_the_holding_that_makes_the_class_overweight():
    portfolio = _portfolio(("ISA", [PRODUCERS, _h("GILT.L", 10, "bond")]))
    plan = build_plan(portfolio, _policy(1, gold=10, bond=90))
    assert {(t["action"], t["asset_class"], t["ticker"]) for t in plan["trades"]} == {
        ("sell", "gold", "MINE.L"),
        ("buy", "bond", "GILT.L"),
    }


def test_plan_accounts_say_which_hold_only_cash():
    plan = build_plan(_cash_only_portfolio(), _policy(equity=100))
    flags = {a["id"]: a["cash_only"] for a in plan["accounts"]}
    assert True in flags.values() and False in flags.values()


def test_latest_price_times_keeps_the_newest_quote_and_unquoted_close():
    def priced(ticker, **fields):
        return {"ticker": ticker, "units": 1, "market_value_gbp": 10.0, **fields}

    holdings = [
        priced("AAA.L", last_price_time="2026-09-18T14:31:00Z", last_price_date="2026-09-17"),
        priced("BBB.L", last_price_time="2026-09-18T09:00:00Z"),
        priced("CCC.L", last_price_date="2026-09-16"),
        priced("DDD.L", last_price_date="2026-09-15"),
        # Quoted, so its (newer) close date is not an unquoted close.
        priced("EEE.L", last_price_time="2026-09-10T10:00:00Z", last_price_date="2026-09-25"),
        priced("CASH.GBP", last_price_date="2026-09-20", instrument_type="Cash"),
        priced("EMPTY.L", units=0, last_price_date="2026-09-21"),
        priced("UNPRICED.L", market_value_gbp=None, last_price_date="2026-09-22"),
    ]
    assert latest_price_times({"accounts": [{"holdings": holdings}]}) == {
        "quote_time": "2026-09-18T14:31:00Z",
        "close_date": "2026-09-16",
    }
    assert latest_price_times({"accounts": []}) == {"quote_time": None, "close_date": None}
