import datetime as dt

import pytest

from backend.common.pension import (
    DEFAULT_ANNUITY_MULTIPLE,
    _age_from_dob,
    dc_pension_pot_accounts,
    dc_pension_pot_gbp,
    estimate_db_pension_value,
    forecast_pension,
    pension_access_age,
    pension_access_date,
    pension_shortfall_vs_target,
    pension_ytd_return,
    state_pension_age,
    state_pension_age_uk,
    state_pension_date,
    unread_pension_records,
)


@pytest.mark.parametrize(
    "dob, expected",
    [
        ("1954-10-05", 65),  # last day before the 66 threshold
        ("1954-10-06", 66),
        ("1960-04-05", 66),
        ("1960-04-06", 66),  # transitional band: 66 years 1 month
        ("1961-03-05", 66),  # last of that band: 66 years 11 months
        ("1961-03-06", 67),
        ("1977-04-05", 67),
        ("1977-04-06", 67),  # transitional band: 67 years 1 month
        ("1978-04-05", 67),  # last of that band: 67 years 11 months
        ("1978-04-06", 68),
        ("2050-01-01", 68),  # far future still uses final band
    ],
)
def test_state_pension_age_uk_boundaries(dob: str, expected: int) -> None:
    assert state_pension_age_uk(dob) == expected


def test_state_pension_age_uk_invalid_string() -> None:
    with pytest.raises(ValueError):
        state_pension_age_uk("not-a-date")


@pytest.mark.parametrize(
    "dob, expected",
    [
        ("1959-12-31", 66),
        ("1960-04-05", 66),
        ("1960-04-06", 66),  # follows the transitional bands, like state_pension_age_uk
        ("1977-04-05", 67),
        ("1977-04-06", 67),
        ("2050-01-01", 68),
    ],
)
def test_state_pension_age_valid_inputs(dob: str, expected: int) -> None:
    assert state_pension_age(dob) == expected


def test_state_pension_age_invalid_inputs() -> None:
    assert state_pension_age("invalid") is None
    assert state_pension_age(None) is None


@pytest.mark.parametrize(
    "dob, today, expected",
    [
        ("2000-01-01", dt.date(2024, 1, 1), 24.0),
        ("1980-06-15", dt.date(2020, 6, 15), 40.0),
        # 182 of the 365 days from 2026-03-11 to 2027-03-11 have elapsed.
        ("2013-03-11", dt.date(2026, 9, 9), 13 + 182 / 365),
    ],
)
def test_age_from_dob_fractional_years(dob: str, today: dt.date, expected: float) -> None:
    assert _age_from_dob(dob, today) == pytest.approx(expected)


@pytest.mark.parametrize(
    "dob, today, expected_whole_years",
    [
        # days / 365.25 gave 12.9993 here, so int() was a day late (#9546).
        ("2013-03-11", dt.date(2026, 3, 11), 13),
        ("2013-03-11", dt.date(2026, 3, 10), 12),
        ("2013-03-11", dt.date(2026, 10, 6), 13),
        # 29 Feb birthdays fall on 1 Mar in non-leap years.
        ("2004-02-29", dt.date(2025, 2, 28), 20),
        ("2004-02-29", dt.date(2025, 3, 1), 21),
        ("2004-02-29", dt.date(2028, 2, 29), 24),
    ],
)
def test_age_from_dob_whole_years_match_calendar_age(dob: str, today: dt.date, expected_whole_years: int) -> None:
    age = _age_from_dob(dob, today)
    assert age is not None
    assert int(age) == expected_whole_years


def test_forecast_pension_starts_at_calendar_age_on_birthday() -> None:
    result = forecast_pension(
        dob="2013-03-11",
        retirement_age=68,
        death_age=70,
        today=dt.date(2026, 3, 11),
    )
    assert result["forecast"][0]["age"] == 13


def test_age_from_dob_invalid_and_future_dates() -> None:
    future_today = dt.date(2020, 1, 1)
    assert _age_from_dob("", future_today) is None
    assert _age_from_dob("not-a-date", future_today) is None
    # future birthdays return negative ages instead of failing
    negative_age = _age_from_dob("2050-01-01", future_today)
    assert negative_age is not None and negative_age < 0


