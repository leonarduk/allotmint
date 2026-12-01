"""GET /instrument/allocation (#9974)."""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.routes import instrument


def _client():
    app = FastAPI()
    app.include_router(instrument.router)
    return TestClient(app)


def test_allocation_route_returns_instrument_breakdown(monkeypatch):
    seen = []
    monkeypatch.setattr(
        instrument.look_through,
        "instrument_allocation",
        lambda ticker: seen.append(ticker) or {"ticker": ticker, "kind": "security"},
    )

    resp = _client().get("/instrument/allocation", params={"ticker": " minv.l "})

    assert resp.status_code == 200
    assert resp.json() == {"ticker": "MINV.L", "kind": "security"}
    assert seen == ["MINV.L"]


def test_allocation_route_rejects_malformed_ticker():
    assert _client().get("/instrument/allocation", params={"ticker": ".L"}).status_code == 400


def test_indirect_exposure_route_combines_visible_owners(monkeypatch):
    portfolios = {"alice": {"accounts": []}, "bob": {"accounts": []}}
    monkeypatch.setattr(
        instrument,
        "list_portfolios",
        lambda current_user=None: [
            {"owner": "alice", "accounts": [{"holdings": [{"ticker": "UKEQ.L"}]}]},
            {"owner": "bob", "accounts": [{"holdings": [{"ticker": "GSK.L"}]}]},
            {"owner": "carol", "accounts": [{"holdings": [{"ticker": "WRLD.L"}]}]},
        ],
    )
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: ("GB00BN7SWP63", {"GSK"}))
    monkeypatch.setattr(instrument.look_through, "fund_holds_instrument", lambda f, t, i=None: f == "UKEQ.L")
    monkeypatch.setattr(instrument, "price_raw_holdings", lambda raw, keep: portfolios[raw["owner"]])
    exposures = {
        "alice": {"direct_value_gbp": 0.0, "funds": [{"fund_ticker": "UKEQ.L", "exposure_gbp": 40.0}]},
        "bob": {"direct_value_gbp": 100.0, "funds": []},
    }
    monkeypatch.setattr(
        instrument.look_through,
        "indirect_exposure",
        lambda pf, tkr: exposures["alice" if pf is portfolios["alice"] else "bob"],
    )

    resp = _client().get("/instrument/indirect-exposure", params={"ticker": "gsk.l"})

    assert resp.status_code == 200
    assert resp.json() == {
        "ticker": "GSK.L",
        "direct_value_gbp": 100.0,
        "indirect_value_gbp": 40.0,
        "total_value_gbp": 140.0,
        "funds": [{"owner": "alice", "fund_ticker": "UKEQ.L", "exposure_gbp": 40.0}],
    }


def test_indirect_exposure_route_filters_owner_and_rejects_bad_ticker(monkeypatch):
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: ("GB00BN7SWP63", {"GSK"}))
    monkeypatch.setattr(
        instrument,
        "list_portfolios",
        lambda current_user=None: [{"owner": "bob", "accounts": [{"holdings": [{"ticker": "GSK.L"}]}]}],
    )
    body = _client().get("/instrument/indirect-exposure", params={"ticker": "GSK.L", "owner": "alice"}).json()
    assert body["funds"] == []
    assert body["total_value_gbp"] == 0.0
    assert _client().get("/instrument/indirect-exposure", params={"ticker": ".L"}).status_code == 400


def test_indirect_exposure_route_skips_an_owner_whose_portfolio_fails(monkeypatch):
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: ("GB00BN7SWP63", {"GSK"}))
    monkeypatch.setattr(
        instrument,
        "list_portfolios",
        lambda current_user=None: [
            {"owner": "alice", "accounts": [{"holdings": [{"ticker": "GSK.L"}]}]},
            {"owner": "bob", "accounts": [{"holdings": [{"ticker": "GSK.L"}]}]},
        ],
    )

    def build(raw, keep):
        if raw["owner"] == "alice":
            raise ValueError("bad account file")
        return {"accounts": []}

    monkeypatch.setattr(instrument, "price_raw_holdings", build)
    monkeypatch.setattr(
        instrument.look_through, "indirect_exposure", lambda pf, tkr: {"direct_value_gbp": 100.0, "funds": []}
    )

    resp = _client().get("/instrument/indirect-exposure", params={"ticker": "GSK.L"})

    assert resp.status_code == 200
    assert resp.json()["direct_value_gbp"] == 100.0


def test_indirect_exposure_route_passes_caller_identity_to_owner_listing(monkeypatch):
    seen = []
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: ("GB00BN7SWP63", {"GSK"}))
    monkeypatch.setattr(instrument, "list_portfolios", lambda current_user=None: seen.append(current_user) or [])
    app = FastAPI()
    app.include_router(instrument.router)
    app.dependency_overrides[instrument.get_optional_owner_check_identity] = lambda: "alice@example.com"

    resp = TestClient(app).get("/instrument/indirect-exposure", params={"ticker": "GSK.L"})

    assert resp.status_code == 200
    assert seen == ["alice@example.com"]


