"""The cash-drag report on a synthetic owner with fictional rates (#11671)."""

import json
from datetime import date
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.cash_drag.rates import load_rate_list
from backend.cash_drag.report import build_report, split_cash, yearly_difference
from backend.config import config

from .conftest import OWNER, SOURCE, TODAY, Household, rate, write_json


def report(household: Household, **kwargs: Any) -> dict[str, Any]:
    kwargs.setdefault("as_of", TODAY)
    return build_report(OWNER, household.accounts_root, **kwargs)


def only_account(result: dict[str, Any]) -> dict[str, Any]:
    assert len(result["accounts"]) == 1
    return result["accounts"][0]


def test_ten_thousand_at_one_percent_against_four_is_three_hundred_a_year(household):
    household.account("savings", 10_000, interest_rate=1.0)

    result = report(household)

    row = only_account(result)
    assert row["status"] == "compared"
    assert row["difference_gbp"] == 300.0
    assert row["best_rate_id"] == "saver"
    assert result["totals"]["difference_gbp"] == 300.0
    best = row["candidates"][0]
    assert (best["source_url"], best["as_of"]) == (SOURCE + "saver", "2026-11-20")


def test_unrecorded_rate_is_unknown_and_left_out_of_the_total(household):
    household.account("savings", 10_000, interest_rate=1.0)
    household.account("brokerage", 50_000)

    result = report(household)

    unknown = next(row for row in result["accounts"] if row["account_id"] == "brokerage")
    assert unknown["status"] == "rate_unknown"
    assert unknown["current_rate_pct"] is None
    assert unknown["difference_gbp"] is None
    assert all(candidate["difference_gbp"] is None for candidate in unknown["candidates"])
    assert result["totals"]["difference_gbp"] == 300.0
    assert result["totals"]["accounts_rate_unknown"] == 1


def test_total_is_unknown_rather_than_zero_when_nothing_can_be_compared(household):
    household.account("savings", 10_000)

    assert report(household)["totals"]["difference_gbp"] is None


def test_recorded_rate_above_every_entry_gives_a_zero_difference(household):
    household.account("savings", 10_000, interest_rate=6.0)

    row = only_account(report(household))

    assert (row["difference_gbp"], row["best_rate_id"]) == (0.0, None)


def test_stale_entry_is_flagged_and_left_out_of_the_headline(household):
    household.account("savings", 10_000, interest_rate=1.0)
    household.rates([rate("old", 9.0, ["unwrapped"], as_of="2026-01-01"), rate("saver", 4.0, ["unwrapped"])])

    result = report(household)

    row = only_account(result)
    old = next(c for c in row["candidates"] if c["id"] == "old")
    assert (old["stale"], old["category"], old["reason"]) == (True, "excluded", "stale")
    assert row["difference_gbp"] == 300.0
    assert result["rate_list"]["stale_entries"] == 1


def test_stale_pension_transfer_entry_shows_no_figure(household):
    household.account("sipp", 30_000, interest_rate=1.0, provider_id="example-pensions")
    household.rates([rate("elsewhere", 5.0, ["sipp_cash"], as_of="2026-01-01")])

    row = only_account(report(household, providers={"example-pensions": "Example Pensions"}))

    candidate = row["candidates"][0]
    assert (candidate["stale"], candidate["difference_gbp"], row["difference_gbp"]) == (True, None, None)


def test_staleness_age_is_configurable(household):
    household.account("savings", 10_000, interest_rate=1.0)

    row = only_account(report(household, max_age_days=5))

    assert row["difference_gbp"] is None
    assert row["candidates"][0]["reason"] == "stale"


def test_ended_bonus_is_not_counted(household):
    household.account("savings", 10_000, interest_rate=1.0)
    household.rates([rate("bonus", 5.0, ["unwrapped"], bonus_end_date="2026-11-30")])

    candidate = only_account(report(household))["candidates"][0]

    assert (candidate["category"], candidate["reason"], candidate["difference_gbp"]) == (
        "excluded",
        "bonus_ended",
        None,
    )


def test_reserve_reduces_the_amount_compared(household):
    household.account("savings", 10_000, interest_rate=1.0)
    write_json(household.owner_dir / "settings.json", {"cash_drag": {"reserves_gbp": {"savings": 4000}}})

    row = only_account(report(household))

    assert (row["reserved_gbp"], row["comparable_gbp"], row["difference_gbp"]) == (4000.0, 6000.0, 180.0)


def test_cash_waiting_for_a_deployment_schedule_is_shown_separately(household):
    household.account("savings", 10_000, interest_rate=1.0)
    schedule = {
        "id": "s1",
        "created": "2026-11-01T00:00:00+00:00",
        "account": "savings",
        "total_amount_minor": 250_000,
        "tranches": 5,
        "start_date": "2027-01-01",
    }
    write_json(household.owner_dir / "settings.json", {"cash_deployment": {"schedules": [schedule]}})

    row = only_account(report(household))

    assert (row["scheduled_gbp"], row["comparable_gbp"], row["difference_gbp"]) == (2500.0, 7500.0, 225.0)


