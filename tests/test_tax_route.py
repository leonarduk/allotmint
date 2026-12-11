import pytest
from fastapi.testclient import TestClient

from backend.config import config

_TIMING_KEYS = ("tax_year_end", "days_left", "planned_pension")


def _core(resp):
    """The response without the tax-year timing fields, which have their own tests."""
    body = resp.json()
    for key in _TIMING_KEYS:
        body.pop(key, None)
    return body


def test_tax_harvest_route(monkeypatch):
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config, "disable_auth", True)
    dummy_trades = [{"ticker": "AAA", "basis": 100.0, "price": 90.0}]
    monkeypatch.setattr(
        "backend.routes.tax.harvest_losses",
        lambda positions, threshold: dummy_trades,
    )
    from backend.app import create_app

    app = create_app()
    with TestClient(app) as client:
        resp = client.post(
            "/tax/harvest",
            json={
                "positions": [{"ticker": "AAA", "basis": 100, "price": 90}],
                "threshold": 0.5,
            },
        )
    assert resp.status_code == 200
    assert resp.json() == {"trades": dummy_trades}


def test_tax_allowances_route(monkeypatch):
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr("backend.routes.tax.current_tax_year", lambda: 2024)
    allowances = {"isa": {"limit": 20000, "used": 5000, "remaining": 15000}}
    monkeypatch.setattr("backend.routes.tax.remaining_allowances", lambda owner, ty: allowances)
    from backend.app import create_app

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/tax/allowances")
        assert resp.status_code == 200
        assert _core(resp) == {
            "owner": "demo",
            "tax_year": 2024,
            "allowances": allowances,
        }
        resp = client.get("/tax/allowances", params={"owner": "bob"})
        assert resp.status_code == 200
        assert _core(resp) == {
            "owner": "bob",
            "tax_year": 2024,
            "allowances": allowances,
        }


def test_tax_allowances_route_with_auth(monkeypatch):
    import backend.auth as auth_module

    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config, "disable_auth", False)
    monkeypatch.setattr("backend.routes.tax.current_tax_year", lambda: 2024)
    allowances = {"isa": {"limit": 20000, "used": 5000, "remaining": 15000}}
    monkeypatch.setattr(
        "backend.routes.tax.remaining_allowances",
        lambda owner, tax_year: allowances,
    )

    from backend.app import create_app

    app = create_app()
    # Override get_current_user so the auth path returns "alice" without a real token
    app.dependency_overrides[auth_module.get_current_user] = lambda: "alice"
    try:
        with TestClient(app) as client:
            resp = client.get("/tax/allowances")
            assert resp.status_code == 200
            assert _core(resp) == {
                "owner": "alice",
                "tax_year": 2024,
                "allowances": allowances,
            }

            # alice is not bob, his email or a listed viewer: another owner's
            # allowances are refused (#11346).
            resp = client.get("/tax/allowances", params={"owner": "bob"})
            assert resp.status_code == 403
            assert "allowances" not in resp.json()
    finally:
        app.dependency_overrides.clear()


def test_tax_allowances_route_returns_503_when_ledger_usage_fails(monkeypatch, caplog):
    """A ledger read failure is a 503, never 200 with zero usage (#10796)."""
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr("backend.routes.tax.current_tax_year", lambda: 2024)

    def broken_ledger(owner, tax_year):
        raise ValueError("bad date in ledger")

    monkeypatch.setattr("backend.routes.tax.remaining_allowances", broken_ledger)
    from backend.app import create_app

    app = create_app()
    with TestClient(app) as client, caplog.at_level("ERROR", logger="backend.routes.tax"):
        resp = client.get("/tax/allowances", params={"owner": "bob"})

    assert resp.status_code == 503
    assert resp.json() == {"detail": "Allowance usage could not be derived from the transaction ledger"}
    assert "owner bob, tax year 2024" in caplog.text


