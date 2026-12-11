"""``backend.pension_page.plan``: saved page settings become the page's forecasts (#11563)."""

import json
from pathlib import Path

import pytest

from backend.common.errors import PermissionDeniedError
from backend.config import config
from backend.pension_page import plan
from backend.routes import pension

PARITY = json.loads((Path(__file__).parents[2] / "data" / "pension_page_parity.json").read_text(encoding="utf-8"))
DOBS = {"alex": "1976-06-15", "beth": "1980-01-01"}


@pytest.fixture
def accounts(tmp_path, monkeypatch):
    """Two invented owners; the portfolio is faked, person and settings files are real."""
    root = tmp_path / "accounts"
    for owner, dob in DOBS.items():
        (root / owner).mkdir(parents=True)
        (root / owner / "person.json").write_text(json.dumps({"dob": dob, "viewers": []}), encoding="utf-8")

    def portfolio(owner, accounts_root=None, **_):
        return {
            "accounts": [
                {"account_type": "sipp", "value_estimate_gbp": 100_000},
                {"account_type": "isa", "value_estimate_gbp": 20_000},
            ]
        }

    monkeypatch.setattr(pension, "build_owner_portfolio", portfolio)
    monkeypatch.setattr(plan, "build_owner_portfolio", portfolio)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "enforce_owner_access", False, raising=False)
    return root


def _save(root, owner, settings):
    (root / owner / "settings.json").write_text(json.dumps({"pension_forecast": settings}), encoding="utf-8")


@pytest.mark.parametrize("case", PARITY["page_queries"], ids=lambda case: case["name"])
def test_forecast_query_matches_page(accounts, monkeypatch, case):
    sent = []
    real = plan.forecast_for_owner

    def spy(owner, accounts_root, **kwargs):
        sent.append(kwargs)
        return real(owner, accounts_root, **kwargs)

    monkeypatch.setattr(plan, "forecast_for_owner", spy)
    monkeypatch.setattr(plan, "state_pension_age_uk", lambda dob: case["state_pension_age"])
    _save(accounts, "alex", case["settings"])

    plan.household_plan("alex", accounts, identity=None)

    expected = dict(case["query"])
    db = [f"{float(p['annual_income_gbp'])}:{p['normal_retirement_age']}" for p in expected.pop("db_pensions")]
    assert sent[0].pop("db_pension") == db
    # The page's route, not the page, states pots in today's money (#11565).
    assert sent[0].pop("inflation_pct") == pension.DEFAULT_INFLATION_PCT
    assert sent[0] == expected


def test_partner_household_view(accounts):
    _save(
        accounts,
        "alex",
        {
            "partner": "beth",
            "retirement_age": 60,
            "career_path": "steady",
            "current_salary_annual": 40_000,
            "current_expenses_monthly": 0,
            "lump_sums": [{"year": 2099, "amount": 1, "label": "far off"}],
        },
    )
    _save(accounts, "beth", {"current_expenses_monthly": 900, "career_path": "accelerated"})

    result = plan.household_plan("Alex", accounts, identity=None)

    assert result["owner"]["owner"] == "alex"
    assert result["partner"]["owner"] == "beth"
    # Growth is the selected owner's choice; only they send a desired income.
    assert result["partner"]["inputs"]["investment_growth_pct"] == 3.0
    assert result["partner"]["input_sources"]["investment_growth_pct"] == "the selected owner's saved page setting"
    assert result["partner"]["forecast"]["desired_income_annual"] is None
    view = result["household"]
    assert view["budget"] == {"current_monthly_gbp": 900.0, "expense_items": None, "from_owner": "beth"}
    assert view["isa_savings"]["total_gbp"] == 40_000
    assert view["combined_projected_pot_gbp"] == pytest.approx(
        result["owner"]["forecast"]["projected_pot_gbp"] + result["partner"]["forecast"]["projected_pot_gbp"]
    )
    assert [entry["owner"] for entry in view["cashflow"][0]["people"]] == ["alex", "beth"]
    assert result["owner"]["take_home_this_year"]["take_home"] > 0
    assert result["partner"]["take_home_this_year"] is None


