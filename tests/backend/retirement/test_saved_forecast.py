"""Readiness runs default from the owner's saved Pension Forecast inputs (#11566). Every figure is made up."""

from __future__ import annotations

import datetime as dt
import json

import pytest

from backend.allowance_guardian.schedule import ContributionSchedule, ScheduledContribution, save_schedule
from backend.common.pension_settings import PensionForecastSettings
from backend.retirement import history, readiness, saved_forecast
from tests.backend.retirement.test_readiness import env  # noqa: F401 - the end-to-end run fixture

SAVED = {
    "retirement_age": 62,
    "death_age": 85,
    "state_pension_annual": 7000,
    "career_path": "accelerated",
    "monthly_savings": 300,
    "employer_contribution_monthly": 200,
    "db_pensions": [{"name": "Example scheme", "annual_income_gbp": 2500, "normal_retirement_age": 65}],
}
FIRST_DAY = dt.date(2030, 1, 15)
SECOND_DAY = dt.date(2030, 4, 15)


def _save(env, section) -> str:  # noqa: F811
    text = json.dumps({"hold_days_min": 7, "pension_forecast": section})
    (env.data_root / "accounts" / "alex" / "settings.json").write_text(text)
    return text


def _run_saved(env, day=FIRST_DAY, **overrides):  # noqa: F811
    """A run passing only ``overrides``: ``env.run``'s standing settings are cleared."""
    unset = {"death_age": None, "retirement_age": None, "state_pension_annual": None, "survival_levels": [95.0, 100.0]}
    return env.run(day, **{**unset, **overrides})


def test_saved_forecast_settings_reach_the_run_inputs(env):  # noqa: F811
    before = _save(env, SAVED)
    report = _run_saved(env)
    inputs = report["inputs"]
    assert (inputs["retirement_age"], inputs["death_age"], inputs["state_pension_annual"]) == (62, 85, 7000.0)
    assert inputs["investment_growth_pct"] == 7.0
    assert (inputs["contribution_annual"], inputs["contribution_source"]) == (6000.0, "saved_forecast")
    assert inputs["db_pensions"] == [{"name": "Example scheme", "annual_income_gbp": 2500.0, "from_age": 65}]
    assert inputs["sources"] == {
        "retirement_age": "saved",
        "death_age": "saved",
        "state_pension_annual": "saved",
        "investment_growth_pct": "saved",
        "contribution_annual": "saved",
        "fee_pct": "default",
        "db_pensions": "saved",
    }
    simulation = report["results"]["simulation"]
    assert simulation["horizon_years"] == 23
    assert simulation["defined_benefits"] == [{"annual_income_gbp": 2500.0, "from_year": 3}]
    assert readiness.DB_PENSION_CAVEAT in report["caveats"]
    # Saved page values are re-read each run, never stored as the run's own settings, and never rewritten.
    assert report["settings"]["retirement_age"] is None and report["settings"]["contribution_annual"] is None
    assert (env.data_root / "accounts" / "alex" / "settings.json").read_text() == before


def test_defined_benefit_pension_raises_the_sustainable_income(env):  # noqa: F811
    _save(env, {k: v for k, v in SAVED.items() if k != "db_pensions"})
    without = _run_saved(env)
    _save(env, SAVED)
    with_db = _run_saved(env)
    assert with_db["headline"]["income_gbp"] > without["headline"]["income_gbp"]
    assert readiness.DB_PENSION_CAVEAT not in without["caveats"]


def test_explicit_run_parameters_win_over_saved_settings(env):  # noqa: F811
    _save(env, SAVED)
    report = _run_saved(env, retirement_age=64, contribution_annual=0.0, state_pension_annual=0.0)
    inputs = report["inputs"]
    assert (inputs["retirement_age"], inputs["contribution_annual"], inputs["state_pension_annual"]) == (64, 0.0, 0.0)
    assert (inputs["sources"]["retirement_age"], inputs["sources"]["contribution_annual"]) == ("run", "run")
    assert inputs["death_age"] == 85


def test_saved_settings_win_over_the_previous_run_which_fills_the_gaps(env):  # noqa: F811
    env.run(FIRST_DAY, floor_gbp=40000.0)
    _save(env, {"retirement_age": 63})
    report = _run_saved(env, SECOND_DAY)
    inputs = report["inputs"]
    assert (inputs["retirement_age"], inputs["sources"]["retirement_age"]) == (63, "saved")
    assert (inputs["death_age"], inputs["sources"]["death_age"]) == (80, "previous_run")
    assert inputs["floor_gbp"] == 40000.0
    assert "retirement age" in [c["label"] for c in report["assumption_changes"]]
    # Clearing the saved value falls back to the previous run's own setting.
    _save(env, {})
    assert _run_saved(env, dt.date(2030, 7, 15))["inputs"]["retirement_age"] == 60