def test_balance_limits_and_tiers(household):
    household.account("savings", 10_000, interest_rate=1.0)
    household.rates(
        [
            rate("capped", 4.0, ["unwrapped"], max_balance_gbp=2000),
            rate("big-only", 9.0, ["unwrapped"], min_balance_gbp=20_000),
            rate("tiered", 1.0, ["unwrapped"], tiers=[{"min_balance_gbp": 5000, "rate_pct": 2.0}]),
        ]
    )

    row = only_account(report(household))

    by_id = {c["id"]: c for c in row["candidates"]}
    assert (by_id["capped"]["amount_gbp"], by_id["capped"]["difference_gbp"]) == (2000.0, 60.0)
    assert by_id["big-only"]["reason"] == "below_minimum"
    assert (by_id["tiered"]["rate_pct"], by_id["tiered"]["difference_gbp"]) == (2.0, 100.0)
    assert row["best_rate_id"] == "tiered"


def test_a_product_maximum_applies_across_accounts(household):
    household.account("savings", 10_000, interest_rate=1.0)
    household.account("brokerage", 8_000, interest_rate=1.0)
    household.rates([rate("capped", 4.0, ["unwrapped"], max_balance_gbp=12_000)])

    assert report(household)["totals"]["difference_gbp"] == 360.0


def test_a_shared_maximum_goes_to_the_account_gaining_most_per_pound(household):
    household.account("savings", 100_000, interest_rate=3.9)
    household.account("brokerage", 1_000, interest_rate=0.0)
    household.rates([rate("capped", 4.0, ["unwrapped"], max_balance_gbp=10_000)])

    result = report(household)

    rows = {row["account_id"]: row for row in result["accounts"]}
    assert (rows["brokerage"]["difference_gbp"], rows["savings"]["difference_gbp"]) == (40.0, 9.0)
    assert [row["account_id"] for row in result["accounts"]] == ["savings", "brokerage"]


def test_access_type_filters_the_comparison(household):
    household.account("savings", 10_000, interest_rate=1.0)
    household.rates([rate("saver", 4.0, ["unwrapped"]), rate("bond", 5.0, ["unwrapped"], access="fixed")])

    assert only_account(report(household))["best_rate_id"] == "saver"
    assert [c["id"] for c in only_account(report(household, access="fixed"))["candidates"]] == ["bond"]


def test_non_sterling_accounts_and_foreign_cash_are_not_compared(household):
    household.account("brokerage", 10_000, interest_rate=1.0, currency="USD")
    household.account("savings", 10_000, interest_rate=1.0, cash_ticker="CASH.USD")

    rows = {row["account_id"]: row for row in report(household)["accounts"]}

    assert rows["brokerage"]["status"] == "not_compared_currency"
    assert rows["brokerage"]["candidates"] == []
    assert rows["savings"]["comparable_gbp"] == 0.0
    assert rows["savings"]["foreign_cash_gbp"] > 0


def test_unvalued_foreign_cash_is_named_even_beside_sterling_cash(household):
    household.account("savings", 10_000, interest_rate=1.0)
    path = household.owner_dir / "savings.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["holdings"].append({"ticker": "CASH.CHF", "units": 500, "cost_basis_gbp": 400})
    write_json(path, document)

    result = report(household)

    assert only_account(result)["comparable_gbp"] == 10_000.0
    assert [item["account_id"] for item in result["unvalued_accounts"]] == ["savings"]


def test_cash_with_no_sterling_value_is_named_not_dropped(household):
    household.account("savings", 10_000, currency="CHF", cash_ticker="CASH.CHF")

    result = report(household)

    assert result["accounts"] == []
    assert [item["account_id"] for item in result["unvalued_accounts"]] == ["savings"]


def test_platform_rate_is_shown_with_any_disagreement(household):
    household.account("sipp", 30_000, interest_rate=1.0, provider_id="example-pensions")
    platform = {
        "id": "platform",
        "provider": "Example Pensions",
        "label": "SIPP cash",
        "wrapper": "sipp_cash",
        "tiers": [{"min_balance_gbp": 0, "rate_pct": 1.5}, {"min_balance_gbp": 20_000, "rate_pct": 2.5}],
        "source_url": SOURCE,
        "as_of": "2026-11-20",
    }
    household.rates([], platform_rates=[platform])

    row = only_account(report(household, providers={"example-pensions": "Example Pensions"}))

    assert [item["rate_pct"] for item in row["platform_rates"]] == [2.5]
    assert row["platform_disagrees"] is True
    assert row["difference_gbp"] is None


def pension_platform(*tiers: tuple[float, float], as_of: str = "2026-11-20") -> dict[str, Any]:
    return {
        "id": "platform",
        "provider": "Example Pensions",
        "label": "SIPP cash",
        "wrapper": "sipp_cash",
        "tiers": [{"min_balance_gbp": low, "rate_pct": pct} for low, pct in tiers],
        "source_url": SOURCE,
        "as_of": as_of,
    }


