"""``backend.pension_page.calculations`` against the cases the frontend also asserts (#11563)."""

import datetime as dt
import json
from pathlib import Path

import pytest

from backend.common.pension_settings import LumpSum, OtherIncome, PensionForecastSettings
from backend.pension_page import calculations as calc

PARITY = json.loads((Path(__file__).parents[2] / "data" / "pension_page_parity.json").read_text(encoding="utf-8"))


def _settings(data):
    return PensionForecastSettings.model_validate(data)


@pytest.mark.parametrize("case", PARITY["contributions"])
def test_monthly_contributions_match_page(case):
    result = calc.monthly_contributions(_settings(case["settings"]))
    assert {
        "own": result.own,
        "employer": result.employer,
        "needs_salary": result.needs_salary,
        "capped": result.capped,
    } == case["expected"]


@pytest.mark.parametrize("case", PARITY["budgets"])
def test_household_budget_matches_page(case):
    own = _settings(case["own"])
    partner = None if case["partner"] is None else _settings(case["partner"])
    chosen = own if calc.household_budget_source(own, partner) == "own" else partner
    assert calc.monthly_expenses(chosen) == case["expected_monthly"]


@pytest.mark.parametrize("case", PARITY["isa_account_types"])
def test_isa_accounts_match_page(case):
    assert calc.is_adult_isa_account(case["account_type"]) is case["expected"]


def test_isa_value_sums_adult_isas_only():
    accounts = [
        {"account_type": "isa", "value_estimate_gbp": 100.0},
        {"account_type": "jisa", "value_estimate_gbp": 50.0},
        {"account_type": "sipp", "value_estimate_gbp": 70.0},
        {"account_type": "stocks-isa", "value_estimate_gbp": None},
    ]
    assert calc.isa_value_gbp(accounts) == 100.0


@pytest.mark.parametrize("case", PARITY["take_home"])
def test_take_home_pay_matches_page(case):
    assert calc.take_home_pay(**case["input"]) == pytest.approx(case["expected"])


@pytest.mark.parametrize("case", PARITY["retirement_dates"])
def test_retirement_date_matches_page(case):
    assert calc.retirement_date(case["dob"], case["retirement_age"]).isoformat() == case["expected"]


@pytest.mark.parametrize("case", PARITY["cashflows"])
def test_cashflow_matches_page(case):
    people = [
        calc.CashflowPerson(
            **{
                **p,
                "lump_sums": tuple(LumpSum.model_validate(lump) for lump in p["lump_sums"]),
                "other_income": tuple(OtherIncome.model_validate(item) for item in p.get("other_income", [])),
            }
        )
        for p in case["people"]
    ]
    rows = calc.build_cashflow(
        people,
        case["retirement_spending"],
        case["current_year"],
        case["current_monthly"],
        case["starting_savings"],
        today=dt.date.fromisoformat(case["today"]) if case.get("today") else None,
        savings_growth_pct=case.get("savings_growth_pct"),
    )
    assert len(rows) == len(case["expected_rows"])
    for row, expected in zip(rows, case["expected_rows"]):
        assert [e["age"] for e in row["people"]] == expected["ages"]
        assert [e["status"] for e in row["people"]] == expected["statuses"]
        assert [e["income"] for e in row["people"]] == pytest.approx(expected["incomes"])
        for key in ("year", "total", "lump_sum", "spending", "savings_used", "net", "balance", "gap"):
            assert row[key] == (None if expected[key] is None else pytest.approx(expected[key])), key
        # Both are absent from a row without other income.
        for key in ("other_income", "pot_contributions"):
            assert row.get(key) == (pytest.approx(expected[key]) if key in expected else None), key
    assert [row["year"] for row in calc.income_milestones(rows)] == case["expected_milestone_years"]
    if "expected_survivor_pensions" in case:
        # A partner's DB survivor's pension, before tax (#12097).
        for row, expected in zip(rows, case["expected_survivor_pensions"]):
            assert [e.get("survivor_pension", 0.0) for e in row["people"]] == pytest.approx(expected)
    if "expected_estates" in case:
        # An estimated estate and inheritance tax at each year end (#12097).
        for row, expected in zip(rows, case["expected_estates"]):
            shown = row["estate"] and {"estate": row["estate"]["estate"], "tax": row["estate"]["tax"]}
            assert shown == (None if expected is None else pytest.approx(expected))


