"""One portfolio build serves the portfolio request and the forecast (#12122)."""

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common import portfolio_cache
from backend.common.account_models import PersonMetadata
from backend.common.ttl_cache import TTLCache


@pytest.fixture
def builds(monkeypatch):
    """Owners built, in order, with the page and forecast sharing one fake builder."""
    built: list[str] = []

    def fake_build(owner, accounts_root=None, *, root=None, pricing_date=None):
        built.append(owner)
        return {"owner": owner, "accounts": [{"account_type": "sipp", "value_estimate_gbp": 100}]}

    monkeypatch.setattr("backend.common.portfolio.build_owner_portfolio", fake_build)
    monkeypatch.setattr("backend.routes.pension.build_owner_portfolio", fake_build)
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1980-01-01"),
    )
    return built


def _forecast(client, owner):
    response = client.get("/pension/forecast", params={"owner": owner, "death_age": 90})
    assert response.status_code == 200, response.text
    return response.json()


def test_forecast_reuses_the_build_the_portfolio_request_made(builds):
    with TestClient(create_app()) as client:
        assert client.get("/portfolio/alice").status_code == 200
        assert _forecast(client, "alice")["pension_pot_gbp"] == 100
        assert _forecast(client, "alice")["pension_pot_gbp"] == 100
    assert builds == ["alice"]


def test_portfolio_request_always_reads_afresh(builds):
    with TestClient(create_app()) as client:
        client.get("/portfolio/alice")
        client.get("/portfolio/alice")
    assert builds == ["alice", "alice"]


def test_a_dated_valuation_is_not_kept_for_the_forecast(builds):
    with TestClient(create_app()) as client:
        assert client.get("/portfolio/alice", params={"as_of": "2026-01-02"}).status_code == 200
        _forecast(client, "alice")
    assert builds == ["alice", "alice"]


def test_each_owner_has_their_own_build(builds):
    with TestClient(create_app()) as client:
        client.get("/portfolio/alice")
        _forecast(client, "steve")
    assert builds == ["alice", "steve"]


def test_a_write_makes_the_forecast_build_again(builds):
    with TestClient(create_app()) as client:
        client.get("/portfolio/alice")
        portfolio_cache.invalidate_group_portfolios()
        _forecast(client, "alice")
    assert builds == ["alice", "alice"]


def test_another_caller_scope_does_not_get_the_build(monkeypatch):
    scope = ["first"]
    monkeypatch.setattr(portfolio_cache, "access_scope", lambda: scope[0])
    first = portfolio_cache.cached_owner_portfolio("alice", "root", lambda: {"seen_by": "first"})
    scope[0] = "second"
    second = portfolio_cache.cached_owner_portfolio("alice", "root", lambda: {"seen_by": "second"})
    assert (first, second) == ({"seen_by": "first"}, {"seen_by": "second"})


def test_ttl_cache_can_rebuild_over_a_stored_value():
    cache: TTLCache[dict] = TTLCache(60)
    cache.get_or_build(("k",), lambda: {"n": 1})
    assert cache.get_or_build(("k",), lambda: {"n": 2}, reuse_cached=False) == {"n": 2}
    assert cache.get_or_build(("k",), lambda: {"n": 3}) == {"n": 2}
