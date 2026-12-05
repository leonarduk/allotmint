"""Copy the synthetic trading-cost demo data root somewhere disposable and price it (#11670).

    python scripts/seed_trading_costs_demo.py <new directory>

Then start the backend with ``DATA_ROOT`` set to that directory. The prices are
invented and dated up to today so the holdings can be valued from the cache.
"""

from __future__ import annotations

import json
import shutil
import sys
from datetime import date
from pathlib import Path

import pandas as pd

SOURCE = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "trading_costs_demo"
DAYS_OF_PRICES = 30


def write_prices(target: Path, today: date) -> int:
    """One flat invented price series per demo instrument, in the timeseries cache layout."""
    prices = json.loads((target / "prices" / "latest_prices.json").read_text(encoding="utf-8"))
    cache = target / "timeseries" / "meta"
    cache.mkdir(parents=True, exist_ok=True)
    days = pd.bdate_range(end=today, periods=DAYS_OF_PRICES)
    for ticker, price in prices.items():
        symbol, exchange = ticker.split(".", 1)
        frame = pd.DataFrame({"Date": days, "Ticker": ticker, "Source": "synthetic", "Volume": 0})
        for column in ("Open", "High", "Low", "Close"):
            frame[column] = float(price)
        frame.to_parquet(cache / f"{symbol}_{exchange}.parquet", index=False)
    return len(prices)


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    target = Path(argv[0]).resolve()
    if target.exists():
        print(f"{target} already exists; choose a new directory", file=sys.stderr)
        return 1
    shutil.copytree(SOURCE, target)
    print(f"Priced {write_prices(target, date.today())} synthetic instruments in {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