def test_estimate_db_pension_value_with_growth_and_custom_multiple() -> None:
    result = estimate_db_pension_value(
        annual_income_gbp=5000,
        normal_retirement_age=65,
        current_age=45,
        assumed_cpi_pct=3.0,
        annuity_multiple=25,
        today=dt.date(2024, 1, 1),
    )

    expected_years = 20.0
    expected_growth = (1 + 0.03) ** expected_years
    expected_income = 5000 * expected_growth
    assert result["years_to_start"] == pytest.approx(expected_years)
    assert result["income_at_start_gbp"] == pytest.approx(expected_income)
    assert result["annuity_multiple_used"] == 25
    assert result["est_capital_value_gbp"] == pytest.approx(expected_income * 25)
    assert result["annual_income_now_gbp"] == pytest.approx(5000)


def test_estimate_db_pension_value_immediate_start() -> None:
    result = estimate_db_pension_value(
        annual_income_gbp=4000,
        normal_retirement_age=60,
        current_age=65,
        today=dt.date(2024, 1, 1),
    )

    assert result["years_to_start"] == pytest.approx(0.0)
    assert result["income_at_start_gbp"] == pytest.approx(4000)
    assert result["annuity_multiple_used"] == DEFAULT_ANNUITY_MULTIPLE
    assert result["est_capital_value_gbp"] == pytest.approx(4000 * DEFAULT_ANNUITY_MULTIPLE)


def test_forecast_pension_scenario() -> None:
    today = dt.date(2020, 1, 2)
    result = forecast_pension(
        dob="1990-01-01",
        retirement_age=32,
        death_age=35,
        db_pensions=[
            {"annual_income_gbp": 5000, "normal_retirement_age": 31},
            {"annual_income_gbp": 2000, "normal_retirement_age": 33},
        ],
        state_pension_annual=9000,
        contribution_annual=2000,
        investment_growth_pct=4.0,
        desired_income_annual=800,
        annuity_multiple=20,
        initial_pot=10000,
        today=today,
    )

    ages = [entry["age"] for entry in result["forecast"]]
    incomes = [entry["income"] for entry in result["forecast"]]
    assert ages == [30, 31, 32, 33, 34]
    assert incomes == [0.0, 5000.0, 14000.0, 16000.0, 16000.0]
    # Monthly growth over the months from 2 January 2020 to the retirement
    # date, not two whole years of growth and contributions (#11568).
    assert result["projected_pot_gbp"] == pytest.approx(14815.096, rel=1e-6)
    # The pot cannot be drawn before the minimum pension age, and this plan ends
    # at 35, so no affordable retirement age is offered (#11570).
    assert result["earliest_retirement_age"] is None
    assert result["pension_access_age"] == 57
    assert result["retirement_income_breakdown"]["state_pension_annual"] == pytest.approx(9000)
    assert result["retirement_income_breakdown"]["defined_benefit_annual"] == pytest.approx(5000)
    # The defined benefit income already covers the £800 spending target, so
    # the pot is not drawn (#11590).
    assert result["retirement_income_breakdown"]["defined_contribution_annual"] == pytest.approx(0)
    assert result["retirement_income_total_annual"] == pytest.approx(14000)
    assert result["state_pension_annual"] == pytest.approx(9000)
    assert result["contribution_annual"] == pytest.approx(2000)
    assert result["desired_income_annual"] == pytest.approx(800)
    assert result["annuity_multiple_used"] == pytest.approx(20)


def test_forecast_pension_none_state_pension_matches_explicit_zero() -> None:
    """`state_pension_annual=None` and `=0` must produce byte-identical output.

    The frontend Pension Forecast page (#7211 follow-up review) now defaults
    its "State pension" field to an explicit "0" instead of leaving it
    blank/undefined, on the assumption that the backend already treats an
    omitted value as £0 income -- see `state_income = float(state_pension_annual
    or 0.0)` below. That assumption was previously untested on this side of
    the stack (existing tests only ever pass 9000 or None, never compared).
    This pins the equivalence so a future refactor that tightens the
    `or 0.0` into a `None`-rejecting check can't silently change what a
    real user's forecast returns.
    """
    today = dt.date(2020, 1, 2)
    kwargs = dict(
        dob="1990-01-01",
        retirement_age=32,
        death_age=35,
        db_pensions=[{"annual_income_gbp": 5000, "normal_retirement_age": 31}],
        contribution_annual=2000,
        investment_growth_pct=4.0,
        desired_income_annual=800,
        annuity_multiple=20,
        initial_pot=10000,
        today=today,
    )

    result_none = forecast_pension(state_pension_annual=None, **kwargs)
    result_zero = forecast_pension(state_pension_annual=0, **kwargs)

    assert result_none == result_zero


