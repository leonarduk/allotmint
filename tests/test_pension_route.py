import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import backend.common.data_loader as dl
import backend.routes.pension as pension_routes
from backend.app import create_app
from backend.common.account_models import PersonMetadata
from backend.common.pension import state_pension_age_uk
from backend.config import config


def test_pension_route_uses_owner_metadata(monkeypatch):
    captured_owner = []

    def fake_meta(owner: str, root=None):  # pragma: no cover - signature match
        captured_owner.append(owner)
        return PersonMetadata(dob="1980-01-01")

    called = {}

    def fake_forecast(**kwargs):
        called.update(kwargs)
        return {"forecast": [], "projected_pot_gbp": 0.0}

    def fake_portfolio(owner: str, *, pricing_date=None, root=None):  # pragma: no cover - signature match
        return {
            "accounts": [
                {"account_type": "sipp", "value_estimate_gbp": 100},
                {"account_type": "isa", "value_estimate_gbp": 200},
                {"account_type": "SIPP", "value_estimate_gbp": 50},
            ]
        }

    monkeypatch.setattr("backend.routes.pension.load_person_metadata", fake_meta)
    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)
    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", fake_portfolio)
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "alice", "death_age": 90})
    assert resp.status_code == 200
    assert captured_owner == ["alice"]
    expected_age = state_pension_age_uk("1980-01-01")
    assert called["retirement_age"] == expected_age
    body = resp.json()
    assert body["retirement_age"] == expected_age
    assert isinstance(body["current_age"], float)
    assert body["dob"] == "1980-01-01"
    assert body["pension_pot_gbp"] == 150
    assert called["initial_pot"] == 150


def test_pension_route_projects_a_given_pot_instead_of_the_holdings(monkeypatch):
    """#12079 re-runs a stored plan with the pot it had then, with the same arithmetic."""
    called = {}

    def fake_forecast(**kwargs):
        called.update(kwargs)
        return {"forecast": [], "projected_pot_gbp": 0.0}

    def no_portfolio(*args, **kwargs):  # pragma: no cover - must not be called
        raise AssertionError("the holdings are not read when a pot is given")

    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata", lambda owner, root=None: PersonMetadata(dob="1980-01-01")
    )
    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)
    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", no_portfolio)
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "alice", "death_age": 90, "pension_pot_gbp": 1234.5})
        negative = client.get("/pension/forecast", params={"owner": "alice", "death_age": 90, "pension_pot_gbp": -1})
    assert resp.status_code == 200
    assert called["initial_pot"] == 1234.5
    assert resp.json()["pension_pot_gbp"] == 1234.5
    # No accounts were read, so none is listed as making up the pot (#12098).
    assert "pension_pot_accounts" not in resp.json()
    # The app answers a failed query validation with 400.
    assert negative.status_code == 400


def test_a_given_pot_does_not_forecast_an_owner_with_no_records(monkeypatch):
    """Skipping the holdings never skips the owner's own records (#12079)."""

    def no_portfolio(*args, **kwargs):  # pragma: no cover - must not be called
        raise AssertionError("the holdings are not read when a pot is given")

    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", no_portfolio)
    params = {"owner": "nobody-12079", "death_age": 90}
    with TestClient(create_app()) as client:
        with_pot = client.get("/pension/forecast", params={**params, "pension_pot_gbp": 1000})
        without_pot = client.get("/pension/forecast", params=params)
    assert with_pot.status_code != 200
    assert with_pot.status_code == without_pot.status_code


def test_pension_route_accepts_custom_retirement_age(monkeypatch):
    called = {}

    def fake_forecast(**kwargs):
        called.update(kwargs)
        return {"forecast": [], "projected_pot_gbp": 0.0}

    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1980-01-01"),
    )
    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda owner, *, pricing_date=None, root=None: {"accounts": []},
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/pension/forecast",
            params={"owner": "alice", "death_age": 90, "retirement_age": 60},
        )
    assert resp.status_code == 200
    assert called["retirement_age"] == 60
    # The state pension still starts at state pension age, not at 60.
    assert called["state_pension_age"] == state_pension_age_uk("1980-01-01")
    assert resp.json()["retirement_age"] == 60


