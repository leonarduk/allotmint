"""Effective-dated platform tariffs, and the arithmetic of one trade under one tariff.

The figures live in a hand-maintained JSON file, never in code: the copy under
the data root (``reference/platform_tariffs.json``) if there is one, else the
bundled ``data/reference/platform_tariffs.json``. Every entry names where it
was read (``source_url``) and when (``as_of``). A date no entry covers has no
tariff: the answer is "unknown", never a neighbouring entry.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from backend.config import config

TARIFF_RELATIVE_PATH = Path("reference") / "platform_tariffs.json"
BUNDLED_TARIFF_PATH = Path(__file__).resolve().parents[2] / "data" / TARIFF_RELATIVE_PATH
DEFAULT_STALE_AFTER_DAYS = 180

ACCOUNT_TYPES = ("ISA", "SIPP", "GIA")
FUND = "fund"
EXCHANGE_TRADED = "exchange_traded"
MARKETS = ("uk", "us", "other")


class TariffError(ValueError):
    """The tariff file cannot be read or an entry in it is unusable."""


@dataclass(frozen=True)
class Tariff:
    """One entry of the tariff file; ``raw`` keeps the charge tables as written."""

    id: str
    platform_id: str
    platform: str
    account_types: Tuple[str, ...]
    effective_from: date
    effective_to: Optional[date]
    source_url: str
    as_of: date
    raw: Mapping[str, Any]

    def covers(self, day: date) -> bool:
        return self.effective_from <= day and (self.effective_to is None or day <= self.effective_to)

    def fits_value(self, portfolio_value: Optional[float]) -> bool:
        """Whether a value-dependent plan applies to ``portfolio_value``."""
        up_to = self.raw.get("portfolio_value_up_to_gbp")
        above = self.raw.get("portfolio_value_above_gbp")
        if up_to is None and above is None:
            return True
        if portfolio_value is None:
            return False
        return (up_to is None or portfolio_value <= up_to) and (above is None or portfolio_value > above)


@dataclass(frozen=True)
class TariffBook:
    tariffs: Tuple[Tariff, ...]
    stale_after_days: int
    origin: str

    def platforms(self) -> List[Tuple[str, str]]:
        """``(platform_id, name)`` in file order; the order carries no ranking."""
        seen: Dict[str, str] = {}
        for tariff in self.tariffs:
            seen.setdefault(tariff.platform_id, tariff.platform)
        return list(seen.items())

    def find(
        self, platform_id: str, account_type: str, day: date, portfolio_value: Optional[float]
    ) -> Optional[Tariff]:
        for tariff in self.tariffs:
            if (
                tariff.platform_id == platform_id
                and account_type in tariff.account_types
                and tariff.covers(day)
                and tariff.fits_value(portfolio_value)
            ):
                return tariff
        return None

    def platform_for_provider(self, provider_name: Optional[str]) -> Optional[str]:
        wanted = (provider_name or "").strip().casefold()
        if not wanted:
            return None
        for tariff in self.tariffs:
            names = [tariff.platform, *tariff.raw.get("provider_names", [])]
            if wanted in {str(name).casefold() for name in names}:
                return tariff.platform_id
        return None

    def is_stale(self, tariff: Tariff, today: date) -> bool:
        return (today - tariff.as_of).days > self.stale_after_days


def _required_date(entry: Mapping[str, Any], key: str) -> date:
    try:
        return date.fromisoformat(str(entry[key]))
    except (KeyError, ValueError) as exc:
        raise TariffError(f"tariff {entry.get('id')!r}: {key} must be a YYYY-MM-DD date") from exc


def _check_amounts(entry_id: str, node: Any) -> None:
    """Every number anywhere in an entry must be finite and not negative."""
    pending = [node]
    while pending:
        item = pending.pop()
        if isinstance(item, Mapping):
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
        elif isinstance(item, (int, float)) and not (math.isfinite(item) and item >= 0):
            raise TariffError(f"tariff {entry_id!r}: charges must be finite and not negative")


def _check_bands(entry_id: str, node: Any) -> None:
    """Every band table must rise and end open, or part of a value is mis-charged."""
    pending = [node]
    while pending:
        item = pending.pop()
        if isinstance(item, list):
            pending.extend(item)
        elif isinstance(item, Mapping):
            pending.extend(item.values())
            for key in ("bands", "fund_bands"):
                if key in item and not _bands_rise_and_end_open(item[key]):
                    raise TariffError(f"tariff {entry_id!r}: {key} must rise by up_to_gbp and end with null")


def _bands_rise_and_end_open(bands: Any) -> bool:
    if not isinstance(bands, list) or not bands or not all(isinstance(b, Mapping) for b in bands):
        return False
    ceilings = [b.get("up_to_gbp") for b in bands]
    closed = ceilings[:-1]
    if ceilings[-1] is not None or not all(isinstance(c, (int, float)) for c in closed):
        return False
    return all(low < high for low, high in zip(closed, closed[1:]))


def parse_tariff(entry: Mapping[str, Any]) -> Tariff:
    for key in ("id", "platform_id", "platform", "source_url", "verified_by"):
        if not isinstance(entry.get(key), str) or not entry[key].strip():
            raise TariffError(f"tariff {entry.get('id')!r}: {key} is required")
    account_types = tuple(entry.get("account_types") or ())
    if not account_types or not set(account_types) <= set(ACCOUNT_TYPES):
        raise TariffError(f"tariff {entry['id']!r}: account_types must be drawn from {ACCOUNT_TYPES}")
    start = _required_date(entry, "effective_from")
    end = _required_date(entry, "effective_to") if entry.get("effective_to") else None
    if end is not None and end < start:
        raise TariffError(f"tariff {entry['id']!r}: effective_to is before effective_from")
    _check_amounts(entry["id"], dict(entry))
    _check_bands(entry["id"], dict(entry))
    return Tariff(
        id=entry["id"],
        platform_id=entry["platform_id"],
        platform=entry["platform"],
        account_types=account_types,
        effective_from=start,
        effective_to=end,
        source_url=entry["source_url"],
        as_of=_required_date(entry, "as_of"),
        raw=dict(entry),
    )


def _overlaps(first: Tariff, second: Tariff) -> bool:
    if first.platform_id != second.platform_id or not set(first.account_types) & set(second.account_types):
        return False
    plans = (first.raw.get("plan"), second.raw.get("plan"))
    if None not in plans and plans[0] != plans[1]:
        return False
    return first.effective_from <= (second.effective_to or date.max) and second.effective_from <= (
        first.effective_to or date.max
    )


def parse_book(payload: Any, origin: str) -> TariffBook:
    if not isinstance(payload, Mapping) or not isinstance(payload.get("tariffs"), list):
        raise TariffError("tariff file must be an object with a 'tariffs' list")
    tariffs = tuple(parse_tariff(entry) for entry in payload["tariffs"])
    for index, tariff in enumerate(tariffs):
        clash = next((other for other in tariffs[index + 1 :] if _overlaps(tariff, other)), None)
        if clash is not None:
            raise TariffError(f"tariffs {tariff.id!r} and {clash.id!r} cover the same dates")
    return TariffBook(tariffs, int(payload.get("stale_after_days", DEFAULT_STALE_AFTER_DAYS)), origin)


def tariff_path() -> Tuple[Path, str]:
    """The tariff file to use and where it came from (``data_root`` or ``bundled``)."""
    if config.data_root:
        override = Path(config.data_root) / TARIFF_RELATIVE_PATH
        if override.is_file() and override.resolve() != BUNDLED_TARIFF_PATH:
            return override, "data_root"
    return BUNDLED_TARIFF_PATH, "bundled"


def load_tariff_book(path: Optional[Path] = None) -> TariffBook:
    """Read the tariff file. A broken override is an error, not a silent fallback."""
    target, origin = (path, "file") if path else tariff_path()
    try:
        payload = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise TariffError(f"cannot read the tariff file ({origin})") from exc
    return parse_book(payload, origin)


def dealing_tiers(tariff: Tariff, instrument_class: str, market: str) -> Optional[Sequence[Mapping[str, Any]]]:
    table = tariff.raw.get("dealing") or {}
    return table.get(FUND if instrument_class == FUND else market)


def dealing_fee(
    tariff: Tariff, instrument_class: str, market: str, prior_deals: Tuple[int, int]
) -> Tuple[Optional[float], Optional[str]]:
    """``(fee, None)``, or ``(None, reason)``.

    ``prior_deals`` is the fewest and the most share deals the previous month
    can have held (they differ when some instruments could not be classified);
    a tier that depends on which is right is unknown.
    """
    tiers = dealing_tiers(tariff, instrument_class, market)
    if not tiers:
        return None, "dealing_not_sourced"
    fees = []
    for count in prior_deals:
        reached = [tier for tier in tiers if count >= tier["min_prior_month_deals"]]
        if not reached:
            return None, "dealing_not_sourced"
        fees.append(float(max(reached, key=lambda tier: tier["min_prior_month_deals"])["fee_gbp"]))
    if fees[0] != fees[-1]:
        return None, "frequency_tier_uncertain"
    return fees[0], None


def banded_charge(bands: Sequence[Mapping[str, Any]], value: float) -> float:
    """Each band's rate on the slice of ``value`` that falls in it (tiered, not slab)."""
    total, floor = 0.0, 0.0
    for band in bands:
        ceiling = band.get("up_to_gbp")
        top = value if ceiling is None else min(value, float(ceiling))
        if top > floor:
            total += (top - floor) * float(band["rate_pct"]) / 100.0
        if ceiling is None or value <= ceiling:
            break
        floor = float(ceiling)
    return total


def fx_fee(tariff: Tariff, consideration: Optional[float]) -> Tuple[Optional[float], Optional[str]]:
    """The FX charge on an overseas trade of ``consideration`` GBP."""
    bands = (tariff.raw.get("fx") or {}).get("bands")
    if not bands:
        return None, "fx_not_sourced"
    if consideration is None:
        return None, "no_consideration_for_fx"
    return banded_charge(bands, consideration), None
