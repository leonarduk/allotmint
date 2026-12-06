from fastapi.testclient import TestClient

from backend.config import config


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
        assert resp.json() == {
            "owner": "demo",
            "tax_year": 2024,
            "allowances": allowances,
        }
        resp = client.get("/tax/allowances", params={"owner": "bob"})
        assert resp.status_code == 200
        assert resp.json() == {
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
            assert resp.json() == {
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
