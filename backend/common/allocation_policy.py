"""Per-owner target allocation policy used by the rebalance page (#9446).

The policy is a set of asset-class target weights (percent, summing to 100)
plus an absolute drift tolerance in percentage points. A splittable class
(Equity, Bond, Commodity) can instead be targeted by its sub-classes (``long_gilts``,
``gold``, ...; see :mod:`backend.common.sub_asset_class`, #9543), but not both
at once. It is stored under the
``allocation_policy`` key of the owner's ``settings.json`` -- the same file
:mod:`backend.common.user_config` uses, whose ``save_user_config`` merges into
existing content, so neither writer clobbers the other.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping

from backend.common.instrument_classification import (
    ASSET_CLASS_LABELS,
    ASSET_CLASSES,
    BOND,
    CASH,
    normalise_asset_class,
)
from backend.common.settings_file import SettingsUnreadableError, read_settings, settings_path
from backend.common.sub_asset_class import SUB_ASSET_CLASS_PARENT, legacy_target_key
from backend.logging_setup import sanitise_log_value

__all__ = [
    "AllocationPolicy",
    "SettingsUnreadableError",
    "carry_cash_with_short_gilts",
    "carry_view_options",
    "cash_with_short_gilts_allowed",
    "load_allocation_policy",
    "parse_policy",
    "save_allocation_policy",
]

logger = logging.getLogger(__name__)

POLICY_KEY = "allocation_policy"
DEFAULT_TOLERANCE_PCT = 5.0
#: Accepted slack when checking that targets sum to 100% (two-decimal input).
TARGET_SUM_TOLERANCE_PCT = 0.01


@dataclass
class AllocationPolicy:
    """Asset-class (or sub-class) target weights in percent and a drift band in pp.

    ``cash_with_short_gilts`` counts the cash class as part of the
    ``short_gilts`` sleeve (#11463); see :mod:`backend.common.rebalance_plan`.

    ``commodity_equities_as_commodity`` says whether holdings marked
    ``commodity_equity`` (gold miners, oil producers, ...; see
    :func:`backend.common.instrument_classification.is_commodity_equity`)
    count in the Commodity class, as classified, or in Equity (#11468).

    ``group_positions_by_ticker`` lists a holding held in several accounts
    once in the drift rows' ``holdings``, with each account's value inside
    it, rather than once per account (#11480). It changes no values.
    """

    targets: dict[str, float] = field(default_factory=dict)
    tolerance_pct: float = DEFAULT_TOLERANCE_PCT
    cash_with_short_gilts: bool = False
    commodity_equities_as_commodity: bool = True
    group_positions_by_ticker: bool = True

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {"targets": dict(self.targets), "tolerance_pct": self.tolerance_pct}
        # Written only when on, so a policy without it reads and saves exactly as before.
        if self.cash_with_short_gilts:
            data["cash_with_short_gilts"] = True
        if not self.commodity_equities_as_commodity:
            data["commodity_equities_as_commodity"] = False
        if not self.group_positions_by_ticker:
            data["group_positions_by_ticker"] = False
        return data


def _target_key(key: Any, raw_keys: frozenset[str] = frozenset()) -> str:
    """Canonical asset class or sub-class key for a target, or ``ValueError``.

    Sub-class keys are matched exactly. The pre-#9718 ``commodities`` key is
    read as before (:func:`~backend.common.sub_asset_class.legacy_target_key`):
    the "other commodities" sub-class beside another commodity sub-class in
    ``raw_keys`` (the lower-cased keys of the same target set), otherwise the
    whole Commodity class, so a saved policy never changes meaning on upgrade.
    """
    if isinstance(key, str):
        sub_class = legacy_target_key(key.strip().lower(), raw_keys)
        if sub_class in SUB_ASSET_CLASS_PARENT:
            return sub_class
    asset_class = normalise_asset_class(key)
    if asset_class is not None:
        return asset_class
    expected = ", ".join((*ASSET_CLASSES, *SUB_ASSET_CLASS_PARENT))
    raise ValueError(f"Unknown asset class {key!r}; expected one of {expected}")


def _check_levels(targets: Mapping[str, float]) -> None:
    """Reject a class targeted both as a whole and by its sub-classes."""
    for key in targets:
        parent = SUB_ASSET_CLASS_PARENT.get(key)
        if parent is not None and parent in targets:
            label = ASSET_CLASS_LABELS[parent]
            raise ValueError(f"Set {label} either as a whole or by sub-class, not both")


def _parse_targets(raw: Any) -> dict[str, float]:
    if not isinstance(raw, Mapping):
        raise ValueError("targets must be an object mapping asset class to percent")
    targets: dict[str, float] = {}
    raw_keys = frozenset(key.strip().lower() for key in raw if isinstance(key, str))
    for key, value in raw.items():
        asset_class = _target_key(key, raw_keys)
        if asset_class in targets:
            raise ValueError(f"Asset class {asset_class!r} appears more than once")
        try:
            pct = float(value)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Target for {asset_class} must be a number") from exc
        if not 0.0 <= pct <= 100.0:
            raise ValueError(f"Target for {asset_class} must be between 0% and 100%, got {pct}")
        if pct > 0:
            targets[asset_class] = pct
    _check_levels(targets)
    return targets


def parse_policy(data: Mapping[str, Any]) -> AllocationPolicy:
    """Validate ``data`` and return a policy, raising ``ValueError`` if invalid.

    An empty ``targets`` mapping is allowed (no policy set yet); otherwise the
    targets must sum to 100%.
    """

    targets = _parse_targets(data.get("targets", {}))
    if targets:
        total = sum(targets.values())
        if abs(total - 100.0) > TARGET_SUM_TOLERANCE_PCT:
            raise ValueError(f"Target weights must total 100%, got {total:.2f}%")

    raw_tolerance = data.get("tolerance_pct", DEFAULT_TOLERANCE_PCT)
    try:
        tolerance = float(raw_tolerance)
    except (TypeError, ValueError) as exc:
        raise ValueError("tolerance_pct must be a number") from exc
    if not 0.0 <= tolerance <= 50.0:
        raise ValueError(f"tolerance_pct must be between 0 and 50, got {tolerance}")
    cash_with_short_gilts = _parse_cash_with_short_gilts(data.get("cash_with_short_gilts", False), targets)
    commodity_equities = data.get("commodity_equities_as_commodity", True)
    if not isinstance(commodity_equities, bool):
        raise ValueError("commodity_equities_as_commodity must be true or false")
    group_by_ticker = data.get("group_positions_by_ticker", True)
    if not isinstance(group_by_ticker, bool):
        raise ValueError("group_positions_by_ticker must be true or false")
    return AllocationPolicy(
        targets=targets,
        tolerance_pct=tolerance,
        cash_with_short_gilts=cash_with_short_gilts,
        commodity_equities_as_commodity=commodity_equities,
        group_positions_by_ticker=group_by_ticker,
    )


def cash_with_short_gilts_allowed(targets: Mapping[str, float]) -> bool:
    """Whether cash may be counted in the Short gilts / ultrashort row for these targets (#11493).

    Bond must be targeted by sub-class, so the row exists (the Short gilts
    sub-class itself needs no target of its own), and Cash must have no target
    of its own, as the row takes cash in.
    """
    bond_by_sub_class = any(SUB_ASSET_CLASS_PARENT.get(key) == BOND for key in targets)
    return bond_by_sub_class and CASH not in targets


def _parse_cash_with_short_gilts(raw: Any, targets: Mapping[str, float]) -> bool:
    """Validate the flag against :func:`cash_with_short_gilts_allowed`."""
    if not isinstance(raw, bool):
        raise ValueError("cash_with_short_gilts must be true or false")
    if not raw:
        return False
    if CASH in targets:
        raise ValueError("Cash is counted in Short gilts / ultrashort, so it cannot have its own target")
    if not cash_with_short_gilts_allowed(targets):
        raise ValueError("Count cash with Short gilts / ultrashort only when Bond is targeted by sub-class")
    return True


def carry_cash_with_short_gilts(saved: AllocationPolicy, policy: AllocationPolicy) -> AllocationPolicy:
    """``policy`` with ``saved``'s cash-with-short-gilts flag, while its targets still allow it.

    For writers that replace the targets without asking about the flag
    (applying a strategy, copying plan targets), so it is neither lost nor
    left on where it no longer makes sense.
    """
    policy.cash_with_short_gilts = saved.cash_with_short_gilts and cash_with_short_gilts_allowed(policy.targets)
    return policy


def carry_view_options(saved: AllocationPolicy, policy: AllocationPolicy) -> AllocationPolicy:
    """``policy`` with ``saved``'s settings that are not targets.

    Counting cash with Short gilts follows :func:`carry_cash_with_short_gilts`;
    counting commodity-producer shares as Commodity (#11468) does not depend
    on the targets, so it is always kept, as is grouping positions by
    ticker (#11480).
    """
    policy.commodity_equities_as_commodity = saved.commodity_equities_as_commodity
    policy.group_positions_by_ticker = saved.group_positions_by_ticker
    return carry_cash_with_short_gilts(saved, policy)


def load_allocation_policy(owner: str, accounts_root: Path | None = None) -> AllocationPolicy:
    """Return the stored policy for ``owner`` (empty targets when unset).

    Raises ``FileNotFoundError`` when the owner directory does not exist.
    A stored policy that no longer validates is logged and treated as unset
    so the page can prompt for a new one instead of failing outright.
    """

    try:
        raw = read_settings(settings_path(owner, accounts_root)).get(POLICY_KEY)
    except SettingsUnreadableError as exc:
        logger.warning(
            "Treating allocation policy as unset for %s: %s", sanitise_log_value(owner), sanitise_log_value(exc)
        )
        return AllocationPolicy()
    if not isinstance(raw, Mapping):
        return AllocationPolicy()
    try:
        return parse_policy(raw)
    except ValueError as exc:
        logger.warning(
            "Ignoring invalid allocation policy for %s: %s", sanitise_log_value(owner), sanitise_log_value(exc)
        )
        return AllocationPolicy()


def save_allocation_policy(owner: str, policy: AllocationPolicy, accounts_root: Path | None = None) -> None:
    """Persist ``policy`` for ``owner``, preserving other settings keys.

    Raises :class:`SettingsUnreadableError` rather than overwriting a corrupt
    ``settings.json``, which would silently drop every other setting in it.
    """

    path = settings_path(owner, accounts_root)
    data = read_settings(path)
    data[POLICY_KEY] = policy.to_dict()
    path.write_text(json.dumps(data, indent=2, sort_keys=True))