def test_forecast_pension_early_retirement_defers_state_pension() -> None:
    """Retiring before state pension age must not bring the state pension forward."""
    result = forecast_pension(
        dob="1990-01-01",
        retirement_age=32,
        death_age=36,
        state_pension_annual=9000,
        state_pension_age=34,
        today=dt.date(2020, 1, 2),
    )

    incomes = {entry["age"]: entry["income"] for entry in result["forecast"]}
    assert incomes == {30: 0.0, 31: 0.0, 32: 0.0, 33: 0.0, 34: 9000.0, 35: 9000.0}
    # Not yet in payment at the chosen retirement age, so not in the breakdown...
    assert result["retirement_income_breakdown"]["state_pension_annual"] == 0.0
    # ...but the caller's figure and its start age are still reported.
    assert result["state_pension_annual"] == pytest.approx(9000)
    assert result["state_pension_age"] == 34


def test_forecast_pension_state_pension_age_defaults_to_retirement_age() -> None:
    kwargs = dict(
        dob="1990-01-01",
        retirement_age=32,
        death_age=35,
        state_pension_annual=9000,
        today=dt.date(2020, 1, 2),
    )
    assert forecast_pension(**kwargs) == forecast_pension(state_pension_age=32, **kwargs)


def test_dc_pension_pot_gbp_sums_sipp_accounts_only() -> None:
    accounts = [
        {"account_type": "isa", "value_estimate_gbp": 1000},
        {"account_type": "sipp", "value_estimate_gbp": 5000},
        {"account_type": "kz:sipp", "value_estimate_gbp": 2500},
        {"account_type": "gia", "value_estimate_gbp": 750},
    ]
    assert dc_pension_pot_gbp(accounts) == pytest.approx(7500)


def test_dc_pension_pot_gbp_handles_missing_and_none_values() -> None:
    accounts = [
        {"account_type": "sipp"},
        {"account_type": "sipp", "value_estimate_gbp": None},
        {"account_type": "sipp", "value_estimate_gbp": 100},
    ]
    assert dc_pension_pot_gbp(accounts) == pytest.approx(100)


def test_pension_ytd_return_positive_growth() -> None:
    result = pension_ytd_return(
        current_pot_gbp=11000,
        pot_start_of_year_gbp=10000,
        contributions_ytd_gbp=500,
    )
    assert result["ytd_gain_gbp"] == pytest.approx(500)
    assert result["ytd_return_pct"] == pytest.approx(5.0)


def test_pension_ytd_return_zero_baseline_returns_none_pct() -> None:
    result = pension_ytd_return(current_pot_gbp=1000, pot_start_of_year_gbp=0)
    assert result["ytd_return_pct"] is None
    assert result["ytd_gain_gbp"] == pytest.approx(1000)


def test_pension_shortfall_vs_target_on_track() -> None:
    result = pension_shortfall_vs_target(
        projected_pot_gbp=200000,
        desired_income_annual=8000,
        annuity_multiple=20,
    )
    assert result["target_pot_gbp"] == pytest.approx(160000)
    assert result["shortfall_gbp"] == pytest.approx(-40000)
    assert result["on_track"] is True


def test_pension_shortfall_vs_target_short_of_goal() -> None:
    result = pension_shortfall_vs_target(
        projected_pot_gbp=100000,
        desired_income_annual=8000,
        annuity_multiple=20,
    )
    assert result["target_pot_gbp"] == pytest.approx(160000)
    assert result["shortfall_gbp"] == pytest.approx(60000)
    assert result["shortfall_pct"] == pytest.approx(37.5)
    assert result["on_track"] is False


