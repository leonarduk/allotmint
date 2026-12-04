import datetime as dt

import pytest

from backend.common.pension import state_pension_age, state_pension_age_months, state_pension_age_uk, state_pension_date


@pytest.mark.parametrize(
    "dob, expected",
    [
        ("1950-01-01", 66),
        ("1965-07-23", 67),
        ("1978-12-31", 68),
    ],
)
def test_state_pension_age_thresholds(dob, expected):
    assert state_pension_age(dob) == expected


@pytest.mark.parametrize("dob", [None, "", "not-a-date"])
def test_state_pension_age_invalid(dob):
    assert state_pension_age(dob) is None


@pytest.mark.parametrize(
    "dob, expected",
    [
        # The 2014 band: 66 years 1 month to 66 years 11 months.
        ("1960-04-06", dt.date(2026, 5, 6)),
        ("1960-07-31", dt.date(2026, 11, 30)),  # the timetable's own worked example
        ("1961-03-05", dt.date(2028, 2, 5)),
        # Either side of it, on the whole-year rules.
        ("1960-04-05", dt.date(2026, 4, 5)),
        ("1961-03-06", dt.date(2028, 3, 6)),
    ],
)
def test_state_pension_date_in_the_66_to_67_band(dob, expected):
    assert state_pension_date(dob) == expected


@pytest.mark.parametrize(
    "dob, expected",
    [
        # The 2007 band gives fixed dates, 6 May 2044 to 6 March 2046.
        ("1977-04-06", dt.date(2044, 5, 6)),
        ("1978-03-06", dt.date(2046, 3, 6)),
        ("1978-04-05", dt.date(2046, 3, 6)),
        # Either side of it.
        ("1977-04-05", dt.date(2044, 4, 5)),
        ("1978-04-06", dt.date(2046, 4, 6)),
    ],
)
def test_state_pension_date_in_the_67_to_68_band(dob, expected):
    assert state_pension_date(dob) == expected


@pytest.mark.parametrize(
    "dob, expected",
    [
        ("1960-04-06", 66 * 12 + 1),
        ("1961-03-05", 66 * 12 + 11),
        ("1977-04-06", 67 * 12 + 1),
        ("1978-04-05", 67 * 12 + 11),
    ],
)
def test_state_pension_age_months_in_the_transitional_bands(dob, expected):
    assert state_pension_age_months(dob) == expected


@pytest.mark.parametrize(
    "dob, expected",
    [
        ("1950-01-01", 65),
        ("1954-10-06", 66),
        ("1960-04-05", 66),
        ("1961-03-06", 67),
        ("1978-04-06", 68),
    ],
)
def test_state_pension_age_uk_keeps_the_other_cohorts(dob, expected):
    assert state_pension_age_uk(dob) == expected
