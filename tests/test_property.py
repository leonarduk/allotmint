"""Household property and mortgages: validation, persistence and routes (#11786). Made-up numbers only."""

import json

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app import create_app
from backend.common.conditional_store import FileStore, PreconditionFailed
from backend.common.property import (
    PROPERTY_FILE,
    Mortgage,
    Property,
    owner_share,
    read_properties,
    update_properties,
)
from backend.config import config

MORTGAGE = {
    "lender": "Example Bank",
    "balance_gbp": 150000,
    "balance_date": "2026-11-01",
    "interest_rate_pct": 4.5,
    "rate_type": "fixed",
    "fixed_until": "2028-03-01",
    "remaining_months": 240,
    "repayment_type": "repayment",
    "monthly_payment_gbp": 900,
    "liable": [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}],
}
HOUSE = {
    "name": "Example House",
    "value_gbp": 400000,
    "value_date": "2026-11-01",
    "owners": [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}],
    "mortgages": [MORTGAGE],
}


@pytest.fixture
def accounts_root(tmp_path):
    root = tmp_path / "accounts"
    for owner in ("alice", "bob"):
        (root / owner).mkdir(parents=True)
        (root / owner / "person.json").write_text(json.dumps({"owner": owner, "holdings": [], "viewers": []}))
    return root


