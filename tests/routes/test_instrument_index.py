"""``GET /instrument/`` for headline indices (``^FTSE``...), #11942."""

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.routes import instrument
from backend.routes.market import BENCHMARKS, INDEX_SYMBOLS, index_info


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(instrument.router)
    return TestClient(app)


def _get(symbol: str):
    return _client().get("/instrument/", params={"ticker": symbol, "format": "json"})


def _closes() -> pd.Series:
    return pd.Series([8000.0, 8100.5], index=pd.date_range("2026-01-05", periods=2, freq="D"))


def test_every_listed_index_has_detail():
    for symbol in [*INDEX_SYMBOLS.values(), *(b.symbol for b in BENCHMARKS)]:
        assert index_info(symbol) is not None, symbol


@pytest.mark.parametrize(
    ("symbol", "name", "currency"),
    [("^FTSE", "FTSE 100", "GBP"), ("^ftmc", "FTSE 250", "GBP"), ("^DJI", "Dow Jones", "USD")],
)
def test_index_history_is_returned_in_points(monkeypatch, symbol, name, currency):
    monkeypatch.setattr(instrument, "benchmark_closes", lambda *_: _closes())

    resp = _client().get("/instrument/", params={"ticker": symbol, "days": 30, "format": "json"})

    assert resp.status_code == 200
    body = resp.json()
    assert body["ticker"] == symbol.upper()
    assert body["name"] == name
    assert body["currency"] == body["base_currency"] == currency
    assert body["positions"] == []
    closes = [(row["date"], row["close"]) for row in body["prices"]]
    assert closes == [("2026-01-05", 8000.0), ("2026-01-06", 8100.5)]


def test_index_history_renders_as_html(monkeypatch):
    monkeypatch.setattr(instrument, "benchmark_closes", lambda *_: _closes())

    resp = _client().get("/instrument/", params={"ticker": "^FTSE"})

    assert resp.status_code == 200
    assert "8100.5" in resp.text


def test_all_history_html_labels_the_span_of_the_closes(monkeypatch):
    monkeypatch.setattr(instrument, "benchmark_closes", lambda *_: _closes())
    seen = {}
    monkeypatch.setattr(instrument, "_render_html", lambda **kwargs: seen.update(kwargs) or "")

    assert _client().get("/instrument/", params={"ticker": "^FTSE", "days": 0}).status_code == 200
    assert seen["window_days"] == 2


def test_unlisted_index_symbol_is_never_downloaded(monkeypatch):
    def fail(*_args):
        raise AssertionError("must not fetch an unlisted symbol")

    monkeypatch.setattr(instrument, "benchmark_closes", fail)

    assert _get("^VIX").status_code == 404


def test_index_without_closes_is_not_found(monkeypatch):
    monkeypatch.setattr(instrument, "benchmark_closes", lambda *_: pd.Series(dtype=float))

    assert _get("^FTSE").status_code == 404
