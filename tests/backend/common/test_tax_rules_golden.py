"""The rules table and the calculations against official figures (#12099).

``frontend/tests/unit/utils/taxRulesGolden.test.ts`` asserts the same file for
the calculations the page also makes.
"""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import pytest

from backend.common.pension import pension_access_age, state_pension_date
from backend.pension_page import calculations as calc

GOLDEN = json.loads((Path(__file__).resolve().parents[2] / "data" / "tax_rules_golden.json").read_text("utf-8"))


@pytest.mark.parametrize("case", GOLDEN["take_home"], ids=lambda case: f"{case['gross']}-{case['contribution']}")
def test_income_tax_and_national_insurance(case: dict) -> None:
    result = calc.take_home_pay(
        gross=case["gross"],
        contribution=case["contribution"],
        method=case["method"],
        pays_national_insurance=True,
        year=2026,
    )
    assert result["income_tax"] == pytest.approx(case["income_tax"], abs=0.005), case["basis"]
    assert result["national_insurance"] == pytest.approx(case["national_insurance"], abs=0.005), case["basis"]


def test_weekly_national_insurance_example() -> None:
    case = GOLDEN["weekly_national_insurance"]
    result = calc.take_home_pay(
        gross=case["weekly_pay"] * 52,
        contribution=0,
        method="net_pay",
        pays_national_insurance=True,
        year=2026,
    )
    assert result["national_insurance"] / 52 == pytest.approx(case["weekly_national_insurance"], abs=0.01)


@pytest.mark.parametrize(
    "case", GOLDEN["lump_sum_allowance"], ids=lambda case: f"{case['already_used']}-{case['paid']}"
)
def test_lump_sum_allowance(case: dict) -> None:
    used = case["already_used"]
    unlimited = 10_000_000
    assert calc.tax_free_part(unlimited, used) == case["available"], case["basis"]
    tax_free = calc.tax_free_part(case["paid"], used)
    assert tax_free == case["tax_free"], case["basis"]
    assert calc.tax_free_part(unlimited, used + tax_free) == case["left_after"], case["basis"]


@pytest.mark.parametrize("case", GOLDEN["state_pension"]["cases"], ids=lambda case: case["dob"])
def test_state_pension_date_around_each_rule_change(case: dict) -> None:
    assert state_pension_date(case["dob"]) == dt.date.fromisoformat(case["date"])


@pytest.mark.parametrize("case", GOLDEN["minimum_pension_age"]["cases"], ids=lambda case: case["dob"])
def test_minimum_pension_age_rise(case: dict) -> None:
    assert pension_access_age(case["dob"]) == case["age"]
