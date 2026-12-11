"""The access and State Pension dates the retirement timeline shows (#12081).

The timeline applies no rule of its own: it prints the dates the forecast
returns. These pin them either side of each rule change, from the fixture the
frontend timeline test also reads.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

import backend.routes.pension as pension_routes
from backend.common.account_models import PersonMetadata

FIXTURE = Path(__file__).parents[2] / "data" / "retirement_timeline_dates.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", CASES, ids=[case["change"] for case in CASES])
def test_forecast_returns_the_timeline_dates(case: dict, monkeypatch, tmp_path) -> None:
    meta = PersonMetadata(dob=case["dob"])
    monkeypatch.setattr(pension_routes, "load_person_metadata", lambda owner, root=None: meta)
    monkeypatch.setattr(
        pension_routes,
        "build_owner_portfolio",
        lambda owner, *, root=None: {"accounts": []},
    )

    result = pension_routes.forecast_for_owner("alex", tmp_path, death_age=100)

    assert result["pension_access_age"] == case["access"]["age"]
    assert result["pension_access_date"] == case["access"]["date"]
    assert result["state_pension_date"] == case["state_pension"]["date"]
