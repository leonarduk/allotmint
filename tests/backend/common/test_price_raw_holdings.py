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
