"""Mortgage balance projection: amortisation, interest-only, overpayments, shares and the route (#11787).

Made-up numbers only.
"""

import json
from datetime import date

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common.mortgage import (
    balance_after_months,
    balance_at_year_end,
    projected_balances,
    term_months,
)
from backend.common.property import Mortgage, Property
from backend.config import config

BASE = {
    "lender": "Example Bank",
    "balance_gbp": 100000,
    "balance_date": "2026-01-01",
    "interest_rate_pct": 5,
    "rate_type": "fixed",
    "remaining_months": 120,
    "repayment_type": "repayment",
    "monthly_payment_gbp": 1000,
    "liable": [{"owner": "alice", "percent": 100}],
}


def _m(**changes):
    return Mortgage.model_validate({**BASE, **changes})


def test_twelve_months_of_a_repayment_loan_matches_a_hand_calculation():
    # Interest is rounded to the penny each month, then the payment comes off.
    assert balance_after_months(_m(), 12) == 92837.34


def test_zero_months_is_the_recorded_balance():
    assert balance_after_months(_m(), 0) == 100000.0


def test_overpayment_lowers_the_balance_faster():
    assert balance_after_months(_m(overpayment_monthly_gbp=200), 12) < balance_after_months(_m(), 12) - 2400


def test_zero_rate_is_straight_line():
    loan = _m(interest_rate_pct=0, monthly_payment_gbp=500, remaining_months=200)
    assert balance_after_months(loan, 10) == 95000.0


def test_balance_is_never_below_zero_when_paid_off_early():
    loan = _m(monthly_payment_gbp=20000, remaining_months=120)
    assert balance_after_months(loan, 6) == 0.0


def test_term_end_forces_zero_even_if_payments_fall_short():
    loan = _m(monthly_payment_gbp=100, remaining_months=24)
    assert balance_after_months(loan, 23) > 0
    assert balance_after_months(loan, 24) == 0.0
    assert balance_after_months(loan, 400) == 0.0


def test_interest_only_stays_flat_then_clears_at_the_end_date():
    loan = _m(repayment_type="interest_only", monthly_payment_gbp=416.67, remaining_months=60)
    assert balance_after_months(loan, 1) == 100000.0
    assert balance_after_months(loan, 59) == 100000.0
    assert balance_after_months(loan, 60) == 0.0


def test_interest_only_overpayment_reduces_the_balance():
    loan = _m(repayment_type="interest_only", overpayment_monthly_gbp=100, remaining_months=60)
    assert balance_after_months(loan, 10) == 99000.0


def test_term_end_date_counts_months_from_the_balance_date():
    loan = _m(remaining_months=None, term_end_date="2028-03-15")
    assert term_months(loan) == 26


def test_year_end_balances():
    loan = _m()
    # 1 Jan 2026 -> 31 Dec 2026 is 11 monthly steps after the month of the balance date.
    assert balance_at_year_end(loan, 2026) == balance_after_months(loan, 11)
    assert balance_at_year_end(loan, 2027) == balance_after_months(loan, 23)
    assert balance_at_year_end(loan, 2040) == 0.0
    # A balance dated after the year-end has not been paid down yet.
    assert balance_at_year_end(_m(balance_date="2027-06-01"), 2026) == 100000.0


def _house(*mortgages, owners=None):
    return Property.model_validate(
        {
            "name": "Example House",
            "value_gbp": 300000,
            "value_date": "2026-01-01",
            "owners": owners or [{"owner": "alice", "percent": 100}],
            "mortgages": list(mortgages),
        }
    )


