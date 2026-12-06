import pytest

from backend.common.child_allowances import apply_child_limits, is_child


@pytest.mark.parametrize(
    "dob,expected",
    [
        ("2015-01-01", True),
        ("2008-04-06", False),  # turns 18 exactly on 6 April 2026
        ("2008-04-07", True),  # still 17 on 6 April 2026
        (None, False),
        ("", False),
        ("not-a-date", False),
    ],
)
def test_is_child_at_tax_year_start(dob, expected):
    assert is_child(dob, "2026-2027") is expected


def test_integer_tax_year_supported():
    assert is_child("2015-01-01", 2024) is True


def test_non_wrapper_entries_untouched_and_input_not_mutated():
    src = {
        "isa": {"limit": 20000.0, "used": 9500.0, "remaining": 10500.0},
        "other": {"limit": 1.0, "used": 0.0, "remaining": 1.0},
    }
    out = apply_child_limits(src, "2015-01-01", "2026-2027")
    assert out["isa"]["limit"] == 9000.0 and out["isa"]["remaining"] == 0.0
    assert out["other"] == src["other"]
    assert src["isa"]["limit"] == 20000.0


def test_unparsable_tax_year_fails_closed_to_adult():
    assert is_child("2015-01-01", "garbage") is False


def test_over_limit_remaining_clamped_to_zero():
    out = apply_child_limits(
        {"isa": {"limit": 20000.0, "used": 10000.0, "remaining": 10000.0}}, "2015-01-01", "2026-2027"
    )
    assert out["isa"]["used"] == 10000.0 and out["isa"]["remaining"] == 0.0


def test_turning_18_mid_year_keeps_junior_limit():
    assert is_child("2008-05-01", "2026-2027") is True


def test_non_mapping_entries_pass_through():
    out = apply_child_limits({"isa": 5, "note": "x"}, "2015-01-01", "2026-2027")
    assert out == {"isa": 5, "note": "x"}