def test_overrides_apply_to_owner_and_are_sourced(accounts):
    _save(accounts, "alex", {"retirement_age": 60, "monthly_savings": 500, "employer_contribution_monthly": 200})

    result = plan.household_plan(
        "alex", accounts, identity=None, overrides={"retirement_age": 63, "contribution_monthly": 1000}
    )

    owner = result["owner"]
    assert owner["forecast"]["retirement_age"] == 63
    assert owner["monthly_contributions"]["own"] == 800
    assert owner["monthly_contributions"]["employer"] == 200
    assert owner["input_sources"]["retirement_age"] == plan.FROM_ARGUMENT
    assert owner["input_sources"]["contribution_monthly"] == plan.FROM_ARGUMENT
    assert owner["input_sources"]["death_age"] == plan.FROM_DEFAULT


def test_retirement_spending_starts_from_the_saved_budget(accounts):
    _save(accounts, "alex", {"retirement_age": 60, "current_expenses_monthly": 1850.4})

    result = plan.household_plan("alex", accounts, identity=None)

    owner = result["owner"]
    assert owner["inputs"]["desired_income_annual"] == 22200
    assert owner["input_sources"]["desired_income_annual"] == "the household budget"
    assert result["household"]["retirement_spending_annual_gbp"] == 22200


def test_saved_retirement_spending_wins_over_the_budget(accounts):
    _save(accounts, "alex", {"monthly_spending": 2500, "current_expenses_monthly": 1850})

    result = plan.household_plan("alex", accounts, identity=None)

    owner = result["owner"]
    assert owner["inputs"]["desired_income_annual"] == 30000
    assert owner["input_sources"]["desired_income_annual"] == plan.FROM_SAVED


def test_itemised_budget_wins_over_saved_retirement_spending(accounts):
    """Lines the household keeps are its spending, retirement included (#11609)."""
    _save(
        accounts,
        "alex",
        {
            "monthly_spending": 2500,
            "expense_items": [
                {"label": "Mortgage", "amount": 900, "frequency": "monthly"},
                {"label": "Insurance", "amount": 1200, "frequency": "yearly"},
            ],
        },
    )

    result = plan.household_plan("alex", accounts, identity=None)

    owner = result["owner"]
    # 900 a month plus 1200 a year: 1000 a month.
    assert owner["inputs"]["desired_income_annual"] == 12000
    assert owner["input_sources"]["desired_income_annual"] == "the household budget"


def test_percent_without_salary_is_refused_unless_total_given(accounts):
    _save(accounts, "alex", {"savings_basis": "percent"})
    with pytest.raises(plan.PensionPlanError, match="no salary"):
        plan.household_plan("alex", accounts, identity=None)
    result = plan.household_plan("alex", accounts, identity=None, overrides={"contribution_monthly": 100})
    assert result["owner"]["forecast"]["contribution_annual"] == 1200


def test_late_retirement_extends_only_the_default_horizon(accounts):
    result = plan.household_plan("alex", accounts, identity=None, overrides={"retirement_age": 95})
    assert result["owner"]["inputs"]["death_age"] == 96
    _save(accounts, "alex", {"death_age": 90})
    with pytest.raises(plan.PensionPlanError, match="death_age must exceed"):
        plan.household_plan("alex", accounts, identity=None, overrides={"retirement_age": 95})


@pytest.mark.parametrize("partner", ["nobody", "ALEX"])
def test_partner_who_is_not_another_owner(accounts, partner):
    with pytest.raises(plan.PensionPlanError, match="not another owner"):
        plan.household_plan("alex", accounts, identity=None, partner=partner)
    _save(accounts, "alex", {"partner": partner})
    result = plan.household_plan("alex", accounts, identity=None)
    assert result["partner"] is None and result["notes"]


def test_empty_partner_plans_alone(accounts):
    _save(accounts, "alex", {"partner": "beth"})
    result = plan.household_plan("alex", accounts, identity=None, partner="")
    assert result["partner"] is None and not result["notes"]