def test_indirect_exposure_route_ignores_malformed_raw_entries(monkeypatch):
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: ("GB00BN7SWP63", {"GSK"}))
    monkeypatch.setattr(
        instrument,
        "list_portfolios",
        lambda current_user=None: [
            {"owner": "bob", "accounts": ["bad", {"holdings": [None, {"ticker": "GSK.L"}]}]},
        ],
    )
    monkeypatch.setattr(instrument, "price_raw_holdings", lambda raw, keep: {"accounts": []})
    monkeypatch.setattr(
        instrument.look_through, "indirect_exposure", lambda pf, tkr: {"direct_value_gbp": 10.0, "funds": []}
    )

    resp = _client().get("/instrument/indirect-exposure", params={"ticker": "GSK.L"})

    assert resp.status_code == 200
    assert resp.json()["direct_value_gbp"] == 10.0


def test_indirect_exposure_route_owner_filter_keeps_only_that_owner(monkeypatch):
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: ("GB00BN7SWP63", {"GSK"}))
    monkeypatch.setattr(
        instrument,
        "list_portfolios",
        lambda current_user=None: [
            {"owner": "alice", "accounts": [{"holdings": [{"ticker": "GSK.L"}]}]},
            {"owner": "bob", "accounts": [{"holdings": [{"ticker": "GSK.L"}]}]},
        ],
    )
    built = []
    monkeypatch.setattr(
        instrument, "price_raw_holdings", lambda raw, keep: built.append(raw["owner"]) or {"owner": raw["owner"]}
    )
    monkeypatch.setattr(
        instrument.look_through,
        "indirect_exposure",
        lambda pf, tkr: {"direct_value_gbp": 5.0, "funds": [{"fund_ticker": "UKEQ.L", "exposure_gbp": 1.0}]},
    )

    body = _client().get("/instrument/indirect-exposure", params={"ticker": "GSK.L", "owner": "bob"}).json()

    assert built == ["bob"]
    assert [r["owner"] for r in body["funds"]] == ["bob"]
    assert body["total_value_gbp"] == 6.0


def test_indirect_exposure_route_prices_only_exposed_holdings_without_building_portfolios(monkeypatch):
    """The route must not build whole owner portfolios (#11485): it ran past the 30s client timeout."""
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: ("GB00BN7SWP63", {"GSK"}))
    checked = []

    def holds(fund, tkr, identity=None):
        checked.append(fund)
        return fund == "UKEQ.L"

    monkeypatch.setattr(instrument.look_through, "fund_holds_instrument", holds)
    monkeypatch.setattr(
        instrument,
        "list_portfolios",
        lambda current_user=None: [
            {"owner": "alice", "accounts": [{"holdings": [{"ticker": "UKEQ.L"}, {"ticker": "WRLD.L"}]}]},
            {"owner": "bob", "accounts": [{"holdings": [{"ticker": "UKEQ.L"}, {"ticker": "GSK.L"}]}]},
        ],
    )

    def no_full_build(*_args, **_kwargs):
        raise AssertionError("build_owner_portfolio must not be called")

    monkeypatch.setattr(instrument, "build_owner_portfolio", no_full_build)
    kept = {}

    def price(raw, keep):
        kept[raw["owner"]] = sorted(h["ticker"] for a in raw["accounts"] for h in a["holdings"] if keep(h["ticker"]))
        return {"accounts": []}

    monkeypatch.setattr(instrument, "price_raw_holdings", price)
    monkeypatch.setattr(
        instrument.look_through, "indirect_exposure", lambda pf, tkr: {"direct_value_gbp": 0.0, "funds": []}
    )

    resp = _client().get("/instrument/indirect-exposure", params={"ticker": "GSK.L"})

    assert resp.status_code == 200
    assert kept == {"alice": ["UKEQ.L"], "bob": ["GSK.L", "UKEQ.L"]}
    # Each fund's look-through block is matched once per request, not per owner.
    assert sorted(checked) == ["UKEQ.L", "WRLD.L"]


def test_indirect_exposure_route_matches_padded_raw_tickers_canonically(monkeypatch):
    """A padded EPIC (``BP.``) is pre-filtered as ``BP.L``, the key pricing uses (#11485)."""
    monkeypatch.setattr(instrument.look_through, "instrument_identity", lambda t: (None, {"BP"}))
    monkeypatch.setattr(
        instrument,
        "list_portfolios",
        lambda current_user=None: [{"owner": "alice", "accounts": [{"holdings": [{"ticker": "bp."}]}]}],
    )
    priced = []
    monkeypatch.setattr(
        instrument, "price_raw_holdings", lambda raw, keep: priced.append(keep("BP.L")) or {"accounts": []}
    )
    monkeypatch.setattr(
        instrument.look_through, "indirect_exposure", lambda pf, tkr: {"direct_value_gbp": 0.0, "funds": []}
    )

    resp = _client().get("/instrument/indirect-exposure", params={"ticker": "BP.L"})

    assert resp.status_code == 200
    assert priced == [True]
