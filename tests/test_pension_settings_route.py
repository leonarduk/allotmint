import json

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import config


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