def test_platform_rate_says_whether_it_needs_drawdown(household):
    household.account("sipp", 30_000, interest_rate=1.0, provider_id="example-pensions")
    drawdown = {**pension_platform((0, 3.0)), "id": "drawdown", "drawdown_only": True}
    household.rates([], platform_rates=[pension_platform((0, 2.5)), drawdown])

    row = only_account(report(household, providers={"example-pensions": "Example Pensions"}))

    assert [(item["id"], item["drawdown_only"]) for item in row["platform_rates"]] == [
        ("platform", False),
        ("drawdown", True),
    ]


def test_shipped_drawdown_rates_are_marked():
    rate_list, _ = load_rate_list()

    labelled = [item for item in rate_list.platform_rates if "drawdown" in item.label.lower()]

    assert labelled
    assert all(item.drawdown_only for item in labelled)


def test_platform_rate_read_after_the_report_date_is_left_out(household):
    household.account("sipp", 30_000, interest_rate=1.0, provider_id="example-pensions")
    household.rates([], platform_rates=[pension_platform((0, 2.5), as_of="2026-12-20")])

    row = only_account(report(household, providers={"example-pensions": "Example Pensions"}))

    assert (row["platform_rates"], row["platform_disagrees"]) == ([], None)


def test_platform_tier_uses_sterling_cash_only(household):
    household.account("sipp", 5_000, interest_rate=1.0, provider_id="example-pensions")
    path = household.owner_dir / "sipp.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["holdings"].append({"ticker": "CASH.USD", "units": 100_000, "cost_basis_gbp": 75_000})
    write_json(path, document)
    household.rates([], platform_rates=[pension_platform((0, 1.0), (20_000, 2.5))])

    row = only_account(report(household, providers={"example-pensions": "Example Pensions"}))

    assert row["foreign_cash_gbp"] > 20_000
    assert [item["rate_pct"] for item in row["platform_rates"]] == [1.0]


def test_invalid_rate_list_compares_nothing_and_says_so(household):
    household.account("savings", 10_000, interest_rate=1.0)
    household.rates([{**rate("saver", 4.0, ["unwrapped"]), "source_url": ""}])

    result = report(household)

    assert result["rate_list"]["error"] == "rate_data_unusable"
    assert result["totals"]["difference_gbp"] is None
    assert only_account(result)["candidates"] == []


def test_bank_rate_is_absent_when_the_series_is_not_stored(household, monkeypatch):
    import pandas as pd

    monkeypatch.setattr("backend.cash_drag.report.load_boe_series", lambda *a, **k: pd.DataFrame())
    household.account("savings", 100)

    assert report(household)["bank_rate"] is None


def test_split_cash_never_goes_negative():
    amounts = split_cash(cash=100, foreign=30, reserve=500, scheduled=500)

    assert (amounts["reserved_gbp"], amounts["scheduled_gbp"], amounts["comparable_gbp"]) == (70.0, 0.0, 0.0)
    assert yearly_difference(10_000, 4.0, 1.0) == 300.0


@pytest.fixture
def client(household, monkeypatch) -> TestClient:
    monkeypatch.setattr(config, "disable_auth", True)
    app = create_app()
    app.state.accounts_root = household.accounts_root
    return TestClient(app)


def test_route_returns_the_report_and_stores_a_reserve(household, client):
    household.account("savings", 10_000, interest_rate=1.0)
    ledger = household.owner_dir / "savings.json"
    before = ledger.read_bytes()

    saved = client.put(f"/cash-drag/{OWNER}/reserves/savings", json={"amount_gbp": 2500})
    response = client.get(f"/cash-drag/{OWNER}", params={"as_of": TODAY.isoformat()})

    assert saved.status_code == 200, saved.text
    assert response.status_code == 200, response.text
    assert response.json()["totals"]["difference_gbp"] == 225.0
    assert ledger.read_bytes() == before
    client.put(f"/cash-drag/{OWNER}/reserves/savings", json={"amount_gbp": 0})
    assert client.get(f"/cash-drag/{OWNER}", params={"as_of": TODAY.isoformat()}).json()["totals"]["reserved_gbp"] == 0


@pytest.mark.parametrize(
    "path,body,status",
    [
        (f"/cash-drag/{OWNER}/reserves/nothing", {"amount_gbp": 1}, 404),
        (f"/cash-drag/{OWNER}/reserves/person", {"amount_gbp": 1}, 404),
        (f"/cash-drag/{OWNER}/reserves/savings", {"amount_gbp": -1}, 422),
        ("/cash-drag/nobody/reserves/savings", {"amount_gbp": 1}, 404),
    ],
)
def test_route_rejects_bad_reserves(household, client, path, body, status):
    household.account("savings", 10_000)

    assert client.put(path, json=body).status_code == status


def test_route_reports_unreadable_settings(household, client):
    household.account("savings", 10_000)
    (household.owner_dir / "settings.json").write_text("{not json", encoding="utf-8")

    assert client.get(f"/cash-drag/{OWNER}").status_code == 409


def test_report_date_defaults_to_today(household):
    household.account("savings", 100)

    assert build_report(OWNER, household.accounts_root)["as_of"] == date.today().isoformat()