@pytest.fixture
def client(accounts_root, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", accounts_root)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    return TestClient(create_app())


def _house(**changes):
    return {**HOUSE, **changes}


# ---- validation -------------------------------------------------------------------


def test_valid_property_and_mortgage_round_trip():
    prop = Property.model_validate(HOUSE)
    assert prop.named_owners() == ["alice", "bob"]
    assert Property.model_validate(prop.to_stored()) == prop


@pytest.mark.parametrize(
    "owners",
    [
        [{"owner": "alice", "percent": 60}, {"owner": "bob", "percent": 30}],
        [],
        [{"owner": "alice", "percent": 50}, {"owner": "Alice", "percent": 50}],
        [{"owner": "alice", "percent": 0}, {"owner": "bob", "percent": 100}],
    ],
)
def test_bad_ownership_split_is_rejected(owners):
    with pytest.raises(ValidationError):
        Property.model_validate(_house(owners=owners))


def test_thirds_that_add_to_100_within_rounding_are_accepted():
    third = [{"owner": o, "percent": 33.33} for o in ("a", "b")] + [{"owner": "c", "percent": 33.34}]
    assert Property.model_validate(_house(owners=third))


@pytest.mark.parametrize(
    "changes",
    [
        {"balance_gbp": -1},
        {"interest_rate_pct": -0.1},
        {"monthly_payment_gbp": -5},
        {"overpayment_monthly_gbp": -5},
        {"balance_date": "not-a-date"},
        {"remaining_months": None},  # no end date either
        {"rate_type": "variable"},  # fixed_until given with a variable rate
        {"liable": [{"owner": "alice", "percent": 90}]},
        {"repayment_type": "balloon"},
    ],
)
def test_bad_mortgage_is_rejected(changes):
    with pytest.raises(ValidationError):
        Mortgage.model_validate({**MORTGAGE, **changes})


def test_negative_value_and_blank_name_are_rejected():
    for bad in ({"value_gbp": -1}, {"name": "   "}, {"extra": 1}):
        with pytest.raises(ValidationError):
            Property.model_validate(_house(**bad))


def test_owner_share_ignores_case_and_sums_repeats():
    prop = Property.model_validate(_house(owners=[{"owner": "alice", "percent": 25}, {"owner": "bob", "percent": 75}]))
    assert owner_share(prop.owners, "ALICE") == 0.25
    assert owner_share(prop.owners, "carol") == 0.0


# ---- persistence ------------------------------------------------------------------


def test_write_conflict_reruns_the_change(accounts_root, monkeypatch):
    from backend.common.accounts_store import LocalAccountsStore

    store = LocalAccountsStore(root=accounts_root)
    real, calls = FileStore.write, {"n": 0}

    def lose_once(self, key, data, *, expect_tag):
        calls["n"] += 1
        if calls["n"] == 1:
            raise PreconditionFailed()
        return real(self, key, data, expect_tag=expect_tag)

    monkeypatch.setattr(FileStore, "write", lose_once)
    update_properties(store, lambda entries: entries.append({"id": "x", **HOUSE}))
    assert calls["n"] == 2
    assert [e["id"] for e in read_properties(store)] == ["x"]


def test_unreadable_file_is_not_overwritten(accounts_root, client):
    (accounts_root / PROPERTY_FILE).write_text("not json")
    assert client.get("/property").json()["properties"] == []
    assert client.post("/property", json=HOUSE).status_code == 500
    assert (accounts_root / PROPERTY_FILE).read_text() == "not json"


# ---- routes -----------------------------------------------------------------------


def test_create_list_update_delete(client, accounts_root):
    created = client.post("/property", json=HOUSE)
    assert created.status_code == 201
    body = created.json()
    assert body["id"] and body["mortgages"][0]["id"]
    assert client.get("/property").json() == {"properties": [body], "writable": True}
    assert json.loads((accounts_root / PROPERTY_FILE).read_text())["properties"] == [body]

    update = client.put(f"/property/{body['id']}", json=_house(value_gbp=410000, mortgages=[]))
    assert update.status_code == 200
    assert update.json()["id"] == body["id"]
    assert update.json()["value_gbp"] == 410000
    assert update.json()["mortgages"] == []

    assert client.delete(f"/property/{body['id']}").json()["status"] == "deleted"
    assert client.get("/property").json()["properties"] == []


def test_unknown_owner_is_422_and_nothing_saved(client, accounts_root):
    bad = _house(owners=[{"owner": "mallory", "percent": 100}], mortgages=[])
    assert client.post("/property", json=bad).status_code == 422
    assert not (accounts_root / PROPERTY_FILE).exists()


def test_bad_split_is_422(client):
    bad = _house(owners=[{"owner": "alice", "percent": 70}])
    assert client.post("/property", json=bad).status_code == 422


def test_owner_casing_is_canonicalised(client):
    prop = _house(owners=[{"owner": "ALICE", "percent": 100}], mortgages=[])
    assert client.post("/property", json=prop).json()["owners"][0]["owner"] == "alice"


def test_missing_property_is_404(client):
    assert client.put("/property/nope", json=HOUSE).status_code == 404
    assert client.delete("/property/nope").status_code == 404


def test_read_only_store_is_a_clear_400(accounts_root, monkeypatch):
    from backend.common.accounts_store import LocalAccountsStore
    from backend.routes import property as routes
    from backend.routes import transactions as transactions_routes

    monkeypatch.setattr(config, "accounts_root", accounts_root)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    read_only = (
        LocalAccountsStore(root=accounts_root, is_global=True),
        transactions_routes._RootResolution.GLOBAL_READONLY,
    )
    monkeypatch.setattr(routes, "resolve_writable_store", lambda request: read_only)
    monkeypatch.setattr(transactions_routes, "resolve_writable_store", lambda request: read_only)
    client = TestClient(create_app())
    assert client.get("/property").json()["writable"] is False
    assert client.post("/property", json=HOUSE).status_code == 400


def test_owner_you_cannot_access_hides_and_blocks(accounts_root, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", accounts_root)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    client = TestClient(create_app())
    sole = _house(owners=[{"owner": "alice", "percent": 100}], mortgages=[])
    client.post("/property", json=sole)

    from backend.routes import property as routes

    def deny_bob(identity, owner, root=None):
        if owner == "alice":
            from backend.common.errors import PermissionDeniedError

            raise PermissionDeniedError("Forbidden", safe_detail="Forbidden")

    monkeypatch.setattr(routes, "ensure_owner_access", deny_bob)
    assert client.get("/property").json()["properties"] == []
    shared = _house()
    assert client.post("/property", json=shared).status_code == 403


# ---- edge paths -------------------------------------------------------------------


def test_blank_lender_is_rejected():
    with pytest.raises(ValidationError):
        Mortgage.model_validate({**MORTGAGE, "lender": "   "})


def test_entry_that_is_not_a_property_list_is_unreadable_and_invalid_entries_are_skipped(accounts_root, client):
    from backend.common.accounts_store import LocalAccountsStore

    store = LocalAccountsStore(root=accounts_root)
    (accounts_root / PROPERTY_FILE).write_text(json.dumps({"properties": "nope"}))
    assert client.get("/property").json()["properties"] == []
    (accounts_root / PROPERTY_FILE).write_text(json.dumps([]))
    assert read_properties(store) == []
    good = {"id": "g", **HOUSE}
    (accounts_root / PROPERTY_FILE).write_text(json.dumps({"properties": [good, {"id": "bad", "name": "x"}, 5]}))
    assert [e["id"] for e in read_properties(store)] == ["g"]


def test_s3_and_unconfigured_stores_are_wired_to_the_right_document_store():
    from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
    from backend.common.conditional_store import S3Store
    from backend.common.property import PropertyUnreadableError, _documents

    assert isinstance(_documents(S3AccountsStore(bucket="b", client=object())), S3Store)
    with pytest.raises(PropertyUnreadableError):
        _documents(LocalAccountsStore(root=None))


def test_a_write_that_keeps_losing_the_race_gives_up(accounts_root, monkeypatch):
    from backend.common.accounts_store import LocalAccountsStore
    from backend.common.property import PropertyBusyError

    def always_lose(self, key, data, *, expect_tag):
        raise PreconditionFailed()

    monkeypatch.setattr(FileStore, "write", always_lose)
    with pytest.raises(PropertyBusyError):
        update_properties(LocalAccountsStore(root=accounts_root), lambda entries: None)


def test_busy_and_unavailable_stores_map_to_409_and_503(client, monkeypatch):
    from backend.common.conditional_store import StoreUnavailable
    from backend.common.property import PropertyBusyError
    from backend.routes import property as routes

    def busy(store, change):
        raise PropertyBusyError("busy")

    def down(store, change):
        raise StoreUnavailable("down")

    monkeypatch.setattr(routes, "update_properties", busy)
    assert client.post("/property", json=HOUSE).status_code == 409
    monkeypatch.setattr(routes, "update_properties", down)
    assert client.post("/property", json=HOUSE).status_code == 503

    def read_down(store):
        raise StoreUnavailable("down")

    monkeypatch.setattr(routes, "read_properties", read_down)
    assert client.get("/property").status_code == 503


def test_demo_visitor_sees_no_property(client, monkeypatch):
    from backend.routes import property as routes

    client.post("/property", json=HOUSE)
    monkeypatch.setattr(routes, "is_demo_request", lambda: True)
    assert client.get("/property").json() == {"properties": [], "writable": False}


def test_too_many_properties_is_a_409(client):
    sole = _house(owners=[{"owner": "alice", "percent": 100}], mortgages=[])
    for _ in range(50):
        assert client.post("/property", json=sole).status_code == 201
    assert client.post("/property", json=sole).status_code == 409


def test_changing_or_deleting_a_property_of_someone_you_cannot_access_is_403(client, monkeypatch):
    from backend.common.errors import PermissionDeniedError
    from backend.routes import property as routes

    stored = client.post("/property", json=_house(owners=[{"owner": "bob", "percent": 100}], mortgages=[])).json()

    def deny_bob(identity, owner, root=None):
        if owner == "bob":
            raise PermissionDeniedError("Forbidden", safe_detail="Forbidden")

    monkeypatch.setattr(routes, "ensure_owner_access", deny_bob)
    mine = _house(owners=[{"owner": "alice", "percent": 100}], mortgages=[])
    assert client.put(f"/property/{stored['id']}", json=mine).status_code == 403
    assert client.delete(f"/property/{stored['id']}").status_code == 403
