from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, Iterable

import boto3
import requests

from backend import config_module
from backend.common.feed_status import redacted_request_errors

cfg = getattr(config_module, "settings", config_module.config)
config = cfg

logger = logging.getLogger(__name__)

BASE_URL = "https://www.alphavantage.co/query"
TABLE_NAME = os.environ.get("QUOTES_TABLE", "Quotes")


def fetch_quote(symbol: str, api_key: str | None = None) -> Dict[str, Any]:
    """Fetch a single quote from Alpha Vantage."""
    if not cfg.alpha_vantage_enabled:
        raise RuntimeError("Alpha Vantage fetching disabled via config")
    key = api_key or cfg.alpha_vantage_key or "demo"
    params = {"function": "GLOBAL_QUOTE", "symbol": symbol, "apikey": key}
    with redacted_request_errors(key):
        resp = requests.get(BASE_URL, params=params, timeout=10)
        resp.raise_for_status()
    data = resp.json().get("Global Quote", {})
    price = data.get("05. price")
    volume = data.get("06. volume")
    timestamp = datetime.now(timezone.utc).isoformat()
    return {
        "symbol": symbol.upper(),
        "price": Decimal(str(price)) if price is not None else None,
        "volume": int(volume) if volume is not None else None,
        "time": timestamp,
    }


def save_quotes(items: Iterable[Dict[str, Any]], table_name: str = TABLE_NAME) -> None:
    """Save quotes to DynamoDB."""
    dynamodb = boto3.resource("dynamodb")
    table = dynamodb.Table(table_name)
    for item in items:
        clean = {k: v for k, v in item.items() if v is not None}
        table.put_item(Item=clean)


def lambda_handler(event: Dict[str, Any], _context: Any) -> Dict[str, Any]:
    """AWS Lambda entry point."""
    symbols = event.get("symbols") if isinstance(event, dict) else None
    if not symbols:
        symbols_env = os.environ.get("SYMBOLS", "")
        symbols = [s.strip() for s in symbols_env.split(",") if s.strip()]
    items = [fetch_quote(sym) for sym in symbols]
    save_quotes(items)
    return {"count": len(items)}


if __name__ == "__main__":  # pragma: no cover
    syms = os.environ.get("SYMBOLS", "IBM").split(",")
    quotes = [fetch_quote(s) for s in syms]
    save_quotes(quotes)