def test_pension_route_rejects_retirement_age_before_current_age(monkeypatch):
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1980-01-01"),
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/pension/forecast",
            params={"owner": "alice", "death_age": 90, "retirement_age": 30},
        )
    assert resp.status_code == 400
    assert resp.json()["detail"] == "retirement_age must not be before current_age"


def test_pension_profile_returns_age_facts(monkeypatch):
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1980-01-01"),
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/profile", params={"owner": "alice"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["dob"] == "1980-01-01"
    assert isinstance(body["current_age"], float)
    assert body["state_pension_age"] == state_pension_age_uk("1980-01-01")


def test_pension_profile_missing_dob(monkeypatch):
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(),
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/profile", params={"owner": "bob"})
    assert resp.status_code == 400


def test_pension_route_missing_dob(monkeypatch):
    monkeypatch.setattr("backend.routes.pension.load_person_metadata", lambda owner, root=None: PersonMetadata())
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "bob", "death_age": 90})
    assert resp.status_code == 400


def test_pension_route_invalid_dob(monkeypatch):
    # load_person_metadata raises on invalid data; simulate FileNotFoundError -> 400
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: (_ for _ in ()).throw(FileNotFoundError("no metadata")),
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "bob", "death_age": 90})
    assert resp.status_code == 400


def test_pension_route_prefers_monthly_over_annual(monkeypatch):
    called = {}

    def fake_meta(owner: str, root=None):  # pragma: no cover - signature match
        return PersonMetadata(dob="1980-01-01")

    def fake_forecast(**kwargs):
        called.update(kwargs)
        return {"forecast": []}

    monkeypatch.setattr("backend.routes.pension.load_person_metadata", fake_meta)
    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda o, *, pricing_date=None, root=None: {"accounts": []},
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/pension/forecast",
            params={
                "owner": "alice",
                "death_age": 90,
                "contribution_annual": 1000,
                "contribution_monthly": 100,
            },
        )
    assert resp.status_code == 200
    assert called.get("contribution_annual") == 1200


def test_pension_route_rejects_death_age_not_exceeding_retirement(monkeypatch):
    monkeypatch.setattr("backend.routes.pension.state_pension_age_uk", lambda dob: 67)
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1980-01-01"),
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "carol", "death_age": 67})
    assert resp.status_code == 400
    assert resp.json() == {"detail": "death_age must exceed retirement_age"}


def test_pension_route_propagates_missing_portfolio(monkeypatch):
    monkeypatch.setattr("backend.routes.pension.state_pension_age_uk", lambda dob: 67)
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1980-01-01"),
    )

    def fake_portfolio(owner: str, *, pricing_date=None, root=None):  # pragma: no cover - signature match
        raise FileNotFoundError("no portfolio for owner")

    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", fake_portfolio)
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "dave", "death_age": 90})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "no portfolio for owner"}


def test_pension_route_falls_back_to_local_metadata(tmp_path, monkeypatch):
    owner = "demo"
    owner_dir = tmp_path / owner
    owner_dir.mkdir()
    (owner_dir / "person.json").write_text('{"dob": "1980-01-01"}', encoding="utf-8")

    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "repo_root", tmp_path)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    monkeypatch.setattr(config, "disable_auth", True)

    monkeypatch.setenv(dl.DATA_BUCKET_ENV, "bucket")

    def raising_client(name):
        raise RuntimeError("boom")

    monkeypatch.setitem(sys.modules, "boto3", SimpleNamespace(client=raising_client))

    def fake_portfolio(owner: str, *, pricing_date=None, root=None):  # pragma: no cover - signature match
        return {"accounts": [{"account_type": "sipp", "value_estimate_gbp": 100.0}]}

    captured: dict[str, object] = {}

    def fake_forecast(**kwargs):  # pragma: no cover - signature match
        captured.update(kwargs)
        return {"forecast": []}

    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", fake_portfolio)
    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)

    app = create_app()
    app.state.accounts_root = tmp_path

    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": owner, "death_age": 90})

    assert resp.status_code == 200
    body = resp.json()
    assert body["dob"] == "1980-01-01"
    assert captured.get("dob") == "1980-01-01"


