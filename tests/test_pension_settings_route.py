import json

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app import create_app
from backend.common.pension_settings import PensionForecastSettings
from backend.common.settings_file import SettingsUnreadableError
from backend.config import config
from backend.routes import pension as pension_routes


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    (tmp_path / "alice").mkdir()
    (tmp_path / "alice" / "person.json").write_text(json.dumps({"owner": "alice"}))
    return TestClient(create_app())


def _put(client, body, owner="alice"):
    return client.put("/pension/settings", params={"owner": owner}, json=body)


def _get(client, owner="alice"):
    return client.get("/pension/settings", params={"owner": owner})


def test_nothing_saved_reads_as_empty(client):
    resp = _get(client)

    assert resp.status_code == 200
    assert resp.json() == {}


def test_saved_settings_round_trip_and_keep_other_keys(client, tmp_path):
    path = tmp_path / "alice" / "settings.json"
    path.write_text(json.dumps({"hold_days_min": 5}))
    body = {"death_age": 95, "monthly_savings": 400, "career_path": "steady", "household": "couple", "partner": "bob"}

    assert _put(client, body).json() == body
    assert _get(client).json() == body
    assert json.loads(path.read_text()) == {"hold_days_min": 5, "pension_forecast": body}


def test_salary_expenses_and_lump_sums_round_trip(client):
    body = {
        "current_salary_annual": 42000,
        "pension_method": "salary_sacrifice",
        "db_pensions": [{"name": "NHS", "annual_income_gbp": 9000, "normal_retirement_age": 60}],
        "expense_items": [{"label": "rent", "amount": 1200, "frequency": "monthly"}],
        "savings_basis": "percent",
        "savings_percent": 12.5,
        "employer_basis": "percent",
        "employer_percent": 8,
        "current_expenses_monthly": 1800,
        "lump_sums": [{"year": 2035, "amount": 50000, "label": "inheritance"}],
    }

    assert _put(client, body).status_code == 200
    assert _get(client).json() == body


def test_state_pension_forecast_date_round_trips(client):
    body = {"state_pension_annual": 11000, "state_pension_as_of": "2026-04-06"}

    assert _put(client, body).status_code == 200
    assert _get(client).json() == body


def test_state_pension_forecast_date_must_be_a_date(client, tmp_path):
    assert _put(client, {"state_pension_as_of": "last spring"}).status_code == 422
    assert not (tmp_path / "alice" / "settings.json").exists()


def test_drawdown_strategy_round_trips(client):
    body = {
        "drawdown": {
            "tax_free_cash": "staged",
            "tax_free_years": 5,
            "order": "allowance_first",
            "personal_allowance": 12570,
            "lump_sum_allowance": 268275,
        }
    }

    assert _put(client, body).status_code == 200
    assert _get(client).json() == body


def test_basic_rate_order_round_trips(client):
    body = {"drawdown": {"order": "basic_rate_first", "basic_rate_limit": 50270, "band_surplus": "save"}}

    assert _put(client, body).status_code == 200
    assert _get(client).json()["drawdown"] == body["drawdown"]


def test_partial_drawdown_keeps_only_what_was_set(client):
    body = {"drawdown": {"order": "allowance_first"}}

    assert _put(client, body).status_code == 200
    assert _get(client).json() == body


def _db_pensions(count):
    return [{"name": f"S{i}", "annual_income_gbp": 1000, "normal_retirement_age": 60} for i in range(count)]


def test_twenty_db_pensions_are_accepted(client):
    body = {"db_pensions": _db_pensions(20)}

    assert _put(client, body).status_code == 200
    assert _get(client).json() == body


def test_twenty_one_db_pensions_are_rejected(client, tmp_path):
    assert _put(client, {"db_pensions": _db_pensions(21)}).status_code == 422
    assert not (tmp_path / "alice" / "settings.json").exists()


def test_save_replaces_previous_inputs(client):
    _put(client, {"death_age": 95, "retirement_age": 60})
    _put(client, {"death_age": 92})

    assert _get(client).json() == {"death_age": 92}


@pytest.mark.parametrize(
    "body",
    [
        {"death_age": 9},
        {"monthly_savings": 6000},
        {"current_salary_annual": -1},
        {"pension_method": "cash"},
        {"db_pensions": [{"name": "NHS", "annual_income_gbp": -1, "normal_retirement_age": 60}]},
        {"expense_items": [{"label": "rent", "amount": 1, "frequency": "weekly"}]},
        {"savings_percent": 101},
        {"employer_basis": "share"},
        {"lump_sums": [{"year": 2035}]},
        {"career_path": "yolo"},
        {"drawdown": {"tax_free_cash": "all_at_once"}},
        {"drawdown": {"tax_free_years": 0}},
        {"drawdown": {"tax_free_years": 31}},
        {"drawdown": {"order": "pension_first"}},
        {"drawdown": {"personal_allowance": -1}},
        {"drawdown": {"lump_sum_allowance": -1}},
        {"drawdown": {"basic_rate_limit": -1}},
        {"drawdown": {"band_surplus": "spend"}},
        {"drawdown": {"unknown": 1}},
        {"unknown": 1},
    ],
)
def test_invalid_input_is_rejected_without_writing(client, tmp_path, body):
    assert _put(client, body).status_code in (400, 422)
    assert not (tmp_path / "alice" / "settings.json").exists()


@pytest.mark.parametrize("content", ["{not json", '{"pension_forecast": {"death_age": "x"}}'])
def test_unreadable_settings_are_reported(client, tmp_path, content):
    (tmp_path / "alice" / "settings.json").write_text(content)

    assert _get(client).status_code == 409