@pytest.mark.parametrize(
    "dob, expected",
    [
        ("1972-06-01", 55),  # turns 55 in 2027, before the rise
        ("1973-04-05", 55),  # turns 55 on 5 April 2028, the day before the rise
        ("1973-04-06", 57),  # turns 55 on the day the minimum becomes 57
        ("1975-06-01", 57),  # the issue's example: not 53, not 55 (#11570)
        ("1990-01-01", 57),
        ("2000-02-29", 57),
    ],
)
def test_pension_access_age_follows_the_2028_rise(dob: str, expected: int) -> None:
    assert pension_access_age(dob) == expected


def test_pension_access_date_is_the_birthday_at_that_age() -> None:
    assert pension_access_date("1972-06-01") == dt.date(2027, 6, 1)
    assert pension_access_date("1975-06-01") == dt.date(2032, 6, 1)
    # 29 February falls on 1 March in other years, as every other birthday does.
    assert pension_access_date("2000-02-29") == dt.date(2057, 3, 1)


def test_forecast_earliest_age_never_precedes_the_minimum_pension_age() -> None:
    # The issue's invented example: born 1 June 1975, a pot that could pay the
    # target well before the minimum. It used to answer 53 (#11570).
    result = forecast_pension(
        dob="1975-06-01",
        retirement_age=57,
        death_age=90,
        initial_pot=500000.0,
        contribution_annual=24000.0,
        investment_growth_pct=5.0,
        desired_income_annual=30000.0,
        today=dt.date(2026, 12, 4),
    )

    assert result["pension_access_age"] == 57
    assert result["pension_access_date"] == "2032-06-01"
    assert result["earliest_retirement_age"] == 57


def test_forecast_retiring_before_the_pension_access_age_pays_no_pot_income() -> None:
    # Retiring at 53 is a savings-funded gap, not an error: the pot cannot be
    # drawn until 57, so the earlier rows carry no pot income and the pot keeps
    # growing (uncontributed) until drawdown starts (#11608).
    result = forecast_pension(
        dob="1975-06-01",
        retirement_age=53,
        death_age=90,
        initial_pot=200000.0,
        contribution_annual=6000.0,
        investment_growth_pct=5.0,
        today=dt.date(2026, 12, 4),
    )

    rows = {row["age"]: row for row in result["forecast"]}
    assert result["pension_access_age"] == 57
    assert all(rows[age]["pot_income"] == 0.0 for age in range(53, 57))
    assert rows[57]["pot_income"] > 0
    # Drawdown starts from a pot grown past the retirement date, so it is worth
    # more at 57 than the pot reported at retirement.
    assert rows[57]["pot_income"] * result["annuity_multiple_used"] > result["projected_pot_gbp"]
    # No pot income is shown at retirement either, because none can be paid.
    assert result["retirement_income_breakdown"]["defined_contribution_annual"] == 0.0


def test_forecast_draws_no_pot_while_defined_benefit_covers_spending() -> None:
    result = forecast_pension(
        dob="1972-03-15",
        retirement_age=60,
        death_age=70,
        db_pensions=[{"annual_income_gbp": 30000, "normal_retirement_age": 60}],
        desired_income_annual=25000,
        initial_pot=500000.0,
        investment_growth_pct=0.0,
        today=dt.date(2027, 3, 16),
    )
    rows = {row["age"]: row for row in result["forecast"]}

    assert rows[60]["income"] == pytest.approx(30000)
    assert rows[60]["pot_income"] == 0
    assert rows[60]["total_income"] == pytest.approx(30000)
    assert result["retirement_income_breakdown"]["defined_contribution_annual"] == 0
    assert result["retirement_income_total_annual"] == pytest.approx(30000)


def test_forecast_draws_only_the_spending_shortfall() -> None:
    result = forecast_pension(
        dob="1972-03-15",
        retirement_age=60,
        death_age=70,
        db_pensions=[{"annual_income_gbp": 20000, "normal_retirement_age": 60}],
        desired_income_annual=26000,
        initial_pot=500000.0,
        investment_growth_pct=0.0,
        today=dt.date(2027, 3, 16),
    )
    rows = {row["age"]: row for row in result["forecast"]}

    assert rows[60]["income"] == pytest.approx(20000)
    assert rows[60]["pot_income"] == pytest.approx(6000)
    assert rows[60]["total_income"] == pytest.approx(26000)
    assert result["retirement_income_breakdown"]["defined_contribution_annual"] == pytest.approx(6000)
    assert result["retirement_income_total_annual"] == pytest.approx(26000)