def test_pension_route_passes_accounts_root_keyword(monkeypatch):
    sentinel_root = "sentinel"
    captured_meta: list[tuple[str, object]] = []
    captured_portfolio: dict[str, object] = {}

    def fake_resolve(request):  # pragma: no cover - signature match
        return sentinel_root

    def fake_meta(owner: str, root=None):  # pragma: no cover - signature match
        captured_meta.append((owner, root))
        return PersonMetadata(dob="1980-01-01")

    def fake_portfolio(owner: str, *, accounts_root=None):  # pragma: no cover - signature match
        captured_portfolio["owner"] = owner
        captured_portfolio["accounts_root"] = accounts_root
        return {"accounts": []}

    monkeypatch.setattr("backend.routes.pension.resolve_accounts_root", fake_resolve)
    monkeypatch.setattr("backend.routes.pension.load_person_metadata", fake_meta)
    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", fake_portfolio)
    monkeypatch.setattr(
        "backend.routes.pension.forecast_pension",
        lambda **kwargs: {"forecast": [], "initial_pot": kwargs["initial_pot"]},
    )

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "eve", "death_age": 90})

    assert resp.status_code == 200
    assert captured_meta == [("eve", sentinel_root)]
    assert captured_portfolio == {"owner": "eve", "accounts_root": sentinel_root}


def test_pension_route_passes_accounts_root_positional(monkeypatch):
    sentinel_root = "sentinel"
    captured_meta: list[tuple[str, object]] = []
    captured_args: list[tuple[tuple[object, ...], dict[str, object]]] = []

    def fake_resolve(request):  # pragma: no cover - signature match
        return sentinel_root

    def fake_meta(owner: str, root=None):  # pragma: no cover - signature match
        captured_meta.append((owner, root))
        return PersonMetadata(dob="1980-01-01")

    def fake_portfolio(owner: str, accounts_root, *, pricing_date=None):
        captured_args.append(((owner, accounts_root), {"pricing_date": pricing_date}))
        return {"accounts": []}

    monkeypatch.setattr("backend.routes.pension.resolve_accounts_root", fake_resolve)
    monkeypatch.setattr("backend.routes.pension.load_person_metadata", fake_meta)
    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", fake_portfolio)
    monkeypatch.setattr(
        "backend.routes.pension.forecast_pension",
        lambda **kwargs: {"forecast": [], "initial_pot": kwargs["initial_pot"]},
    )

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "frank", "death_age": 90})

    assert resp.status_code == 200
    assert captured_meta == [("frank", sentinel_root)]
    assert captured_args == [(("frank", sentinel_root), {"pricing_date": None})]


def test_pension_route_returns_400_on_forecast_error(monkeypatch):
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1980-01-01"),
    )
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda owner, root=None: {"accounts": []},
    )
    monkeypatch.setattr("backend.routes.pension.state_pension_age_uk", lambda dob: 67)

    def boom(**kwargs):  # pragma: no cover - signature passthrough
        raise ValueError("bad input")

    monkeypatch.setattr("backend.routes.pension.forecast_pension", boom)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/pension/forecast",
            params={"owner": "erin", "death_age": 90},
        )

    assert resp.status_code == 400
    assert resp.json() == {"detail": "bad input"}


def test_pension_route_includes_db_inputs(monkeypatch):
    captured: dict[str, object] = {}

    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1975-01-01"),
    )
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda owner, root=None: {
            "accounts": [
                {"account_type": "SIPP", "value_estimate_gbp": 1000.0},
                {"account_type": "isa", "value_estimate_gbp": 500.0},
            ]
        },
    )
    monkeypatch.setattr("backend.routes.pension.state_pension_age_uk", lambda dob: 65)

    def fake_forecast(**kwargs):  # pragma: no cover - signature passthrough
        captured.update(kwargs)
        return {"forecast": []}

    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/pension/forecast",
            params={
                "owner": "fred",
                "death_age": 85,
                "db_income_annual": 1200,
                "db_normal_retirement_age": 60,
                "state_pension_annual": 9000,
                "desired_income_annual": 30000,
            },
        )

    assert resp.status_code == 200
    assert captured["db_pensions"] == [{"annual_income_gbp": 1200.0, "normal_retirement_age": 60}]
    body = resp.json()
    assert body["pension_pot_gbp"] == 1000.0
    assert captured["initial_pot"] == 1000.0


