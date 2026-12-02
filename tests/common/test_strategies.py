"""Strategy library: built-in definitions, user CRUD, apply and "modified" (#9653)."""

from __future__ import annotations

import json

import pytest

from backend.common.allocation_policy import AllocationPolicy, load_allocation_policy, save_allocation_policy
from backend.common.settings_file import SettingsUnreadableError
from backend.common.strategies import (
    BACKTEST_PRESET_IDS,
    BUILTIN_STRATEGIES,
    BuiltinStrategyError,
    StrategyNotFoundError,
    active_strategy,
    apply_strategy,
    backtest_presets,
    create_strategy,
    delete_strategy,
    duplicate_strategy,
    get_strategy,
    list_strategies,
    load_user_strategies,
    matching_strategy,
    update_strategy,
    validate_targets,
)
from backend.common.sub_asset_class import policy_targets

GB_50_50 = {"equity": 40.0, "long_gilts": 10.0, "intermediate_gilts": 10.0, "short_gilts": 20.0, "gold": 20.0}


@pytest.fixture()
def root(tmp_path):
    (tmp_path / "alex").mkdir()
    return tmp_path


def _settings(root):
    return json.loads((root / "alex" / "settings.json").read_text())


@pytest.mark.parametrize("strategy", BUILTIN_STRATEGIES, ids=lambda s: s.id)
def test_every_builtin_validates_and_is_documented(strategy):
    assert validate_targets(strategy.targets) == strategy.targets
    assert strategy.builtin is True
    assert strategy.name and strategy.description and strategy.source and strategy.uk_mapping


def test_builtin_ids_are_unique():
    ids = [s.id for s in BUILTIN_STRATEGIES]
    assert len(ids) == len(set(ids))


# allotmint-pro builds backtest_portfolio's PRESETS from backtest_presets() (#9710), so these
# pin the conversion rather than a second copy of the weights.
@pytest.mark.parametrize("preset", BACKTEST_PRESET_IDS)
def test_backtest_presets_round_trip_to_builtin_targets(preset):
    weights = backtest_presets()[preset]
    assert sum(weights.values()) == pytest.approx(1.0)
    builtin = get_strategy("alex", preset)
    assert policy_targets({k: v * 100 for k, v in weights.items()}) == pytest.approx(builtin.targets)


def test_backtest_presets_keep_preset_order():
    assert list(backtest_presets()) == ["60_40", "80_20", "permanent", "all_weather", "golden_butterfly"]


def test_backtest_presets_use_backtest_block_names():
    # The backtest's sleeves are ``equity`` and ``commodities``; the policy's are
    # ``broad_equity`` (beside small_cap_value) and ``other_commodities`` (beside gold, #9718).
    presets = backtest_presets()
    assert get_strategy("alex", "golden_butterfly").targets["broad_equity"] == 20.0
    assert presets["golden_butterfly"]["equity"] == pytest.approx(0.20)
    assert get_strategy("alex", "all_weather").targets["other_commodities"] == 7.5
    assert presets["all_weather"]["commodities"] == pytest.approx(0.075)
    assert not {"broad_equity", "other_commodities"} & {k for weights in presets.values() for k in weights}


def test_golden_butterfly_50_50_variant():
    assert get_strategy("alex", "golden_butterfly_no_scv_50_50").targets == GB_50_50


@pytest.mark.parametrize(
    "strategy_id, expected",
    [
        ("swensen", {"equity": 50.0, "property": 20.0, "intermediate_gilts": 15.0, "index_linked": 15.0}),
        ("larry", {"small_cap_value": 30.0, "intermediate_gilts": 35.0, "index_linked": 35.0}),
        ("barbell", {"cash": 45.0, "short_gilts": 45.0, "equity": 10.0}),
        (
            "defensive_income",
            {"equity": 35.0, "corporate_bonds": 20.0, "index_linked": 15.0, "short_gilts": 15.0, "cash": 15.0},
        ),
    ],
)
def test_reference_strategies(strategy_id, expected):
    assert get_strategy("alex", strategy_id).targets == expected


@pytest.mark.parametrize(
    "strategy_id, styles",
    [
        ("equity_styles", {"equity_growth", "equity_value", "equity_income", "low_volatility"}),
        ("equity_growth_value_income", {"equity_growth", "equity_value", "equity_income"}),
    ],
)
def test_equity_style_blends(root, strategy_id, styles):
    assert strategy_id in {strategy.id for strategy in list_strategies("alex", root)}
    targets = get_strategy("alex", strategy_id, root).targets
    assert set(targets) == styles
    assert sum(targets.values()) == pytest.approx(100.0)


def test_builtin_targets_are_distinct(root):
    for strategy in BUILTIN_STRATEGIES:
        assert matching_strategy(strategy.targets, "alex", root) is strategy


@pytest.mark.parametrize(
    "strategy_id, gilts",
    [
        ("golden_butterfly_intermediate", {"intermediate_gilts": 20.0}),
        ("golden_butterfly_50_50", {"long_gilts": 10.0, "intermediate_gilts": 10.0}),
    ],
)
def test_golden_butterfly_gilt_variants_keep_small_cap_value(strategy_id, gilts):
    expected = {"broad_equity": 20.0, "small_cap_value": 20.0, **gilts, "short_gilts": 20.0, "gold": 20.0}
    assert get_strategy("alex", strategy_id).targets == expected


