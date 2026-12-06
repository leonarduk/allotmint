"""``get_effective_cost_basis_gbp(..., trace=[...])`` (leonarduk/allotmint-pro#217).

allotmint-pro's ``get_cost_basis`` tool probes for the ``trace`` keyword by signature and
returns the entries as its ``backend_steps``, so the entry shape and the "no behaviour
change" guarantee are both pinned here.
"""

from __future__ import annotations

import copy
import inspect
import json

import pytest

from backend.common import holding_utils, instrument_api
from backend.common.constants import ACQUIRED_DATE, COST_BASIS_GBP, TICKER, UNITS


@pytest.fixture(autouse=True)
def _offline(monkeypatch):
    monkeypatch.setattr(instrument_api, "_resolve_full_ticker", lambda full, cache: (full.split(".")[0], "L"))
    monkeypatch.setattr(holding_utils, "get_scaling_override", lambda *args, **kwargs: 1.0)
    monkeypatch.setattr(holding_utils, "_derived_cost_basis_close_px", lambda *args: None)


def _run(holding, cache=None, price_hint=None):
    """``(result, trace, holding after)``, asserting the call without ``trace`` behaves identically."""
    cache = cache or {}
    untraced = copy.deepcopy(holding)
    expected = holding_utils.get_effective_cost_basis_gbp(untraced, cache, price_hint=price_hint)
    trace: list = []
    result = holding_utils.get_effective_cost_basis_gbp(holding, cache, price_hint=price_hint, trace=trace)
    assert result == expected and holding == untraced
    json.dumps(trace)  # entries must be JSON-friendly for the MCP tool
    return result, trace, holding


def _steps(trace):
    return [entry["step"] for entry in trace]


def test_signature_exposes_trace_keyword_defaulting_to_none():
    param = inspect.signature(holding_utils.get_effective_cost_basis_gbp).parameters["trace"]
    assert param.default is None


def test_no_units():
    result, trace, _ = _run({TICKER: "AAA.L", UNITS: 0, COST_BASIS_GBP: 10})
    assert result == 0.0 and trace == [{"step": "no_units", "units": 0.0}]


def test_booked_cost_unscaled():
    result, trace, _ = _run({TICKER: "AAA.L", UNITS: 10, COST_BASIS_GBP: 123.45})
    assert result == 123.45
    assert trace[0] == {"step": "instrument", "ticker": "AAA.L", "symbol": "AAA", "exchange": "L", "resolved": True}
    assert trace[1] == {
        "step": "booked",
        "booked_gbp": 123.45,
        "scale": 1.0,
        "scaled_gbp": None,
        "price_hint": None,
        "expected_gbp": None,
        "scaled": False,
        "cost_basis_gbp": 123.45,
    }
    assert len(trace) == 2


@pytest.mark.parametrize(
    "price_hint, expected, scaled",
    [
        (None, 61.73, True),  # an override with no hint is applied outright
        (6.0, 61.73, True),  # 10 * 6.0 = 60 is closer to the scaled figure
        (12.0, 123.45, False),  # 10 * 12.0 = 120 is closer to the stored figure
    ],
)
def test_booked_cost_with_scaling_override(monkeypatch, price_hint, expected, scaled):
    monkeypatch.setattr(holding_utils, "get_scaling_override", lambda *args, **kwargs: 0.5)
    result, trace, holding = _run({TICKER: "AAA.L", UNITS: 10, COST_BASIS_GBP: 123.45}, price_hint=price_hint)
    assert result == expected == holding[COST_BASIS_GBP]
    [booked] = [e for e in trace if e["step"] == "booked"]
    assert (booked["scaled_gbp"], booked["scaled"], booked["cost_basis_gbp"]) == (61.73, scaled, expected)
    assert booked["expected_gbp"] == (None if price_hint is None else round(10 * price_hint, 2))


def test_derived_from_acquisition_close(monkeypatch):
    monkeypatch.setattr(holding_utils, "_derived_cost_basis_close_px", lambda *args: 2.0)
    result, trace, _ = _run({TICKER: "BBB.L", UNITS: 10, ACQUIRED_DATE: "2024-01-01"})
    assert result == 20.0
    assert _steps(trace) == ["instrument", "acquisition_close", "derived"]
    assert trace[1] == {"step": "acquisition_close", "acquired_date": "2024-01-01", "close_px": 2.0}
    assert trace[2] == {
        "step": "derived",
        "method": "acquisition_close",
        "unit_price": 2.0,
        "units": 10.0,
        "cost_basis_gbp": 20.0,
    }


def test_derived_from_cached_price():
    result, trace, _ = _run({TICKER: "CCC.L", UNITS: 3, ACQUIRED_DATE: "2024-01-01"}, cache={"CCC.L": 5.0})
    assert result == 15.0
    assert _steps(trace) == ["instrument", "acquisition_close", "cached_price", "derived"]
    assert trace[1]["close_px"] is None
    assert trace[2] == {"step": "cached_price", "key": "CCC.L", "price": 5.0}
    assert trace[3]["method"] == "cached_price"


def test_current_price_fallback_tags_unknown():
    result, trace, holding = _run({TICKER: "DDD.L", UNITS: 4}, price_hint=2.5)
    assert result == 10.0 and holding["cost_basis_source"] == "unknown"
    assert _steps(trace) == ["instrument", "acquisition_close", "cached_price", "current_price", "derived"]
    assert trace[1] == {"step": "acquisition_close", "acquired_date": None, "close_px": None}
    assert trace[3] == {"step": "current_price", "price": 2.5}
    assert trace[4]["method"] == "current_price"


def test_nothing_to_derive_from():
    result, trace, holding = _run({TICKER: "EEE.L", UNITS: 4})
    assert result == 0.0 and "cost_basis_source" not in holding
    assert trace[-1] == {"step": "derived", "method": "none", "unit_price": None, "units": 4.0, "cost_basis_gbp": 0.0}


def test_unresolved_exchange_defaults_to_l(monkeypatch):
    monkeypatch.setattr(instrument_api, "_resolve_full_ticker", lambda full, cache: None)
    _, trace, _ = _run({TICKER: "fff", UNITS: 1, COST_BASIS_GBP: 5})
    assert trace[0] == {"step": "instrument", "ticker": "FFF", "symbol": "FFF", "exchange": "L", "resolved": False}
