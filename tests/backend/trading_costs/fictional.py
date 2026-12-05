"""Clearly fictional tariffs and ledger rows. None of these figures describes a real platform."""

from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional

from backend.trading_costs.tariffs import TariffBook, parse_book
from backend.trading_costs.trades import Account


def entry(tariff_id: str, **overrides: Any) -> Dict[str, Any]:
    flat = [{"min_prior_month_deals": 0, "fee_gbp": 10}]
    base: Dict[str, Any] = {
        "id": tariff_id,
        "platform_id": "acme",
        "platform": "Fictional Acme",
        "account_types": ["ISA", "SIPP", "GIA"],
        "effective_from": "2020-01-01",
        "effective_to": None,
        "dealing": {"fund": [{"min_prior_month_deals": 0, "fee_gbp": 1}], "uk": flat, "us": flat, "other": flat},
        "fx": {"bands": [{"up_to_gbp": 1000, "rate_pct": 2.0}, {"up_to_gbp": None, "rate_pct": 1.0}]},
        "platform_fee": {
            "basis": "per_account",
            "fund_bands": [{"up_to_gbp": 1000, "rate_pct": 1.0}, {"up_to_gbp": None, "rate_pct": 0.5}],
            "exchange_traded": {"rate_pct": 1.0, "annual_cap_gbp": 25},
        },
        "source_url": "https://example.invalid/fictional-tariff",
        "as_of": "2025-06-01",
        "verified_by": "fictional",
    }
    return {**base, **overrides}


def book(*entries: Mapping[str, Any]) -> TariffBook:
    return parse_book({"tariffs": list(entries) or [entry("acme-1")], "stale_after_days": 100}, "test")


RECORDS: Dict[str, Dict[str, Any]] = {
    "SHARE.L": {"instrumentType": "Equity", "currency": "GBP"},
    "YANK.N": {"instrumentType": "Equity", "currency": "USD"},
    "FUND.L": {"instrumentType": "OEIC", "currency": "GBP"},
    "MYSTERY.L": {"assetClass": "equity"},
}


def lookup(ticker: str):
    return ticker, RECORDS.get(ticker, {})


def accounts(provider: Optional[str] = "Fictional Acme") -> Dict[str, Account]:
    return {"isa": Account("isa", "ISA", "GBP", "ISA", provider)}


def row(day: str, ticker: str = "SHARE.L", tx_type: str = "BUY", **extra: Any) -> Dict[str, Any]:
    return {"account": "isa", "date": day, "ticker": ticker, "type": tx_type, "units": 10, "price_gbp": 100, **extra}


def rows(*items: Mapping[str, Any]) -> List[Dict[str, Any]]:
    return [dict(item) for item in items]