def test_corrupt_file_is_never_overwritten(client, tmp_path):
    path = tmp_path / "alice" / "settings.json"
    path.write_text("{not json")

    assert _put(client, {"death_age": 95}).status_code == 409
    assert path.read_text() == "{not json"


def test_unknown_owner_is_404(client, tmp_path):
    assert _get(client, "nobody").status_code == 404
    assert _put(client, {}, "nobody").status_code == 404
    assert not (tmp_path / "nobody").exists()


def test_expense_lines_can_have_start_and_end_years(client):
    body = {
        "expense_items": [
            {"label": "mortgage", "amount": 900, "frequency": "monthly", "end_year": 2035},
            {"label": "school fees", "amount": 300, "frequency": "monthly", "start_year": 2030},
            {"label": "rent", "amount": 500, "frequency": "monthly"},
        ]
    }

    assert _put(client, body).status_code == 200
    assert _get(client).json() == body


@pytest.mark.parametrize("year_field", ["start_year", "end_year"])
@pytest.mark.parametrize("year", [1899, 2201, "soon"])
def test_an_unusable_line_year_is_rejected(client, tmp_path, year_field, year):
    body = {"expense_items": [{"label": "rent", "amount": 1, "frequency": "monthly", year_field: year}]}

    assert _put(client, body).status_code in (400, 422)
    assert not (tmp_path / "alice" / "settings.json").exists()


def test_partner_link_is_saved_on_both_people(client, tmp_path):
    bob = tmp_path / "bob"
    bob.mkdir()
    (bob / "person.json").write_text(json.dumps({"owner": "bob"}))
    (bob / "settings.json").write_text(json.dumps({"pension_forecast": {"death_age": 90}}))

    _put(client, {"partner": "bob", "current_expenses_monthly": 1800})

    # Each person's other inputs survive, so the household reads the same
    # whichever of them is selected (#11570).
    assert _get(client).json() == {"partner": "bob", "current_expenses_monthly": 1800}
    assert _get(client, "bob").json() == {"death_age": 90, "partner": "alice"}

    # Clearing the link clears it on both sides.
    _put(client, {"current_expenses_monthly": 1800})
    assert _get(client, "bob").json() == {"death_age": 90}


def _person(tmp_path, name, partner=None):
    folder = tmp_path / name
    folder.mkdir()
    (folder / "person.json").write_text(json.dumps({"owner": name}))
    forecast = {"death_age": 90}
    if partner:
        forecast["partner"] = partner
    (folder / "settings.json").write_text(json.dumps({"pension_forecast": forecast}))


def test_linking_a_partner_who_has_a_third_party_clears_the_third_partys_side(client, tmp_path):
    _person(tmp_path, "bob", partner="carol")
    _person(tmp_path, "carol", partner="bob")

    _put(client, {"partner": "bob"})

    # No one-way dangling link: carol no longer points at bob, bob points at alice.
    assert _get(client, "bob").json() == {"death_age": 90, "partner": "alice"}
    assert _get(client, "carol").json() == {"death_age": 90}


def test_linking_leaves_a_third_party_who_points_elsewhere_alone(client, tmp_path):
    _person(tmp_path, "bob", partner="carol")
    _person(tmp_path, "carol", partner="dave")

    _put(client, {"partner": "bob"})

    assert _get(client, "bob").json() == {"death_age": 90, "partner": "alice"}
    assert _get(client, "carol").json() == {"death_age": 90, "partner": "dave"}


def test_linking_an_already_linked_partner_is_idempotent(client, tmp_path):
    _person(tmp_path, "bob", partner="alice")

    _put(client, {"partner": "bob"})

    assert _get(client, "bob").json() == {"death_age": 90, "partner": "alice"}


def test_clearing_does_not_touch_a_partner_linked_to_someone_else(client, tmp_path):
    _person(tmp_path, "bob", partner="carol")
    _person(tmp_path, "carol", partner="bob")
    # alice's saved partner is bob, but bob has since chosen carol.
    (tmp_path / "alice" / "settings.json").write_text(json.dumps({"pension_forecast": {"partner": "bob"}}))

    _put(client, {})

    assert _get(client, "bob").json() == {"death_age": 90, "partner": "carol"}
    assert _get(client, "carol").json() == {"death_age": 90, "partner": "bob"}


def test_a_partner_save_that_fails_leaves_the_third_party_link_alone(client, tmp_path, monkeypatch):
    _person(tmp_path, "bob", partner="carol")
    _person(tmp_path, "carol", partner="bob")
    real_save = pension_routes.save_pension_settings

    def flaky_save(owner, settings, root):
        if owner == "bob":
            raise SettingsUnreadableError("unreadable")
        return real_save(owner, settings, root)

    monkeypatch.setattr(pension_routes, "save_pension_settings", flaky_save)

    assert _put(client, {"partner": "bob"}).status_code == 200

    # bob's side could not be written, so carol is not cleared on bob's behalf.
    assert _get(client, "bob").json() == {"death_age": 90, "partner": "carol"}
    assert _get(client, "carol").json() == {"death_age": 90, "partner": "bob"}


def test_annuity_round_trips_and_is_validated():
    annuity = {
        "price_gbp": 100000,
        "annual_income_gbp": 6000,
        "start_age": 66,
        "increase": "fixed",
        "increase_pct": 3,
        "tax_free_cash_gbp": 20000,
    }
    saved = PensionForecastSettings.model_validate({"annuity": annuity})
    assert saved.to_dict() == {"annuity": annuity}
    bad_values = ({"price_gbp": 0}, {"start_age": 40}, {"increase": "rpi"}, {"tax_free_cash_gbp": -1})
    for bad in bad_values:
        with pytest.raises(ValidationError):
            PensionForecastSettings.model_validate({"annuity": {**annuity, **bad}})