def test_forecast_caps_the_shortfall_at_the_pot_balance() -> None:
    result = forecast_pension(
        dob="1972-03-15",
        retirement_age=60,
        death_age=70,
        desired_income_annual=26000,
        initial_pot=10000.0,
        investment_growth_pct=0.0,
        today=dt.date(2027, 3, 16),
    )
    rows = {row["age"]: row for row in result["forecast"]}

    assert rows[60]["pot_income"] == pytest.approx(10000)
    assert rows[60]["total_income"] == pytest.approx(10000)
    assert rows[61]["pot_income"] == 0


#: Defined benefit from 60 and a State Pension from 67 cover most of a £30,000
#: target; with no growth or inflation the affordable age can be worked by hand.
SHORTFALL_PLAN = dict(
    dob="1972-03-15",
    death_age=90,
    db_pensions=[{"annual_income_gbp": 20000, "normal_retirement_age": 60}],
    state_pension_annual=11000.0,
    state_pension_age=67,
    initial_pot=150000.0,
    investment_growth_pct=0.0,
    desired_income_annual=30000.0,
    today=dt.date(2027, 3, 16),
)


def test_earliest_age_only_needs_the_pot_to_cover_the_shortfall() -> None:
    # Retiring at 58 needs £30,000 for 58-59, £10,000 for 60-66 and nothing
    # from 67: £130,000 from a £150,000 pot. Retiring at 57 needs £160,000.
    # The annuity basis (pot / 20 >= £30,000) needed a £600,000 pot, so it
    # offered no age at all (#11594).
    result = forecast_pension(retirement_age=60, **SHORTFALL_PLAN)

    assert result["pension_access_age"] == 55
    assert result["earliest_retirement_age"] == 58


def test_earliest_age_agrees_with_the_drawdown_rows() -> None:
    # The headline is the first retirement age whose rows meet the target in
    # every year to death_age, so the two models cannot disagree (#11594).
    earliest = forecast_pension(retirement_age=60, **SHORTFALL_PLAN)["earliest_retirement_age"]
    desired = SHORTFALL_PLAN["desired_income_annual"]

    def rows_meet_target(retirement_age: int) -> bool:
        rows = forecast_pension(retirement_age=retirement_age, **SHORTFALL_PLAN)["forecast"]
        return all(row["total_income"] >= desired for row in rows if row["age"] >= retirement_age)

    assert rows_meet_target(earliest)
    assert not rows_meet_target(earliest - 1)


def test_earliest_age_without_guaranteed_income_funds_the_whole_target_to_death_age() -> None:
    # With no State or defined benefit income the pot pays the full target
    # each year. A £600,000 pot at zero real growth lasts 20 years of £30,000,
    # so the earliest age is 70. The old 20x annuity multiple said the same pot
    # could pay £30,000 from the access age; that is the intended difference.
    result = forecast_pension(
        dob="1972-03-15",
        retirement_age=60,
        death_age=90,
        initial_pot=600000.0,
        investment_growth_pct=0.0,
        desired_income_annual=30000.0,
        today=dt.date(2027, 3, 16),
    )

    assert result["earliest_retirement_age"] == 70


def test_earliest_retirement_age_when_birthday_and_retirement_date_differ_in_month() -> None:
    """Pin the headline for a forecast run in a different month from the birthday.

    The retirement date is always a birthday (15 March here) and the forecast is
    run on 10 September, so every horizon is a fractional number of months.
    The planned retirement is at 57 but the target is first affordable at 63,
    so each candidate birthday after 57 uses the pot with contributions stopped
    at the planned retirement date (#11580), and the pot then only has to cover
    the gap above the State Pension to death_age (#11594) (#11581).
    """
    plan = dict(
        dob="1972-03-15",
        death_age=90,
        initial_pot=300000.0,
        contribution_annual=12000.0,
        investment_growth_pct=5.0,
        inflation_pct=2.0,
        desired_income_annual=30000.0,
        state_pension_annual=11000.0,
        state_pension_age=67,
    )
    september = forecast_pension(retirement_age=57, today=dt.date(2026, 9, 10), **plan)
    march = forecast_pension(retirement_age=57, today=dt.date(2026, 3, 16), **plan)
    # Contributions that carry on to 60 make the target affordable a year sooner,
    # which shows contributions stop at the planned retirement date.
    later_retirement = forecast_pension(retirement_age=60, today=dt.date(2026, 9, 10), **plan)

    assert september["earliest_retirement_age"] == 63
    # Run in the birthday month, the answer is the same.
    assert march["earliest_retirement_age"] == 63
    assert later_retirement["earliest_retirement_age"] == 62