def test_access_is_checked_for_owner_and_partner(accounts, monkeypatch):
    monkeypatch.setattr(config, "disable_auth", False)
    _save(accounts, "alex", {"partner": "beth"})
    with pytest.raises(PermissionDeniedError):
        plan.household_plan("alex", accounts, identity=None)
    result = plan.household_plan("alex", accounts, identity="alex")
    assert result["partner"] is None
    assert "not authorised" in result["notes"][0]
    with pytest.raises(PermissionDeniedError):
        plan.household_plan("alex", accounts, identity="alex", partner="beth")


def test_unreadable_settings_are_an_error_not_defaults(accounts):
    (accounts / "alex" / "settings.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(plan.PensionPlanError, match="cannot be read"):
        plan.household_plan("alex", accounts, identity=None)


def test_isa_failure_is_reported_and_forecast_still_runs(accounts, monkeypatch):
    def broken(owner, accounts_root=None, **_):
        raise ValueError("boom")

    monkeypatch.setattr(plan, "build_owner_portfolio", broken)
    result = plan.household_plan("alex", accounts, identity=None)
    assert "error" in result["household"]["isa_savings"]
    assert result["household"]["shown_on_page"] is True


def test_unknown_override_is_refused(accounts):
    with pytest.raises(plan.PensionPlanError, match="unknown overrides"):
        plan.household_plan("alex", accounts, identity=None, overrides={"salary": 1})


def test_total_below_the_saved_employer_part_is_all_employer(accounts):
    _save(accounts, "alex", {"monthly_savings": 500, "employer_contribution_monthly": 200})
    result = plan.household_plan("alex", accounts, identity=None, overrides={"contribution_monthly": 150})
    assert result["owner"]["monthly_contributions"]["employer"] == 150
    assert result["owner"]["monthly_contributions"]["own"] == 0


def test_override_above_the_allowance_is_used_but_noted(accounts):
    at_cap = plan.household_plan("alex", accounts, identity=None, overrides={"contribution_monthly": 5000})
    assert at_cap["notes"] == []
    over = plan.household_plan("alex", accounts, identity=None, overrides={"contribution_monthly": 6000})
    assert over["owner"]["forecast"]["contribution_annual"] == 72_000
    assert "above the 5,000.00" in over["notes"][0]


def test_saved_annuity_is_noted_as_not_modelled(accounts):
    annuity = {"price_gbp": 1000, "annual_income_gbp": 60, "start_age": 66, "increase": "none"}
    _save(accounts, "alex", {"annuity": annuity})
    notes = plan.household_plan("alex", accounts, identity=None)["notes"]
    assert any("annuity that this plan does not model" in note for note in notes)
    assert not any("joint-life" in note for note in notes)


def test_saved_joint_life_share_is_named_in_the_annuity_note(accounts):
    """The backend has no annuity model, so a joint-life share is named as left out (#12097)."""
    annuity = {"price_gbp": 1000, "annual_income_gbp": 60, "start_age": 66, "increase": "none", "joint_life_pct": 50}
    _save(accounts, "alex", {"annuity": annuity})
    notes = plan.household_plan("alex", accounts, identity=None)["notes"]
    assert any("the 50% joint-life share it would pay a surviving partner" in note for note in notes)


def test_saved_savings_growth_grows_the_cashflow_balance(accounts):
    saved = {"retirement_age": 60, "current_expenses_monthly": 0, "current_salary_annual": 40_000}
    _save(accounts, "alex", saved)
    flat = plan.household_plan("alex", accounts, identity=None)["household"]
    _save(accounts, "alex", {**saved, "savings_growth_pct": 5})
    grown = plan.household_plan("alex", accounts, identity=None)["household"]

    assert flat["savings_growth_pct"] is None
    assert grown["savings_growth_pct"] == 5
    assert grown["cashflow"][1]["balance"] > flat["cashflow"][1]["balance"]


def test_combined_household_uses_the_selected_owners_savings_growth(accounts):
    _save(accounts, "alex", {"partner": "beth", "savings_growth_pct": 3})
    _save(accounts, "beth", {"savings_growth_pct": 7})
    assert plan.household_plan("alex", accounts, identity=None)["household"]["savings_growth_pct"] == 3
    _save(accounts, "alex", {"partner": "beth"})
    assert plan.household_plan("alex", accounts, identity=None)["household"]["savings_growth_pct"] is None