def test_tax_allowances_route_uses_child_limits_for_under_18(monkeypatch):
    """#11695: a child owner gets Junior ISA / child pension limits, not adult ones."""
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr("backend.routes.tax.current_tax_year", lambda: "2026-2027")
    monkeypatch.setattr(
        "backend.routes.tax.remaining_allowances",
        lambda owner, ty: {
            "ISA": {"limit": 20000.0, "used": 1000.0, "remaining": 19000.0},
            "pension": {"limit": 60000.0, "used": 0.0, "remaining": 60000.0},
        },
    )
    from types import SimpleNamespace

    dobs = {"kid": "2015-06-01", "adult": "1980-01-01"}
    monkeypatch.setattr(
        "backend.routes.tax.data_loader.load_person_metadata",
        lambda owner, root=None: SimpleNamespace(dob=dobs.get(owner)),
    )
    from backend.app import create_app

    with TestClient(create_app()) as client:
        kid = client.get("/tax/allowances", params={"owner": "kid"}).json()["allowances"]
        adult = client.get("/tax/allowances", params={"owner": "adult"}).json()["allowances"]
        unknown = client.get("/tax/allowances", params={"owner": "nobody"}).json()["allowances"]
    assert kid["ISA"]["limit"] == 9000.0 and kid["ISA"]["remaining"] == 8000.0
    assert kid["ISA"]["child_limit"] is True and "junior-individual" in kid["ISA"]["limit_source"]
    assert kid["pension"]["limit"] == 3600.0 and kid["pension"]["remaining"] == 3600.0
    assert adult["ISA"]["limit"] == 20000.0 and "child_limit" not in adult["ISA"]
    assert unknown["pension"]["limit"] == 60000.0


def test_owner_dob_failure_keeps_adult_limits(monkeypatch):
    from backend.routes import tax

    def boom(owner, root=None):
        raise FileNotFoundError(owner)

    monkeypatch.setattr(tax.data_loader, "load_person_metadata", boom)
    assert tax._owner_dob("x", None) is None


def test_tax_year_timing_counts_days_to_5_april():
    from datetime import date

    from backend.routes.tax import tax_year_timing

    assert tax_year_timing(date(2026, 12, 9)) == {"tax_year_end": "2027-04-05", "days_left": 117}
    assert tax_year_timing(date(2027, 4, 5)) == {"tax_year_end": "2027-04-05", "days_left": 0}
    assert tax_year_timing(date(2027, 4, 6))["tax_year_end"] == "2028-04-05"


def _schedule(contributions):
    from backend.allowance_guardian.schedule import ContributionSchedule

    return ContributionSchedule(owner="bob", contributions=contributions)


def test_planned_pension_none_without_schedule(monkeypatch, tmp_path):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([]))
    assert planned_pension_contributions("bob", tmp_path / "accounts", {}, date(2026, 12, 9)) is None


def test_planned_pension_compares_schedule_with_recorded(monkeypatch, tmp_path):
    from datetime import date

    from backend.allowance_guardian.schedule import ScheduledContribution
    from backend.routes.tax import planned_pension_contributions

    item = ScheduledContribution(
        account="bob sipp",
        amount_minor=500000,
        frequency="monthly",
        source="personal_gross",
        expected_day=1,
        start_date=date(2026, 4, 1),
    )
    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([item]))
    result = planned_pension_contributions(
        "bob", tmp_path / "accounts", {"pension": {"used": 380.0}}, date(2026, 12, 9)
    )
    # 1 May .. 1 Dec 2026 = 8 payments due so far; to 1 Apr 2027 = 12.
    assert result == {
        "source": "schedule",
        "planned_to_date_gbp": 40000.0,
        "planned_tax_year_gbp": 60000.0,
        "recorded_gbp": 380.0,
        "carry_forward": "not_checked",
    }


def test_planned_pension_unreadable_is_not_reported_as_absent(monkeypatch, tmp_path):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    def broken(owner, root):
        raise ValueError("bad")

    monkeypatch.setattr("backend.routes.tax.load_schedule", broken)
    result = planned_pension_contributions("bob", tmp_path / "accounts", {}, date(2026, 12, 9))
    assert result == {"unreadable": True}


def _forecast_root(tmp_path, settings):
    import json

    root = tmp_path / "accounts"
    (root / "bob").mkdir(parents=True)
    if settings is not None:
        (root / "bob" / "settings.json").write_text(json.dumps({"pension_forecast": settings}))
    return root


def test_planned_pension_falls_back_to_forecast_contribution(monkeypatch, tmp_path):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([]))
    root = _forecast_root(tmp_path, {"monthly_savings": 3000, "employer_contribution_monthly": 2000})
    result = planned_pension_contributions("bob", root, {"pension": {"used": 5000.0}}, date(2026, 12, 9))
    # 6 Apr .. 6 Dec 2026 = 8 whole months of 5,000; 60,000 for the year.
    assert result == {
        "source": "forecast",
        "planned_to_date_gbp": 40000.0,
        "planned_tax_year_gbp": 60000.0,
        "recorded_gbp": 5000.0,
        "carry_forward": "not_checked",
    }