@pytest.mark.parametrize(
    "dob, expected_age, expected_date",
    [
        # Steve in the local household data.
        ("1975-03-31", 67, dt.date(2042, 3, 31)),
        # Lucy in the local household data.
        ("1979-02-01", 68, dt.date(2047, 2, 1)),
    ],
)
def test_state_pension_starts_at_each_owners_own_age(dob: str, expected_age: int, expected_date: dt.date) -> None:
    assert state_pension_age_uk(dob) == expected_age
    assert state_pension_date(dob) == expected_date


def test_forecast_rows_split_state_pension_from_defined_benefit() -> None:
    result = forecast_pension(
        dob="1975-03-31",
        retirement_age=60,
        death_age=95,
        state_pension_annual=12548.0,
        state_pension_age=67,
        state_pension_starts=dt.date(2042, 3, 31),
        initial_pot=0.0,
        today=dt.date(2026, 12, 4),
    )
    rows = {row["age"]: row for row in result["forecast"]}

    assert rows[66]["state_pension_income"] == 0
    assert rows[66]["defined_benefit_income"] == 0
    # The State Pension starts on his 67th birthday, so that birthday year is full.
    assert rows[67]["state_pension_income"] == pytest.approx(12548)
    assert rows[68]["state_pension_income"] == pytest.approx(12548)


def test_forecast_includes_every_defined_benefit_scheme_from_its_start_age() -> None:
    # Lucy's two NHS schemes in the demo household: 1995 from 60, 2015 from 68.
    result = forecast_pension(
        dob="1979-02-01",
        retirement_age=60,
        death_age=90,
        db_pensions=[
            {"annual_income_gbp": 7162.0, "normal_retirement_age": 60},
            {"annual_income_gbp": 4585.0, "normal_retirement_age": 68},
        ],
        initial_pot=0.0,
        today=dt.date(2026, 12, 4),
    )
    rows = {row["age"]: row for row in result["forecast"]}

    assert rows[60]["defined_benefit_income"] == pytest.approx(7162)
    assert rows[67]["defined_benefit_income"] == pytest.approx(7162)
    # Both schemes are in payment from 68, and neither is dropped.
    assert rows[68]["defined_benefit_income"] == pytest.approx(11747)
    assert rows[89]["defined_benefit_income"] == pytest.approx(11747)


def test_forecast_rows_include_the_pot_income() -> None:
    result = forecast_pension(
        dob="1972-03-15",
        retirement_age=60,
        death_age=70,
        initial_pot=500000.0,
        investment_growth_pct=5.0,
        today=dt.date(2027, 3, 16),
        inflation_pct=2.0,
    )
    rows = {row["age"]: row for row in result["forecast"]}

    # Nothing is drawn before retirement, then a twentieth of the pot a year.
    assert rows[59]["pot_income"] == 0.0
    assert rows[60]["pot_income"] == pytest.approx(result["projected_pot_gbp"] / DEFAULT_ANNUITY_MULTIPLE)
    assert rows[60]["total_income"] == pytest.approx(rows[60]["income"] + rows[60]["pot_income"])


#: A saver starting from nothing, whose pot is built entirely by contributions.
ZERO_START_PLAN = dict(
    dob="1990-01-01",
    retirement_age=60,
    death_age=90,
    initial_pot=0.0,
    contribution_annual=12000.0,
    investment_growth_pct=5.0,
    today=dt.date(2026, 1, 1),
)


