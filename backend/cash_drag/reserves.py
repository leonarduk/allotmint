"""Cash an owner says they hold on purpose, per account (#11671).

Kept under the ``cash_drag`` key of the owner's ``settings.json``, beside the
other owner preferences (:mod:`backend.common.settings_file`). It is the only
thing this feature writes: never a ledger or an account file.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any, Optional

from backend.common.settings_file import SettingsUnreadableError, read_settings, settings_path

SETTINGS_KEY = "cash_drag"
RESERVES_KEY = "reserves_gbp"


def _read(owner: str, accounts_root: Optional[Path]) -> tuple[Path, dict[str, Any], dict[str, float]]:
    """Settings path, whole settings object and the reserves by lower-case account id."""
    path = settings_path(owner, accounts_root)
    data = read_settings(path)
    section = data.get(SETTINGS_KEY, {})
    raw = section.get(RESERVES_KEY, {}) if isinstance(section, dict) else None
    if not isinstance(raw, dict):
        raise SettingsUnreadableError(f"Cash reserves in {path.name} are not an object")
    reserves: dict[str, float] = {}
    for account, amount in raw.items():
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not 0 <= amount < math.inf:
            raise SettingsUnreadableError(f"Cash reserve for {account!r} in {path.name} is not an amount")
        reserves[str(account).lower()] = float(amount)
    return path, data, reserves


def load_reserves(owner: str, accounts_root: Optional[Path] = None) -> dict[str, float]:
    return _read(owner, accounts_root)[2]


def set_reserve(owner: str, account: str, amount_gbp: float, accounts_root: Optional[Path] = None) -> dict[str, float]:
    """Store ``account``'s reserve in pounds (zero removes it) and return all reserves."""
    path, data, reserves = _read(owner, accounts_root)
    key = account.lower()
    if amount_gbp > 0:
        reserves[key] = round(amount_gbp, 2)
    else:
        reserves.pop(key, None)
    existing = data.get(SETTINGS_KEY)
    section: dict[str, Any] = existing if isinstance(existing, dict) else {}
    data[SETTINGS_KEY] = {**section, RESERVES_KEY: reserves}
    path.write_text(json.dumps(data, indent=2, sort_keys=True))
    return reserves