def test_projection_weights_by_liability_share_and_sums_scope():
    shared = {**BASE, "liable": [{"owner": "alice", "percent": 60}, {"owner": "bob", "percent": 40}]}
    house = _house(shared)
    full = balance_at_year_end(Mortgage.model_validate(shared), 2027)
    assert projected_balances([house], ["alice"], 2027, 2027)[2027] == pytest.approx(full * 0.6, abs=0.01)
    assert projected_balances([house], ["BOB"], 2027, 2027)[2027] == pytest.approx(full * 0.4, abs=0.01)
    # Both together, even if one is named twice, is the whole loan and never more.
    assert projected_balances([house], ["alice", "bob", "Bob"], 2027, 2027)[2027] == pytest.approx(full, abs=0.01)
    assert projected_balances([house], ["carol"], 2027, 2027)[2027] == 0.0


def test_projection_adds_up_several_mortgages():
    house = _house(BASE, {**BASE, "lender": "Other Bank", "balance_gbp": 50000, "monthly_payment_gbp": 500})
    one = balance_at_year_end(_m(), 2030) + balance_at_year_end(_m(balance_gbp=50000, monthly_payment_gbp=500), 2030)
    assert projected_balances([house], ["alice"], 2030, 2030)[2030] == pytest.approx(one, abs=0.01)


# ---- route -----------------------------------------------------------------------


@pytest.fixture
def client(tmp_path, monkeypatch):
    root = tmp_path / "accounts"
    for owner in ("alice", "bob", "carol"):
        (root / owner).mkdir(parents=True)
        (root / owner / "person.json").write_text(json.dumps({"owner": owner, "holdings": [], "viewers": []}))
    monkeypatch.setattr(config, "accounts_root", root)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    return TestClient(create_app())


def _add_house(client, **changes):
    body = {
        "name": "Example House",
        "value_gbp": 300000,
        "value_date": "2026-01-01",
        "owners": [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}],
        "mortgages": [
            {**BASE, "liable": [{"owner": "alice", "percent": 50}, {"owner": "bob", "percent": 50}]},
        ],
        **changes,
    }
    assert client.post("/property", json=body).status_code == 201


def test_route_returns_a_series_only_for_owners_with_a_mortgage(client):
    _add_house(client)
    this_year = date.today().year
    alice = client.get("/property/mortgage-projection", params={"owner": "alice", "through_year": this_year + 2}).json()
    both = client.get(
        "/property/mortgage-projection", params={"owner": ["alice", "bob"], "through_year": this_year + 2}
    ).json()
    carol = client.get("/property/mortgage-projection", params={"owner": "carol"}).json()

    assert [p["year"] for p in alice["series"]] == [this_year, this_year + 1, this_year + 2]
    assert both["series"][0]["balance_gbp"] == pytest.approx(alice["series"][0]["balance_gbp"] * 2, abs=0.02)
    assert alice["mortgage_count"] == 1
    assert alice["rates"] == [{"lender": "Example Bank", "rate_pct": 5.0, "rate_type": "fixed"}]
    assert alice["oldest_balance_date"] == "2026-01-01"
    assert carol["series"] == [] and carol["mortgage_count"] == 0


def test_route_with_no_property_is_empty(client):
    assert client.get("/property/mortgage-projection", params={"owner": "alice"}).json()["series"] == []


def test_route_rejects_unknown_owner_and_silly_horizon(client):
    assert client.get("/property/mortgage-projection", params={"owner": "nobody"}).status_code == 404
    assert (
        client.get("/property/mortgage-projection", params={"owner": "alice", "through_year": 2199}).status_code == 422
    )
    assert client.get("/property/mortgage-projection").status_code == 400


def test_route_defaults_to_forty_years_ahead(client):
    _add_house(client)
    series = client.get("/property/mortgage-projection", params={"owner": "alice"}).json()["series"]
    assert len(series) == 41 and series[0]["year"] == date.today().year


def test_demo_visitors_get_no_projection(client, monkeypatch):
    # Property is the household's private record, so a demo visitor sees none of it.
    from backend.routes import property as routes

    _add_house(client)
    monkeypatch.setattr(routes, "is_demo_request", lambda: True)
    assert client.get("/property/mortgage-projection", params={"owner": "alice"}).json()["series"] == []