def test_survivor_pension_is_absent_without_a_share():
    """A scheme saved without ``survivor_pct`` pays nothing on, as before #12097."""
    scheme = {"name": "Works", "annual_income_gbp": 10000.0, "normal_retirement_age": 60}
    assert calc.survivor_pension(calc.CashflowPerson(owner="alex", forecast={}, db_pensions=(scheme,))) == 0.0
    shared = {**scheme, "survivor_pct": 50.0}
    assert calc.survivor_pension(calc.CashflowPerson(owner="alex", forecast={}, db_pensions=(shared,))) == 5000.0


def test_survivor_pension_needs_someone_left_to_receive_it():
    """With every plan ended there is no survivor, so nothing is paid on (#12097)."""
    scheme = {"name": "Works", "annual_income_gbp": 10_000.0, "normal_retirement_age": 60, "survivor_pct": 50.0}
    person = calc.CashflowPerson(owner="alex", forecast={}, db_pensions=(scheme,))
    bases = [{"person": person, "status": "ended", "pension": 0.0}]
    calc._pay_survivor_pensions(bases, 1.0)
    assert bases == [{"person": person, "status": "ended", "pension": 0.0}]
    survivor = {"person": calc.CashflowPerson(owner="beth", forecast={}), "status": "retired", "pension": 1_000.0}
    calc._pay_survivor_pensions([bases[0], survivor], 0.5)
    assert survivor["pension"] == 3_500.0
    assert survivor["survivor_pension"] == 2_500.0


def test_estate_estimate_counts_pots_from_2027_with_a_band_each():
    """Pots join the estate from April 2027; each person brings a nil-rate band (#12097)."""
    assert calc.estate_estimate(2026, 300_000.0, 400_000.0, 1)["tax"] == pytest.approx(30_000)
    after = calc.estate_estimate(2027, 300_000.0, 400_000.0, 2)
    assert after["estate"] == 700_000
    assert after["allowance"] == 650_000
    assert after["tax"] == pytest.approx(20_000)
    assert calc.estate_estimate(2030, 10_000.0, -5_000.0, 1)["savings"] == 0
    assert calc.estate_estimate(2030, 10_000.0, None, 1) is None


def test_cashflow_treats_a_missing_split_half_as_zero():
    person = calc.CashflowPerson(
        owner="alex",
        forecast={
            "dob": "1966-06-15",
            "current_age": 60.0,
            "retirement_age": 60,
            "state_pension_age": 60,
            "state_pension_annual": 12000.0,
            "projected_pot_gbp": 0.0,
            "retirement_income_breakdown": {},
            "forecast": [{"age": 60, "income": 5000, "defined_benefit_income": 5000}],
        },
    )
    rows = calc.build_cashflow([person], 0, 2026)
    # The split is present, so the missing State Pension half is zero; the legacy
    # fallback would have added the full 12,000 annual State Pension again.
    assert rows[0]["people"][0]["income"] == pytest.approx(5000)


def test_cashflow_keeps_budget_lines_in_retirement():
    person = calc.CashflowPerson(
        owner="alex",
        forecast={
            "dob": "1966-06-15",
            "current_age": 60.0,
            "retirement_age": 60,
            "projected_pot_gbp": 0.0,
            "retirement_income_breakdown": {},
            "forecast": [{"age": 60 + i, "income": 12000} for i in range(5)],
        },
    )
    items = [
        calc.ExpenseItem(label="Mortgage", amount=900, frequency="monthly", end_year=2028),
        calc.ExpenseItem(label="Groceries", amount=400, frequency="monthly"),
    ]
    rows = calc.build_cashflow([person], 24000, 2026, None, 0.0, current_items=items)

    # Already retired, so a single retirement figure would have applied; the
    # budget's own lines are what the page keeps spending instead.
    assert rows[0]["spending"] == pytest.approx((900 + 400) * 12)
    # The mortgage ends after 2028, so 2029 spends only the groceries.
    assert rows[3]["spending"] == pytest.approx(400 * 12)


