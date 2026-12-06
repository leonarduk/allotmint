"""One inflation basis for every pension forecast figure (#11816)."""

import datetime as dt

import pytest

from backend.common.pension import forecast_pension, price_basis
from backend.retirement.readiness import project_real_pot

TODAY = dt.date(2026, 1, 1)
BASE = dict(dob="1986-01-01", retirement_age=60, death_age=90, today=TODAY)


def test_contributions_keep_their_value_in_todays_money():
    # Growth equal to inflation leaves no real return, so each contribution is
    # worth exactly what was paid in today's money: 20 years of 12,000.
    res = forecast_pension(
        **BASE, contribution_annual=12000.0, investment_growth_pct=2.0, inflation_pct=2.0, initial_pot=0.0
    )
    assert res["projected_pot_gbp"] == pytest.approx(12000.0 * 20)
    assert res["projected_pot_nominal_gbp"] > res["projected_pot_gbp"]


def test_pot_path_is_in_the_same_basis_as_the_projected_pot():
    res = forecast_pension(
        **BASE, contribution_annual=12000.0, investment_growth_pct=2.0, inflation_pct=2.0, initial_pot=0.0
    )
    years = [entry["pot_gbp"] for entry in res["pot_path"]]
    assert years == sorted(years)
    assert years[-1] == pytest.approx(res["projected_pot_gbp"])


def test_zero_inflation_is_nominal_and_flat():
    res = forecast_pension(**BASE, contribution_annual=12000.0, investment_growth_pct=0.0, initial_pot=1000.0)
    assert res["projected_pot_gbp"] == pytest.approx(1000.0 + 12000.0 * 20)
    assert res["projected_pot_gbp"] == res["projected_pot_nominal_gbp"]
    assert res["price_basis"] == "nominal"


def test_price_basis_names_the_basis():
    assert price_basis(0.0) == "nominal"
    assert price_basis(2.0) == "today"
    assert forecast_pension(**BASE, inflation_pct=2.0)["price_basis"] == "today"
    assert forecast_pension(**{**BASE, "death_age": 30})["price_basis"] == "nominal"


def test_readiness_start_pot_is_the_forecasts_todays_money_pot():
    inputs = dict(
        retirement_age=60,
        death_age=90,
        contribution_annual=12000.0,
        investment_growth_pct=5.0,
        pot_gbp=100000.0,
        state_pension_age=68,
        assumed_inflation_pct=2.5,
    )
    projection = project_real_pot(inputs, "1986-01-01", TODAY)
    forecast = forecast_pension(
        dob="1986-01-01",
        retirement_age=60,
        death_age=90,
        contribution_annual=12000.0,
        investment_growth_pct=5.0,
        initial_pot=100000.0,
        today=TODAY,
        inflation_pct=2.5,
    )
    assert projection["start_pot_real_gbp"] == pytest.approx(forecast["projected_pot_gbp"], abs=0.01)
    assert projection["projected_pot_nominal_gbp"] == pytest.approx(forecast["projected_pot_nominal_gbp"], abs=0.01)


def test_pot_path_ends_on_the_projected_pot_with_real_growth():
    res = forecast_pension(
        **BASE, contribution_annual=12000.0, investment_growth_pct=5.0, inflation_pct=2.5, initial_pot=50000.0
    )
    assert res["pot_path"][-1]["pot_gbp"] == pytest.approx(res["projected_pot_gbp"], rel=0.05)
    assert res["pot_path"][-1]["pot_gbp"] <= res["projected_pot_gbp"]
