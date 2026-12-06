import datetime as dt

import pytest

from backend.common.pension import DEFAULT_INFLATION_PCT, forecast_pension, months_between
from backend.retirement.readiness import project_real_pot

#: The issue's invented example: born 15 March 1972, retiring at 60 in March 2032.
INVENTED = dict(
    dob="1972-03-15",
    retirement_age=60,
    death_age=90,
    contribution_annual=24000.0,
    investment_growth_pct=5.0,
    initial_pot=500000.0,
)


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


def test_forecast_pays_each_db_pension_from_its_own_age():
    res = forecast_pension(
        dob="1984-01-01",
        retirement_age=60,
        death_age=70,
        db_pensions=[
            {"annual_income_gbp": 10000, "normal_retirement_age": 60},
            {"annual_income_gbp": 5000, "normal_retirement_age": 67},
        ],
        today=dt.date(2024, 1, 1),
    )
    income_by_age = {row["age"]: row["income"] for row in res["forecast"]}

    assert all(income_by_age[age] == 0 for age in range(40, 60))
    assert all(income_by_age[age] == 10000 for age in range(60, 67))
    assert all(income_by_age[age] == 15000 for age in range(67, 70))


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
        # High enough that the earliest age the pot supports is above the
        # minimum pension age in both bases, so the comparison is about money.
        desired_income_annual=20000.0,
        today=today,
    )
    nominal = forecast_pension(**inputs)
    real = forecast_pension(**inputs, inflation_pct=2.0)
    expected = 100000.0 * 1.05**20 / 1.02**20
    assert nominal["projected_pot_gbp"] == pytest.approx(100000.0 * 1.05**20)
    assert real["projected_pot_nominal_gbp"] == pytest.approx(nominal["projected_pot_gbp"])
    assert real["projected_pot_gbp"] == pytest.approx(expected)
    # With no State or defined benefit income, the pot pays the full £20,000
    # spending target in today's money rather than a twentieth of the pot
    # (#11590).
    assert real["retirement_income_breakdown"]["defined_contribution_annual"] == pytest.approx(20000)
    assert real["retirement_income_total_annual"] == pytest.approx(20000)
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


def test_pot_covers_only_the_months_left_to_the_retirement_date():
    today = dt.date(2026, 12, 3)
    pot = forecast_pension(today=today, **INVENTED)["projected_pot_nominal_gbp"]
    months = months_between(today, dt.date(2032, 3, 15))
    monthly = 1.05 ** (1 / 12)
    expected = INVENTED["initial_pot"]
    for _ in range(int(months)):
        expected = (expected + INVENTED["contribution_annual"] / 12) * monthly
    expected *= monthly ** (months - int(months))
    assert pot == pytest.approx(expected, rel=1e-9)
    # About 5.3 years of saving, not six full years (#11568).
    assert pot < 800_000


def test_pot_does_not_step_by_a_year_on_new_year_or_a_birthday():
    def pot(day: dt.date) -> float:
        return forecast_pension(today=day, **INVENTED)["projected_pot_nominal_gbp"]

    # Two days either side of 1 January and of the 55th birthday: the pot changes
    # by days of growth, not by a year's growth and contributions (#11568).
    for before, after in [
        (dt.date(2026, 12, 31), dt.date(2027, 1, 2)),
        (dt.date(2027, 3, 14), dt.date(2027, 3, 16)),
    ]:
        difference = pot(before) - pot(after)
        assert 0 < difference < 0.01 * pot(before)


def test_rows_start_at_the_age_reached_this_year():
    # Born 15 March 1972 and run on 14 March 2027: the age still to come this
    # calendar year, so the row and the retirement date agree (#11568).
    before = forecast_pension(today=dt.date(2027, 3, 14), **INVENTED)
    after = forecast_pension(today=dt.date(2027, 3, 16), **INVENTED)
    assert before["forecast"][0]["age"] == 55
    assert after["forecast"][0]["age"] == 55
    assert [row["age"] for row in before["forecast"]][:2] == [55, 56]
    # Age 60 is the 2032 row, the calendar year of the retirement date.
    retirement_row = next(row for row in before["forecast"] if row["age"] == 60)
    assert retirement_row["age"] == 60


def test_state_pension_starts_mid_year_for_a_transitional_band():
    # Born 6 April 1960: State Pension age is 66 years 1 month, so 6 May 2026.
    res = forecast_pension(
        dob="1960-04-06",
        retirement_age=66,
        death_age=70,
        state_pension_annual=12000.0,
        today=dt.date(2026, 1, 1),
    )
    assert res["state_pension_date"] == "2026-05-06"
    incomes = {row["age"]: row["income"] for row in res["forecast"]}
    # The birthday year 66 runs 6 April 2026 to 6 April 2027, and the pension
    # starts 11 months before its end, so that row pays a part year (#11571).
    assert incomes[66] == pytest.approx(12000.0 * 335 / 365)
    assert incomes[67] == pytest.approx(12000.0)
    # Retiring at 66 is a month before the State Pension date, so the headline
    # breakdown still has none of it.
    assert res["retirement_income_breakdown"]["state_pension_annual"] == 0.0


def _path(**overrides):
    args = dict(dob="1990-06-15", retirement_age=60, death_age=80, today=dt.date(2026, 3, 10))
    args.update(overrides)
    res = forecast_pension(**args)
    return res, {entry["year"]: entry["pot_gbp"] for entry in res["pot_path"]}


def test_pot_path_grows_each_working_year_to_the_projected_pot():
    res, path = _path(initial_pot=100000.0, contribution_annual=6000.0, inflation_pct=2.5)
    assert list(path) == list(range(2026, 2050))
    values = list(path.values())
    assert all(later > earlier for earlier, later in zip(values, values[1:]))
    assert values[0] < 120000.0
    assert values[-1] == pytest.approx(res["projected_pot_gbp"], abs=0.01)


def test_pot_path_is_flat_without_growth_or_contributions():
    _, path = _path(initial_pot=50000.0, investment_growth_pct=0.0, contribution_annual=0.0)
    assert set(round(value, 6) for value in path.values()) == {50000.0}


def test_pot_path_is_empty_once_retired():
    res, path = _path(dob="1960-01-01", retirement_age=60, initial_pot=1000.0)
    assert res["pot_path"] == []
    assert path == {}


def test_pot_path_in_last_year_when_retiring_next_year():
    res, path = _path(dob="1967-09-01", retirement_age=60, initial_pot=80000.0, contribution_annual=3000.0)
    assert list(path) == [2026]
    assert path[2026] == pytest.approx(res["projected_pot_gbp"], abs=0.01)
