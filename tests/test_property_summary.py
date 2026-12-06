"""Property summary for the group page's "Include property" figure (#11788). Made-up numbers only."""

import json

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common.property import Property, summarise_property
from backend.config import config


def _prop(value=400000, owners=None, mortgages=None, value_date="2026-11-01"):
    return Property.model_validate(
        {
            "name": "Example House",
            "value_gbp": value,
            "value_date": value_date,
            "owners": owners or [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}],
            "mortgages": mortgages or [],
        }
    )


def _mortgage(balance=150000, liable=None, date="2026-10-01"):
    return {
        "lender": "Example Bank",
        "balance_gbp": balance,
        "balance_date": date,
        "interest_rate_pct": 4.5,
        "rate_type": "variable",
        "remaining_months": 240,
        "repayment_type": "repayment",
        "monthly_payment_gbp": 900,
        "liable": liable or [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}],
    }


def test_whole_household_gets_full_value_less_mortgage():
    out = summarise_property([_prop(mortgages=[_mortgage()])], ["alice", "bob"])
    assert (out["value_gbp"], out["mortgage_gbp"], out["net_gbp"]) == (400000, 150000, 250000)
    assert out["oldest_date"] == "2026-10-01"
    line = out["properties"][0]
    assert line["ownership_pct"] == 100 and line["mortgage_date"] == "2026-10-01"


def test_one_owner_gets_their_share_of_value_and_of_liability():
    owners = [{"owner": "alice", "percent": 70}, {"owner": "bob", "percent": 30}]
    liable = [{"owner": "alice", "percent": 25}, {"owner": "bob", "percent": 75}]
    out = summarise_property([_prop(owners=owners, mortgages=[_mortgage(liable=liable)])], ["Alice"])
    assert out["value_gbp"] == 280000
    assert out["mortgage_gbp"] == 37500
    assert out["net_gbp"] == 242500


def test_mortgage_larger_than_value_is_negative_not_hidden():
    out = summarise_property([_prop(value=100000, mortgages=[_mortgage(balance=130000)])], ["alice", "bob"])
    assert out["net_gbp"] == -30000


def test_owner_outside_the_property_gets_nothing():
    out = summarise_property([_prop(mortgages=[_mortgage()])], ["carol"])
    assert out["properties"] == [] and out["net_gbp"] == 0 and out["oldest_date"] is None


def test_liable_without_owning_still_counts_the_mortgage():
    prop = _prop(
        owners=[{"owner": "alice", "percent": 100}],
        mortgages=[_mortgage(liable=[{"owner": "bob", "percent": 100}])],
    )
    out = summarise_property([prop], ["bob"])
    assert (out["value_gbp"], out["mortgage_gbp"], out["net_gbp"]) == (0, 150000, -150000)


def test_totals_add_across_properties_and_a_house_without_mortgage():
    out = summarise_property(
        [_prop(mortgages=[_mortgage()]), _prop(value=200000, owners=[{"owner": "alice", "percent": 100}])],
        ["alice", "bob"],
    )
    assert (out["value_gbp"], out["mortgage_gbp"], out["net_gbp"]) == (600000, 150000, 450000)
    assert out["oldest_date"] == "2026-10-01"


@pytest.fixture
def client(tmp_path, monkeypatch):
    root = tmp_path / "accounts"
    for owner in ("alice", "bob"):
        (root / owner).mkdir(parents=True)
        (root / owner / "person.json").write_text(json.dumps({"owner": owner, "holdings": [], "viewers": []}))
    monkeypatch.setattr(config, "accounts_root", root)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    return TestClient(create_app())


def test_route_summarises_for_the_owners_asked_about(client):
    body = _prop(mortgages=[_mortgage()]).model_dump(mode="json")
    assert client.post("/property", json=body).status_code == 201

    both = client.get("/property/summary", params={"owner": ["alice", "bob"]}).json()
    alice = client.get("/property/summary", params={"owner": "alice"}).json()
    assert both["net_gbp"] == 250000
    assert alice["net_gbp"] == 125000
    assert alice["properties"][0]["name"] == "Example House"


def test_route_with_nothing_recorded_or_an_unknown_owner(client):
    assert client.get("/property/summary", params={"owner": "alice"}).json()["properties"] == []
    assert client.get("/property/summary", params={"owner": "nobody"}).status_code == 404


def test_several_mortgages_report_the_oldest_balance_date():
    prop = _prop(mortgages=[_mortgage(date="2026-10-01"), _mortgage(balance=1000, date="2024-02-01")])
    line = summarise_property([prop], ["alice", "bob"])["properties"][0]
    assert line["mortgage_gbp"] == 151000
    assert line["mortgage_date"] == "2024-02-01"


def test_route_leaves_out_a_property_the_caller_may_not_access(client, monkeypatch):
    from backend.common.errors import PermissionDeniedError
    from backend.routes import property as routes

    client.post("/property", json=_prop(mortgages=[_mortgage()]).model_dump(mode="json"))

    def deny_bob(identity, owner, root=None):
        if owner == "bob":
            raise PermissionDeniedError("Forbidden", safe_detail="Forbidden")

    monkeypatch.setattr(routes, "ensure_owner_access", deny_bob)
    assert client.get("/property/summary", params={"owner": "alice"}).json()["properties"] == []