def test_forecast_draws_a_pot_built_from_nothing_by_contributions() -> None:
    result = forecast_pension(desired_income_annual=20000.0, **ZERO_START_PLAN)
    rows = {row["age"]: row for row in result["forecast"]}

    assert result["projected_pot_gbp"] > 0
    assert rows[59]["pot_income"] == 0.0
    assert rows[60]["pot_income"] == pytest.approx(20000)
    assert result["retirement_income_breakdown"]["defined_contribution_annual"] == pytest.approx(20000)


def test_forecast_illustrates_a_pot_built_from_nothing() -> None:
    result = forecast_pension(**ZERO_START_PLAN)
    rows = {row["age"]: row for row in result["forecast"]}

    assert rows[60]["pot_income"] == pytest.approx(result["projected_pot_gbp"] / DEFAULT_ANNUITY_MULTIPLE)
    assert rows[60]["pot_income"] == pytest.approx(result["retirement_income_breakdown"]["defined_contribution_annual"])


def test_forecast_draws_the_shortfall_without_an_annuity_multiple() -> None:
    # The spending-shortfall rule never uses the multiple, so zero must not
    # switch the drawdown off.
    result = forecast_pension(desired_income_annual=20000.0, annuity_multiple=0, **ZERO_START_PLAN)
    rows = {row["age"]: row for row in result["forecast"]}

    assert rows[60]["pot_income"] == pytest.approx(20000)


def test_forecast_without_target_or_annuity_multiple_draws_nothing() -> None:
    result = forecast_pension(annuity_multiple=0, **ZERO_START_PLAN)

    assert all(row["pot_income"] == 0.0 for row in result["forecast"])


def test_dc_pension_pot_gbp_counts_every_defined_contribution_pension() -> None:
    accounts = [
        {"account_type": "sipp", "value_estimate_gbp": 5000},
        {"account_type": "workplace-sipp", "value_estimate_gbp": 1000},
        # A workplace or personal pension is a pot too, whatever its slug (#11572).
        {"account_type": "pension", "value_estimate_gbp": 2000},
        {"account_type": "personal-pension", "value_estimate_gbp": 300},
        {"account_type": "isa", "value_estimate_gbp": 9000},
    ]
    assert dc_pension_pot_gbp(accounts) == pytest.approx(8300)


def test_dc_pension_pot_gbp_never_counts_a_defined_benefit_scheme() -> None:
    accounts = [
        {"account_type": "db-pension", "value_estimate_gbp": 4000},
        {"account_type": "final-salary-pension", "value_estimate_gbp": 5000},
        {"account_type": "sipp", "value_estimate_gbp": 100},
    ]
    assert dc_pension_pot_gbp(accounts) == pytest.approx(100)


def test_unread_pension_records_names_the_metadata_files(tmp_path) -> None:
    (tmp_path / "pension-forecast.json").write_text("{}")

    assert unread_pension_records(tmp_path) == ["pension-forecast.json"]
    assert unread_pension_records(None) == []


def test_dc_pension_pot_accounts_are_the_ones_summed_into_the_pot() -> None:
    accounts = [
        {
            "account_type": "sipp",
            "value_estimate_gbp": 5000.0,
            "last_updated": "2026-03-01",
            "holdings": [
                {"units": 10, "market_value_gbp": 3000.0, "last_price_date": "2026-03-02"},
                {"units": 5, "market_value_gbp": 2000.0, "last_price_date": "2026-02-27"},
                {"units": 1, "market_value_gbp": None},
                {"units": 0, "market_value_gbp": None},
            ],
        },
        {"account_type": "isa", "value_estimate_gbp": 999.0},
        {"account_type": "workplace_pension", "value_estimate_gbp": 2500.0, "holdings": []},
    ]

    entries = dc_pension_pot_accounts(accounts)

    assert sum(entry["value_gbp"] for entry in entries) == pytest.approx(dc_pension_pot_gbp(accounts))
    assert [entry["account_type"] for entry in entries] == ["sipp", "workplace_pension"]
    assert entries[0] == {
        "account_type": "sipp",
        "display_name": None,
        "value_gbp": 5000.0,
        "last_updated": "2026-03-01",
        "price_date": "2026-02-27",
        "unpriced_count": 1,
    }
    assert entries[1]["price_date"] is None
