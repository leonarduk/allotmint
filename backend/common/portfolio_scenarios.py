"""Named, saved what-if portfolios for the Scenario Tester (#12206).

A scenario is a hypothetical list of positions, kept per owner in
``<owner dir>/scenarios.json``. It is deliberately separate from holdings,
transactions and the virtual portfolios: nothing here is ever read as real
holdings, and writing a scenario never touches them. Scenarios are only
replayed through the historical stress test, beside the current portfolio.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Optional

from backend.common.data_loader import resolve_owner_dir

SCENARIOS_FILE = "scenarios.json"
MAX_NAME_LENGTH = 80
MAX_SCENARIOS = 20
MAX_HOLDINGS = 500
ID_PREFIX = "scn-"


class ScenarioNotFoundError(LookupError):
    """No saved scenario has the requested id."""


class ScenariosUnreadableError(RuntimeError):
    """The scenarios file exists but is not a JSON list of scenarios."""


def _path(owner: str, accounts_root: Optional[Path]) -> Path:
    return resolve_owner_dir(owner, accounts_root) / SCENARIOS_FILE


def _read(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError) as exc:
        raise ScenariosUnreadableError(f"Unreadable {path.name}: {exc}") from exc
    if not isinstance(data, list):
        raise ScenariosUnreadableError(f"{path.name} is not a JSON list")
    if not all(isinstance(item, dict) for item in data):
        raise ScenariosUnreadableError(f"{path.name} holds an entry that is not a scenario")
    return data


def _write(path: Path, scenarios: list[dict[str, Any]]) -> None:
    path.write_text(json.dumps(scenarios, indent=2, sort_keys=True))


def _clean_name(raw: Any) -> str:
    name = str(raw or "").strip()
    if not name:
        raise ValueError("name is required")
    if len(name) > MAX_NAME_LENGTH:
        raise ValueError(f"name must be at most {MAX_NAME_LENGTH} characters")
    return name


def _number(value: Any, label: str, allow_none: bool = False) -> Optional[float]:
    if value is None and allow_none:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be a number") from exc
    if number != number or number in (float("inf"), float("-inf")):
        raise ValueError(f"{label} must be finite")
    return number


def _clean_holding(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, Mapping):
        raise ValueError("each holding must be an object")
    ticker = str(raw.get("ticker") or "").strip().upper()
    if not ticker:
        raise ValueError("each holding needs a ticker")
    units = _number(raw.get("units"), "units")
    value = _number(raw.get("market_value_gbp"), "market_value_gbp", allow_none=True)
    # Short positions are not modelled: a negative value would give a negative baseline.
    if (units is not None and units < 0) or (value is not None and value < 0):
        raise ValueError("units and market_value_gbp must not be negative")
    # A value with no units cannot be turned back into a price when the scenario is reloaded.
    if value and not units:
        raise ValueError("a position with a market value needs units")
    return {
        "ticker": ticker,
        "name": str(raw.get("name") or "").strip() or None,
        "units": units,
        "market_value_gbp": value,
    }


def clean_holdings(raw: Any) -> list[dict[str, Any]]:
    """Validated holdings; ``ValueError`` when malformed or too many."""
    if not isinstance(raw, list):
        raise ValueError("holdings must be a list")
    if len(raw) > MAX_HOLDINGS:
        raise ValueError(f"at most {MAX_HOLDINGS} holdings")
    return [_clean_holding(item) for item in raw]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def list_scenarios(owner: str, accounts_root: Optional[Path] = None) -> list[dict[str, Any]]:
    return _read(_path(owner, accounts_root))


def get_scenario(owner: str, scenario_id: str, accounts_root: Optional[Path] = None) -> dict[str, Any]:
    for item in list_scenarios(owner, accounts_root):
        if item.get("id") == scenario_id:
            return item
    raise ScenarioNotFoundError(f"No scenario {scenario_id!r}")


def create_scenario(owner: str, body: Mapping[str, Any], accounts_root: Optional[Path] = None) -> dict[str, Any]:
    path = _path(owner, accounts_root)
    items = _read(path)
    if len(items) >= MAX_SCENARIOS:
        raise ValueError(f"at most {MAX_SCENARIOS} scenarios; delete one first")
    name = _clean_name(body.get("name"))
    now = _now()
    scenario = {
        "id": f"{ID_PREFIX}{uuid.uuid4().hex[:12]}",
        "name": name,
        "holdings": clean_holdings(body.get("holdings", [])),
        "base_owners": [str(o) for o in body.get("base_owners") or []][:50],
        "created_at": now,
        "updated_at": now,
    }
    _write(path, [*items, scenario])
    return scenario


def update_scenario(
    owner: str, scenario_id: str, body: Mapping[str, Any], accounts_root: Optional[Path] = None
) -> dict[str, Any]:
    path = _path(owner, accounts_root)
    items = _read(path)
    for index, item in enumerate(items):
        if item.get("id") != scenario_id:
            continue
        updated = dict(item)
        if "name" in body:
            updated["name"] = _clean_name(body["name"])
        if "holdings" in body:
            updated["holdings"] = clean_holdings(body["holdings"])
        if "base_owners" in body:
            updated["base_owners"] = [str(o) for o in body["base_owners"] or []][:50]
        updated["updated_at"] = _now()
        items[index] = updated
        _write(path, items)
        return updated
    raise ScenarioNotFoundError(f"No scenario {scenario_id!r}")


def delete_scenario(owner: str, scenario_id: str, accounts_root: Optional[Path] = None) -> None:
    path = _path(owner, accounts_root)
    items = _read(path)
    kept = [item for item in items if item.get("id") != scenario_id]
    if len(kept) == len(items):
        raise ScenarioNotFoundError(f"No scenario {scenario_id!r}")
    _write(path, kept)


def as_stress_portfolio(scenario: Mapping[str, Any]) -> dict[str, Any]:
    """A portfolio dict for the stress engine only; never persisted or served as holdings."""
    holdings = [
        {
            "ticker": h["ticker"],
            "name": h.get("name"),
            "units": h.get("units"),
            "market_value_gbp": h["market_value_gbp"],
        }
        for h in scenario.get("holdings", [])
        if h.get("market_value_gbp")
    ]
    total = sum(float(h["market_value_gbp"]) for h in holdings)
    return {
        "total_value_estimate_gbp": total,
        "accounts": [{"account_type": "scenario", "value_estimate_gbp": total, "holdings": holdings}],
    }