def test_pension_route_accepts_several_db_pensions(monkeypatch):
    captured: dict[str, object] = {}

    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1975-01-01"),
    )
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda owner, root=None: {
            "accounts": [
                {"account_type": "SIPP", "value_estimate_gbp": 1000.0},
                {"account_type": "isa", "value_estimate_gbp": 500.0},
            ]
        },
    )
    monkeypatch.setattr("backend.routes.pension.state_pension_age_uk", lambda dob: 65)

    def fake_forecast(**kwargs):  # pragma: no cover - signature passthrough
        captured.update(kwargs)
        return {"forecast": []}

    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/pension/forecast",
            params={
                "owner": "fred",
                "death_age": 85,
                "db_pension": ["1200:60", "800.5:67"],
                "state_pension_annual": 9000,
                "desired_income_annual": 30000,
            },
        )

    assert resp.status_code == 200
    assert captured["db_pensions"] == [
        {"annual_income_gbp": 1200.0, "normal_retirement_age": 60},
        {"annual_income_gbp": 800.5, "normal_retirement_age": 67},
    ]
    body = resp.json()
    assert body["pension_pot_gbp"] == 1000.0
    assert captured["initial_pot"] == 1000.0


@pytest.mark.parametrize(("count", "status"), [(20, 200), (21, 400)])
def test_db_pension_query_param_is_capped_at_twenty(monkeypatch, count, status):
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1975-01-01"),
    )
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda owner, root=None: {"accounts": []},
    )
    monkeypatch.setattr("backend.routes.pension.state_pension_age_uk", lambda dob: 65)
    monkeypatch.setattr("backend.routes.pension.forecast_pension", lambda **kwargs: {"forecast": []})

    with TestClient(create_app()) as client:
        resp = client.get(
            "/pension/forecast",
            params={"owner": "fred", "death_age": 85, "db_pension": ["1200:60"] * count},
        )

    assert resp.status_code == status
    if status != 200:
        # GET validation errors have no body, so the app reports 400 not 422;
        # the detail tells the cap apart from _parse_db_pensions' own 400.
        assert resp.json()["detail"][0]["loc"][-1] == "db_pension"


@pytest.mark.parametrize("value", ["1200", "abc:60", "-1:60", "nan:60", "1200:101", "1200:60.5"])
def test_db_pension_values_are_validated(value):
    with pytest.raises(HTTPException) as exc:
        pension_routes._parse_db_pensions([value])
    assert exc.value.status_code == 400


def test_pension_route_allows_retirement_age_below_the_minimum_pension_age(monkeypatch):
    # Born in 1990: the minimum pension age is 57, but retiring at 55 is a
    # savings-funded gap, not an error, so the route passes the age through and
    # leaves the drawdown timing to the forecast (#11608).
    called = {}

    def fake_forecast(**kwargs):
        called.update(kwargs)
        return {"forecast": [], "projected_pot_gbp": 0.0}

    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1990-01-01"),
    )
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda owner, **kw: {"accounts": []},
    )
    monkeypatch.setattr("backend.routes.pension.forecast_pension", fake_forecast)
    app = create_app()
    with TestClient(app) as client:
        resp = client.get(
            "/pension/forecast",
            params={"owner": "alice", "death_age": 90, "retirement_age": 55},
        )

    assert resp.status_code == 200
    assert called["retirement_age"] == 55
    assert resp.json()["retirement_age"] == 55


def test_pension_profile_reports_the_pension_access_age(monkeypatch):
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1975-06-01"),
    )
    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/profile", params={"owner": "alice"})

    assert resp.status_code == 200
    assert resp.json()["pension_access_age"] == 57


def test_pension_forecast_reports_an_unread_pension_record(monkeypatch, tmp_path):
    (tmp_path / "pension-forecast.json").write_text("{}")
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1975-01-01"),
    )
    monkeypatch.setattr(
        "backend.routes.pension.build_owner_portfolio",
        lambda owner, root=None: {"accounts": []},
    )
    monkeypatch.setattr("backend.routes.pension.resolve_owner_directory", lambda root, owner: tmp_path)

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/pension/forecast", params={"owner": "alice", "death_age": 90})

    assert resp.status_code == 200
    assert resp.json()["unread_pension_records"] == ["pension-forecast.json"]
