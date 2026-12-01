"""price_raw_holdings prices only the selected holdings, cache-only (#11485)."""

from backend.common import portfolio
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY
from backend.timeseries.cache import is_cache_only


def test_prices_only_kept_holdings_from_cache(monkeypatch):
    seen = []

    def enrich(h, today, price_cache, *args, **kwargs):
        seen.append((h["ticker"], is_cache_only()))
        return {**h, "ticker": h["ticker"].upper(), "market_value_gbp": 10.0}

    monkeypatch.setattr(portfolio, "enrich_holding", enrich)
    for name in ("fill_missing_costs", "add_total_returns", "load_approvals", "count_trades_in_month"):
        monkeypatch.setattr(portfolio, name, lambda *a, **k: (_ for _ in ()).throw(AssertionError(name)))
    raw = {
        "owner": "alice",
        "accounts": [
            "malformed",
            {"account_type": " ISA ", "holdings": [{"ticker": "ukeq.l"}, {"ticker": "WRLD.L"}, None, {}]},
            {ACCOUNT_STEM_KEY: "sipp", "holdings": [{"ticker": "GSK.L"}]},
            {ACCOUNT_STEM_KEY: "gia", "holdings": [{"ticker": "WRLD.L"}]},
        ],
    }

    out = portfolio.price_raw_holdings(raw, lambda t: t in {"UKEQ.L", "GSK.L"})

    assert seen == [("ukeq.l", True), ("GSK.L", True)]
    assert out == {
        "owner": "alice",
        "accounts": [
            {"account_type": "ISA", "holdings": [{"ticker": "UKEQ.L", "market_value_gbp": 10.0}]},
            {"account_type": "SIPP", "holdings": [{"ticker": "GSK.L", "market_value_gbp": 10.0}]},
        ],
    }
    assert not is_cache_only()


def test_matches_build_owner_portfolio_for_kept_holdings(monkeypatch):
    """Same accounts, holdings and values as the full builder for what ``keep`` selects (#11485)."""
    from types import SimpleNamespace

    from backend.common import look_through
    from backend.common.account_models import AccountRecord, OwnerSummaryRecord

    files = {
        "isa": {
            "account_type": "ISA",
            "holdings": [{"ticker": "UKEQ.L", "units": 3}, {"ticker": "WRLD.L", "units": 1}],
        },
        "sipp": {"holdings": [{"ticker": "bp.", "units": 2}]},
        "gia": {"account_type": "GIA", "holdings": [{"ticker": "WRLD.L", "units": 5}]},
    }

    def enrich(h, today, price_cache, *args, **kwargs):
        ticker = portfolio.canonical_ticker(h["ticker"])
        return {**h, "ticker": ticker, "market_value_gbp": float(h["units"]) * len(ticker)}

    monkeypatch.setattr(portfolio, "enrich_holding", enrich)
    monkeypatch.setattr(
        portfolio, "_owner_plots", lambda root: [OwnerSummaryRecord(owner="alice", accounts=list(files))]
    )
    monkeypatch.setattr(portfolio, "load_account_record", lambda o, a, r=None: AccountRecord(**files[a]))
    monkeypatch.setattr(portfolio, "count_trades_in_month", lambda *a, **k: 0)
    monkeypatch.setattr(portfolio, "load_user_config", lambda *a, **k: SimpleNamespace(max_trades_per_month=0))
    monkeypatch.setattr(portfolio, "load_approvals", lambda *a, **k: {})
    monkeypatch.setattr(portfolio, "fill_missing_costs", lambda *a, **k: None)
    monkeypatch.setattr(portfolio, "add_total_returns", lambda *a, **k: None)
    raw = {"owner": "alice", "accounts": [{**doc, ACCOUNT_STEM_KEY: stem} for stem, doc in files.items()]}
    keep = {"UKEQ.L", "BP.L"}.__contains__

    full = portfolio.build_owner_portfolio("alice")
    slim = portfolio.price_raw_holdings(raw, keep)

    expected = [
        {"account_type": a["account_type"], "holdings": [h for h in a["holdings"] if keep(h["ticker"])]}
        for a in full["accounts"]
        if any(keep(h["ticker"]) for h in a["holdings"])
    ]
    assert slim["accounts"] == expected
    monkeypatch.setattr(look_through, "_fund_match", lambda *a: None)
    assert look_through.indirect_exposure(slim, "BP.L") == look_through.indirect_exposure(full, "BP.L")