def test_list_puts_builtins_first_and_flags_them(root):
    create_strategy("alex", {"name": "Mine", "targets": {"equity": 100}}, root)
    dicts = [s.to_dict() for s in list_strategies("alex", root)]
    assert dicts[0]["id"] == "60_40"
    assert [d["builtin"] for d in dicts] == [True] * len(BUILTIN_STRATEGIES) + [False]
    assert dicts[-1]["name"] == "Mine"


def test_create_update_delete_round_trip(root):
    (root / "alex" / "settings.json").write_text(json.dumps({"hold_days_min": 30}))
    created = create_strategy(
        "alex", {"name": " Mine ", "description": "d", "targets": {"Equities": 70, "bond": 30}}, root
    )
    assert created.id.startswith("user-")
    assert created.name == "Mine"
    assert created.targets == {"equity": 70.0, "bond": 30.0}

    updated = update_strategy("alex", created.id, {"name": "Renamed"}, root)
    assert updated.name == "Renamed"
    assert updated.targets == created.targets
    assert get_strategy("alex", created.id, root).name == "Renamed"

    delete_strategy("alex", created.id, root)
    assert load_user_strategies("alex", root) == []
    assert _settings(root)["hold_days_min"] == 30


@pytest.mark.parametrize(
    "body, match",
    [
        ({"name": "", "targets": {"equity": 100}}, "Name is required"),
        ({"name": "x" * 81, "targets": {"equity": 100}}, "at most 80"),
        ({"name": "Bad", "targets": {"equity": 60}}, "total 100"),
        ({"name": "Bad", "targets": {}}, "at least one target"),
        ({"name": "Bad", "targets": {"equity": 50, "broad_equity": 50}}, "either as a whole or by sub-class"),
        ({"name": "Bad", "targets": {"crypto": 100}}, "Unknown asset class"),
    ],
)
def test_create_rejects_invalid(root, body, match):
    with pytest.raises(ValueError, match=match):
        create_strategy("alex", body, root)
    assert not (root / "alex" / "settings.json").exists()


def test_builtins_cannot_be_edited_or_deleted(root):
    with pytest.raises(BuiltinStrategyError, match="duplicate"):
        update_strategy("alex", "permanent", {"name": "Mine"}, root)
    with pytest.raises(BuiltinStrategyError):
        delete_strategy("alex", "permanent", root)
    assert get_strategy("alex", "permanent", root).targets["gold"] == 25.0


def test_unknown_strategy_raises(root):
    with pytest.raises(StrategyNotFoundError):
        get_strategy("alex", "user-nope", root)
    with pytest.raises(StrategyNotFoundError):
        update_strategy("alex", "user-nope", {"name": "x"}, root)
    with pytest.raises(StrategyNotFoundError):
        delete_strategy("alex", "user-nope", root)


def test_duplicate_builtin_makes_an_editable_copy(root):
    copy = duplicate_strategy("alex", "golden_butterfly", accounts_root=root)
    assert copy.name == "Copy of Golden Butterfly"
    assert copy.targets == get_strategy("alex", "golden_butterfly").targets
    assert copy.extra["duplicated_from"] == "golden_butterfly"
    edited = update_strategy("alex", copy.id, {"targets": {"equity": 50, "gold": 50}}, root)
    assert edited.targets == {"equity": 50.0, "gold": 50.0}
    assert get_strategy("alex", "golden_butterfly").targets["gold"] == 20.0


def test_duplicate_user_strategy_with_name(root):
    original = create_strategy("alex", {"name": "Mine", "targets": {"equity": 100}}, root)
    copy = duplicate_strategy("alex", original.id, "Mine v2", root)
    assert copy.id != original.id
    assert [s.name for s in load_user_strategies("alex", root)] == ["Mine", "Mine v2"]


def test_apply_writes_policy_keeps_tolerance_and_records_active(root):
    save_allocation_policy("alex", AllocationPolicy({"equity": 100.0}, 3.0), root)
    policy = apply_strategy("alex", "golden_butterfly_no_scv_50_50", root)
    assert policy.targets == GB_50_50
    assert policy.tolerance_pct == 3.0
    assert load_allocation_policy("alex", root).targets == GB_50_50

    active = active_strategy("alex", root)
    assert active["id"] == "golden_butterfly_no_scv_50_50"
    assert active["name"] == "Golden Butterfly without small-value, 50/50 gilts"
    assert active["builtin"] is True
    assert active["modified"] is False
    assert active["applied_targets"] == GB_50_50


def test_apply_keeps_every_sub_class_target(root):
    policy = apply_strategy("alex", "golden_butterfly", root)
    assert set(policy.targets) == {"broad_equity", "small_cap_value", "long_gilts", "short_gilts", "gold"}
    assert sum(policy.targets.values()) == pytest.approx(100.0)