def test_savings_growth_applies_above_zero_only():
    person = calc.CashflowPerson(
        owner="alex",
        forecast={
            "dob": "1966-06-15",
            "current_age": 60.0,
            "retirement_age": 60,
            "inflation_pct": 2.0,
            "projected_pot_gbp": 0.0,
            "retirement_income_breakdown": {},
            "forecast": [{"age": 60 + i, "income": 0} for i in range(3)],
        },
    )
    rows = calc.build_cashflow([person], 1000, 2026, None, 1500.0, savings_growth_pct=5)

    assert rows[0]["balance"] == pytest.approx(500 * 1.05 / 1.02)
    assert rows[2]["balance"] == pytest.approx(rows[1]["balance"] - 1000)


def _earner(**kwargs):
    return calc.CashflowPerson(
        owner="alex",
        forecast={
            "dob": "1966-06-15",
            "current_age": 60.0,
            "retirement_age": 60,
            "state_pension_age": 67,
            "projected_pot_gbp": 0.0,
            "retirement_income_breakdown": {},
            "forecast": [{"age": 60 + i, "income": 0} for i in range(20)],
        },
        **kwargs,
    )


def _first_row(*items):
    return calc.build_cashflow([_earner(other_income=items)], 20000, 2026)[0]


def test_other_income_is_taxed_by_type():
    earnings = OtherIncome(label="Job", amount=20000, type="earnings")
    rent = OtherIncome(label="Rent", amount=20000, type="taxable")
    gift = OtherIncome(label="Grant", amount=20000, type="tax_free")
    income_tax = 0.2 * (20000 - 12570)

    assert _first_row(rent)["total"] == pytest.approx(20000 - income_tax)
    assert _first_row(earnings)["total"] == pytest.approx(20000 - income_tax - 0.08 * (20000 - 12570))
    assert _first_row(gift)["total"] == pytest.approx(20000)


def test_other_income_counts_only_between_its_years():
    item = OtherIncome(label="Job", amount=1000, type="tax_free", start_year=2027, end_year=2028)
    rows = calc.build_cashflow([_earner(other_income=(item,))], 20000, 2026)

    assert [row.get("other_income", 0) for row in rows[:4]] == [0, 1000, 1000, 0]


def test_contributions_from_earnings_start_at_retirement_and_stop_at_75():
    item = OtherIncome(label="Job", amount=10000, type="earnings", contribution_annual=12000)
    rows = calc.build_cashflow([_earner(other_income=(item,))], 0, 2026)

    # Limited to what was earned.
    assert rows[0]["pot_contributions"] == pytest.approx(10000)
    assert "pot_contributions" not in rows[15]  # age 75
    working = calc.CashflowPerson(
        owner="alex", forecast={**_earner().forecast, "retirement_age": 65}, other_income=(item,)
    )
    assert "pot_contributions" not in calc.build_cashflow([working], 0, 2026)[0]


def test_money_purchase_allowance_applies_in_the_year_of_the_first_taxable_withdrawal():
    item = OtherIncome(label="Job", amount=20000, type="earnings", contribution_annual=15000)
    person = _earner(other_income=(item,))
    person.forecast["projected_pot_gbp"] = 100000

    assert calc.build_cashflow([person], 40000, 2026)[0]["pot_contributions"] == pytest.approx(10000)
    # With nothing to draw for, the full annual allowance still applies.
    assert calc.build_cashflow([person], 0, 2026)[0]["pot_contributions"] == pytest.approx(15000)


@pytest.mark.parametrize("kind", ["taxable", "tax_free"])
def test_only_earnings_can_pay_into_a_pension(kind):
    with pytest.raises(ValueError, match="only come from earnings"):
        OtherIncome(label="Rent", amount=1, type=kind, contribution_annual=1)


def test_other_income_round_trips_through_saved_settings():
    saved = {"other_income": [{"label": "Rent", "amount": 5000.0, "type": "taxable", "end_year": 2035}]}

    assert _settings(saved).to_dict() == saved
