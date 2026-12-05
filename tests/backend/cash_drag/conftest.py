"""Synthetic owner and fictional rates for the cash-drag tests (#11671)."""

import json
from datetime import date
from pathlib import Path
from typing import Any, Optional

import pytest

TODAY = date(2026, 12, 1)
OWNER = "sample"
SOURCE = "https://rates.example/"


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def rate(rate_id: str, pct: float, wrappers: list[str], **extra: Any) -> dict[str, Any]:
    return {
        "id": rate_id,
        "provider": "Example Bank",
        "product": rate_id,
        "rate_pct": pct,
        "rate_basis": "aer",
        "rate_type": "variable",
        "eligible_wrappers": wrappers,
        "access": "instant",
        "source_url": SOURCE + rate_id,
        "as_of": "2026-11-20",
        "example": True,
        **extra,
    }


class Household:
    """One fictional owner under a temporary data root."""

    def __init__(self, data_root: Path) -> None:
        self.data_root = data_root
        self.accounts_root = data_root / "accounts"
        self.owner_dir = self.accounts_root / OWNER
        write_json(self.owner_dir / "person.json", {"owner": OWNER})
        write_json(
            self.accounts_root / "providers.json",
            {"providers": [{"id": "example-pensions", "name": "Example Pensions"}]},
        )
        self.rates([rate("saver", 4.0, ["unwrapped"])])

    def account(
        self,
        stem: str,
        cash: float,
        *,
        account_type: Optional[str] = None,
        currency: str = "GBP",
        cash_ticker: str = "CASH.GBP",
        **metadata: Any,
    ) -> None:
        document = {
            "owner": OWNER,
            "account_type": account_type or stem.upper(),
            "currency": currency,
            "holdings": [{"ticker": cash_ticker, "units": cash, "cost_basis_gbp": cash}],
            **metadata,
        }
        write_json(self.owner_dir / f"{stem}.json", document)

    def rates(self, rates: list[dict[str, Any]], **extra: Any) -> None:
        write_json(self.data_root / "reference" / "cash_rates.json", {"rates": rates, **extra})


@pytest.fixture
def household(tmp_path: Path) -> Household:
    return Household(tmp_path / "data")