def test_editing_targets_after_apply_marks_modified(root):
    apply_strategy("alex", "60_40", root)
    save_allocation_policy("alex", AllocationPolicy({"equity": 70.0, "intermediate_gilts": 30.0}), root)
    assert active_strategy("alex", root)["modified"] is True
    save_allocation_policy("alex", AllocationPolicy({"equity": 60.0, "intermediate_gilts": 40.0}), root)
    assert active_strategy("alex", root)["modified"] is False


def test_active_reports_edited_and_deleted_user_strategy(root):
    mine = create_strategy("alex", {"name": "Mine", "targets": {"equity": 100}}, root)
    apply_strategy("alex", mine.id, root)
    update_strategy("alex", mine.id, {"targets": {"equity": 90, "gold": 10}}, root)
    active = active_strategy("alex", root)
    assert active["strategy_changed"] is True
    assert active["modified"] is False

    delete_strategy("alex", mine.id, root)
    active = active_strategy("alex", root)
    assert active["exists"] is False
    assert active["name"] == "Mine"


def test_no_active_strategy_for_an_existing_custom_policy(root):
    save_allocation_policy("alex", AllocationPolicy({"equity": 100.0}), root)
    assert active_strategy("alex", root) is None
    assert load_allocation_policy("alex", root).targets == {"equity": 100.0}


def test_invalid_stored_entries_are_skipped_but_kept(root):
    (root / "alex" / "settings.json").write_text(
        json.dumps({"strategies": [{"id": "user-bad", "name": "Bad", "targets": {"equity": 10}}, "junk"]})
    )
    assert load_user_strategies("alex", root) == []
    create_strategy("alex", {"name": "Good", "targets": {"equity": 100}}, root)
    stored = _settings(root)["strategies"]
    assert stored[0]["id"] == "user-bad"
    assert stored[1] == "junk"
    assert len(stored) == 3


def test_corrupt_settings_are_never_overwritten(root):
    path = root / "alex" / "settings.json"
    path.write_text("{not json")
    assert load_user_strategies("alex", root) == []
    with pytest.raises(SettingsUnreadableError):
        create_strategy("alex", {"name": "Mine", "targets": {"equity": 100}}, root)
    with pytest.raises(SettingsUnreadableError):
        apply_strategy("alex", "60_40", root)
    assert path.read_text() == "{not json"


def test_matching_strategy_finds_builtin_then_user(root):
    assert matching_strategy(GB_50_50, "alex", root).id == "golden_butterfly_no_scv_50_50"
    mine = create_strategy("alex", {"name": "Mine", "targets": {"equity": 55, "gold": 45}}, root)
    assert matching_strategy({"equity": 55, "gold": 45}, "alex", root).id == mine.id
    assert matching_strategy({"equity": 1, "gold": 99}, "alex", root) is None
    assert matching_strategy({}, "alex", root) is None


def test_apply_keeps_cash_with_short_gilts_when_the_strategy_targets_short_gilts(root):
    policy = AllocationPolicy({"equity": 80.0, "short_gilts": 20.0}, 5.0, cash_with_short_gilts=True)
    save_allocation_policy("alex", policy, root)
    assert apply_strategy("alex", "golden_butterfly", root).cash_with_short_gilts is True
    assert load_allocation_policy("alex", root).cash_with_short_gilts is True


def test_apply_keeps_cash_with_short_gilts_for_a_strategy_with_only_intermediate_gilts(root):
    # 60/40 targets Intermediate gilts and no Short gilts: the flag still applies (#11493).
    policy = AllocationPolicy({"equity": 80.0, "short_gilts": 20.0}, 5.0, cash_with_short_gilts=True)
    save_allocation_policy("alex", policy, root)
    assert apply_strategy("alex", "60_40", root).cash_with_short_gilts is True
    assert load_allocation_policy("alex", root).cash_with_short_gilts is True


def test_apply_drops_cash_with_short_gilts_when_the_strategy_has_no_bond_sub_class(root):
    policy = AllocationPolicy({"equity": 80.0, "short_gilts": 20.0}, 5.0, cash_with_short_gilts=True)
    save_allocation_policy("alex", policy, root)
    assert apply_strategy("alex", "100_equity", root).cash_with_short_gilts is False
    assert load_allocation_policy("alex", root).cash_with_short_gilts is False


def test_apply_keeps_counting_commodity_producers_as_equity(root):
    policy = AllocationPolicy({"equity": 80.0, "gold": 20.0}, 5.0, commodity_equities_as_commodity=False)
    save_allocation_policy("alex", policy, root)
    assert apply_strategy("alex", "60_40", root).commodity_equities_as_commodity is False
    assert load_allocation_policy("alex", root).commodity_equities_as_commodity is False


def test_apply_keeps_grouping_positions_by_ticker_off(root):
    save_allocation_policy("alex", AllocationPolicy({"equity": 100.0}, 5.0, group_positions_by_ticker=False), root)
    assert apply_strategy("alex", "60_40", root).group_positions_by_ticker is False
    assert load_allocation_policy("alex", root).group_positions_by_ticker is False