def test_nothing_saved_keeps_the_readiness_defaults(env):  # noqa: F811
    report = _run_saved(env)
    inputs = report["inputs"]
    assert (inputs["death_age"], inputs["state_pension_annual"], inputs["contribution_annual"]) == (95, 0.0, 0.0)
    assert inputs["db_pensions"] == []
    assert set(inputs["sources"].values()) == {"default"}
    assert readiness.NO_STATE_PENSION_NOTE in report["results"]["data_notes"]


def test_saved_contribution_wins_over_the_recorded_schedule(env):  # noqa: F811
    item = ScheduledContribution(
        account="SIPP", amount_minor=90_000, source="employer", expected_day=1, start_date="2029-01-01"
    )
    save_schedule(ContributionSchedule(owner="alex", contributions=[item]), env.data_root)
    from_schedule = _run_saved(env)["inputs"]
    assert (from_schedule["contribution_annual"], from_schedule["sources"]["contribution_annual"]) == (
        10800.0,
        "schedule",
    )
    _save(env, {"monthly_savings": 100})
    report = _run_saved(env)
    assert report["inputs"]["contribution_annual"] == 1200.0
    assert any("No employer pension contribution" in note for note in report["results"]["data_notes"])
    overridden = _run_saved(env, contribution_annual=500.0)
    assert not any("pension contribution is saved" in note for note in overridden["results"]["data_notes"])


def test_removing_a_defined_benefit_pension_is_flagged(env):  # noqa: F811
    _save(env, SAVED)
    _run_saved(env)
    _save(env, {})
    labels = [c["label"] for c in _run_saved(env, SECOND_DAY)["assumption_changes"]]
    assert "defined benefit pensions" in labels


def test_a_run_stored_before_defined_benefits_compares_as_having_none():
    previous = {"inputs": {"retirement_age": 60}}
    assert readiness.assumption_changes(previous, {"retirement_age": 60, "db_pensions": []}) == []
    pension = [{"name": "Example scheme", "annual_income_gbp": 2500.0, "from_age": 65}]
    changed = readiness.assumption_changes(previous, {"retirement_age": 60, "db_pensions": pension})
    assert [c["input"] for c in changed] == ["db_pensions"]


@pytest.mark.parametrize(
    "section, annual",
    [
        ({}, None),
        ({"monthly_savings": 0}, 0.0),
        ({"savings_basis": "percent", "savings_percent": 10, "current_salary_annual": 36000}, 3600.0),
        # A percentage with no salary, or never chosen, gives nothing to use.
        ({"savings_basis": "percent", "savings_percent": 10}, None),
        ({"savings_basis": "percent", "current_salary_annual": 36000, "monthly_savings": 100}, None),
        ({"monthly_savings": 5000, "employer_contribution_monthly": 5000}, 60000.0),
    ],
)
def test_saved_contribution(section, annual):
    assert saved_forecast.saved_contribution(PensionForecastSettings(**section))[0] == annual


def test_a_saved_partner_is_stated_as_not_included():
    found = saved_forecast.from_settings("alex", PensionForecastSettings(partner="sam"))
    assert found.settings == {} and "covers only alex's own pot" in found.notes[0]


def test_unreadable_saved_settings_stop_the_run_without_quoting_values(env, caplog):  # noqa: F811
    _save(env, {"death_age": 85, "state_pension_annual": -98765})
    with caplog.at_level("WARNING"), pytest.raises(readiness.ReadinessError) as caught:
        _run_saved(env)
    assert str(caught.value) == "saved pension forecast settings for alex cannot be read"
    assert "98765" not in caplog.text
    assert history.load_runs("alex") == []


def test_contribution_start_date_does_not_change_the_projection_inputs():
    """The date only moves planned-to-date, never what a run projects with (#12049)."""
    without = saved_forecast.from_settings("alex", PensionForecastSettings(**SAVED))
    started = PensionForecastSettings(**SAVED, contribution_start_date=dt.date(2030, 3, 1))
    assert saved_forecast.from_settings("alex", started) == without


def test_missing_account_folder_is_a_readiness_error(tmp_path):
    with pytest.raises(saved_forecast.SavedForecastError, match="no account folder"):
        saved_forecast.load_saved_forecast("nobody", tmp_path)