def test_planned_pension_forecast_month_counts_before_and_after_the_sixth(monkeypatch, tmp_path):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([]))
    root = _forecast_root(tmp_path, {"monthly_savings": 100})
    assert planned_pension_contributions("bob", root, {}, date(2026, 4, 6))["planned_to_date_gbp"] == 0
    assert planned_pension_contributions("bob", root, {}, date(2026, 5, 5))["planned_to_date_gbp"] == 0
    assert planned_pension_contributions("bob", root, {}, date(2026, 5, 6))["planned_to_date_gbp"] == 100


def test_planned_pension_none_when_nothing_saved_anywhere(monkeypatch, tmp_path):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([]))
    for index, settings in enumerate((None, {}, {"retirement_age": 57})):
        root = _forecast_root(tmp_path / str(index), settings)
        assert planned_pension_contributions("bob", root, {}, date(2026, 12, 9)) is None


def test_planned_pension_unreadable_forecast_settings_not_reported_as_absent(monkeypatch, tmp_path):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([]))
    root = _forecast_root(tmp_path, {"monthly_savings": "lots"})
    assert planned_pension_contributions("bob", root, {}, date(2026, 12, 9)) == {"unreadable": True}


def test_planned_pension_schedule_wins_over_forecast(monkeypatch, tmp_path):
    from datetime import date

    from backend.allowance_guardian.schedule import ScheduledContribution
    from backend.routes.tax import planned_pension_contributions

    item = ScheduledContribution(
        account="bob sipp",
        amount_minor=1000,
        frequency="monthly",
        source="personal_gross",
        expected_day=1,
        start_date=date(2026, 4, 1),
    )
    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([item]))
    root = _forecast_root(tmp_path, {"monthly_savings": 3000})
    assert planned_pension_contributions("bob", root, {}, date(2026, 12, 9))["source"] == "schedule"


def test_planned_pension_malformed_schedule_items_are_unreadable(monkeypatch, tmp_path):
    from datetime import date
    from types import SimpleNamespace

    from backend.routes.tax import planned_pension_contributions

    bad = SimpleNamespace(is_pension=True)  # no allowance_minor -> AttributeError
    monkeypatch.setattr(
        "backend.routes.tax.load_schedule",
        lambda owner, root: _schedule([]).model_copy(update={"contributions": [bad]}),
    )
    assert planned_pension_contributions("bob", tmp_path / "accounts", {}, date(2026, 12, 9)) == {"unreadable": True}


def test_planned_pension_forecast_os_error_is_unreadable(monkeypatch, tmp_path):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    def denied(owner, root):
        raise PermissionError("denied")

    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([]))
    monkeypatch.setattr("backend.routes.tax.load_pension_settings", denied)
    assert planned_pension_contributions("bob", tmp_path / "accounts", {}, date(2026, 12, 9)) == {"unreadable": True}


@pytest.mark.parametrize(
    ("started", "to_date", "for_year"),
    [
        ("2026-10-06", 10000.0, 30000.0),  # mid-year: 2 whole months so far, 6 in the year
        ("2025-01-01", 40000.0, 60000.0),  # before this tax year: counts from 6 April
        ("2027-01-06", 0.0, 15000.0),  # not started yet
        ("2027-05-01", 0.0, 0.0),  # starts next tax year
        # Whole months only: the 5th ends on 15 March, so the year's plan is what
        # planned-to-date reaches on 5 April.
        ("2026-10-15", 5000.0, 25000.0),
    ],
)
def test_planned_pension_forecast_counts_from_contribution_start(monkeypatch, tmp_path, started, to_date, for_year):
    from datetime import date

    from backend.routes.tax import planned_pension_contributions

    monkeypatch.setattr("backend.routes.tax.load_schedule", lambda owner, root: _schedule([]))
    root = _forecast_root(tmp_path, {"monthly_savings": 5000, "contribution_start_date": started})
    result = planned_pension_contributions("bob", root, {}, date(2026, 12, 9))
    assert (result["planned_to_date_gbp"], result["planned_tax_year_gbp"]) == (to_date, for_year)
