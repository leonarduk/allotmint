import datetime as dt

import pytest

from backend.common.pension import DEFAULT_INFLATION_PCT, forecast_pension
from backend.retirement.readiness import project_real_pot


def test_forecast_pre_retirement_without_state():
    today = dt.date(2024, 1, 1)
    res = forecast_pension(
        dob="1984-01-01",
        retirement_age=65,
        death_age=70,
        db_pensions=[{"annual_income_gbp": 10000, "normal_retirement_age": 65}],
        today=today,
    )
    forecast = res["forecast"]
    assert forecast[0]["age"] == 40
    assert forecast[0]["income"] == 0
    assert forecast[25]["age"] == 65
    assert forecast[25]["income"] == 10000
    assert len(forecast) == 30


def test_forecast_pre_retirement_with_state():
    today = dt.date(2024, 1, 1)
    res = forecast_pension(
        dob="1984-01-01",
        retirement_age=65,
        death_age=70,
        db_pensions=[{"annual_income_gbp": 10000, "normal_retirement_age": 65}],
        state_pension_annual=9000,
        today=today,
    )
    assert res["forecast"][25]["income"] == 19000


def test_forecast_post_retirement_life_expectancy():
    today = dt.date(2024, 1, 1)
    res = forecast_pension(
        dob="1950-01-01",
        retirement_age=65,
        death_age=90,
        db_pensions=[{"annual_income_gbp": 10000, "normal_retirement_age": 65}],
        state_pension_annual=9000,
        today=today,
    )
    forecast = res["forecast"]
    # 2024-01-01 is the 74th birthday; days / 365.25 gave 73.9986, so this
    # test previously pinned the off-by-one start age (#9546).
    assert forecast[0]["age"] == 74
    assert len(forecast) == 16
    assert all(r["income"] == 19000 for r in forecast)


def test_forecast_includes_initial_pot():
    today = dt.date(2024, 1, 1)
    res = forecast_pension(
        dob="1984-01-01",
        retirement_age=65,
        death_age=66,
        contribution_annual=0.0,
        investment_growth_pct=0.0,
        initial_pot=500.0,
        today=today,
    )
    assert res["projected_pot_gbp"] == 500.0


def test_forecast_states_pot_in_todays_money():
    today = dt.date(2024, 1, 1)
    inputs = dict(
        dob="1984-01-01",
        retirement_age=60,
        death_age=90,
        investment_growth_pct=5.0,
        initial_pot=100000.0,
        desired_income_annual=7000.0,
        today=today,
    )
    nominal = forecast_pension(**inputs)
    real = forecast_pension(**inputs, inflation_pct=2.0)
    expected = 100000.0 * 1.05**20 / 1.02**20
    assert nominal["projected_pot_gbp"] == pytest.approx(100000.0 * 1.05**20)
    assert real["projected_pot_nominal_gbp"] == pytest.approx(nominal["projected_pot_gbp"])
    assert real["projected_pot_gbp"] == pytest.approx(expected)
    assert real["retirement_income_breakdown"]["defined_contribution_annual"] == pytest.approx(expected / 20)
    assert real["retirement_income_total_annual"] == pytest.approx(expected / 20)
    assert real["earliest_retirement_age"] > nominal["earliest_retirement_age"]
    assert (real["inflation_pct"], real["investment_growth_pct"]) == (2.0, 5.0)


def test_page_forecast_and_readiness_use_the_same_price_basis():
    today = dt.date(2024, 1, 1)
    page = forecast_pension(
        dob="1984-01-01",
        retirement_age=60,
        death_age=90,
        contribution_annual=3000.0,
        investment_growth_pct=5.0,
        initial_pot=100000.0,
        inflation_pct=DEFAULT_INFLATION_PCT,
        today=today,
    )
    readiness_inputs = {
        "retirement_age": 60,
        "death_age": 90,
        "contribution_annual": 3000.0,
        "investment_growth_pct": 5.0,
        "pot_gbp": 100000.0,
        "state_pension_age": 67,
        "assumed_inflation_pct": DEFAULT_INFLATION_PCT,
    }
    readiness = project_real_pot(readiness_inputs, "1984-01-01", today)
    assert page["projected_pot_gbp"] == pytest.approx(readiness["start_pot_real_gbp"], abs=0.01)
