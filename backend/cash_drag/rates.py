"""The hand-maintained rate list (#11671).

``cash_rates.json`` is read from ``<data root>/reference/`` when that file
exists, otherwise from the copy shipped in this repository's
``data/reference/``. An override replaces the shipped list entirely, and a file
that cannot be parsed is reported rather than silently replaced.

Three kinds of entry, all of which must carry ``source_url`` and ``as_of``:

* ``rates``: products cash could be held in, compared with an account's cash.
* ``platform_rates``: what a platform publishes it pays on cash inside its own
  accounts. Shown beside the recorded rate of an account with that provider;
  never offered as something to move to.
* ``fund_yields``: the published yield of a money market or cash fund, matched
  to held funds by ticker.

A ``rates`` entry may also list ``history``: the rates it paid over past,
dated periods, each with its own source.
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Literal, Optional, Sequence, TypeVar

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

RATES_FILE = "cash_rates.json"
REFERENCE_DIR = "reference"
DEFAULT_MAX_AGE_DAYS = 60

EligibleWrapper = Literal["isa_cash", "sipp_cash", "unwrapped"]
Access = Literal["instant", "limited", "notice", "fixed"]
RateBasis = Literal["aer", "gross"]

_Model = TypeVar("_Model", bound=BaseModel)


class RateDataError(RuntimeError):
    """A reference file is missing or invalid, so nothing can be compared with it."""


class Cited(BaseModel):
    """Every figure or rule states where it was read and when."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source_url: str
    as_of: date

    @field_validator("source_url")
    @classmethod
    def _web_address(cls, value: str) -> str:
        if not value.startswith(("https://", "http://")):
            raise ValueError("source_url must be a web address")
        return value


class Tier(BaseModel):
    """The rate paid on a whole balance of at least ``min_balance_gbp``."""

    model_config = ConfigDict(extra="forbid")

    min_balance_gbp: float = Field(ge=0)
    rate_pct: float = Field(ge=0)


class RatePeriod(Cited):
    """A rate a product paid from ``from_date`` to ``to_date`` inclusive, as its source dates it."""

    rate_pct: float = Field(ge=0)
    from_date: date
    to_date: date

    @model_validator(mode="after")
    def _ordered(self) -> "RatePeriod":
        if self.to_date < self.from_date:
            raise ValueError("to_date is before from_date")
        return self


class RateEntry(Cited):
    id: str = Field(min_length=1)
    provider: str = Field(min_length=1)
    provider_aliases: list[str] = []
    product: str = Field(min_length=1)
    rate_pct: float = Field(ge=0)
    rate_basis: RateBasis
    rate_type: Literal["variable", "fixed"]
    bonus_end_date: Optional[date] = None
    eligible_wrappers: list[EligibleWrapper] = Field(min_length=1)
    access: Access
    access_note: str = ""
    min_balance_gbp: float = Field(default=0, ge=0)
    max_balance_gbp: Optional[float] = Field(default=None, gt=0)
    tiers: list[Tier] = []
    #: ``None`` means the source does not say; it is not counted as accepting them.
    accepts_transfers_in: Optional[bool] = None
    #: A made-up entry used to demonstrate the page; labelled as such wherever shown.
    example: bool = False
    #: Dated rates for past days; only used to work out interest foregone over time.
    history: list[RatePeriod] = []

    @field_validator("history")
    @classmethod
    def _no_overlap(cls, value: list[RatePeriod]) -> list[RatePeriod]:
        ordered = sorted(value, key=lambda period: period.from_date)
        if any(later.from_date <= earlier.to_date for earlier, later in zip(ordered, ordered[1:])):
            raise ValueError("history periods overlap")
        return ordered


class FundYield(Cited):
    """A money market or cash fund's published yield; a held fund without one has an unknown yield."""

    ticker: str = Field(min_length=1)
    name: str = Field(min_length=1)
    yield_pct: float = Field(ge=0)
    #: How the source describes the figure, e.g. "7-day yield, net of charges".
    yield_basis: str = Field(min_length=1)
    example: bool = False


class PlatformRate(Cited):
    id: str = Field(min_length=1)
    provider: str = Field(min_length=1)
    provider_aliases: list[str] = []
    label: str = Field(min_length=1)
    wrapper: EligibleWrapper
    #: For ``isa_cash``: which ISA kinds the rate is published for (empty: any).
    isa_kinds: list[Literal["cash", "stocks_and_shares"]] = []
    rate_basis: RateBasis = "aer"
    tiers: list[Tier] = Field(min_length=1)
    #: Paid only on a pension in drawdown. Accounts do not record that, so the page
    #: shows the rate but never estimates anything from it (#11957).
    drawdown_only: bool = False
    example: bool = False


class RateList(BaseModel):
    model_config = ConfigDict(extra="forbid")

    currency: Literal["GBP"] = "GBP"
    max_age_days: int = Field(default=DEFAULT_MAX_AGE_DAYS, ge=1)
    notes: str = ""
    rates: list[RateEntry] = []
    platform_rates: list[PlatformRate] = []
    fund_yields: list[FundYield] = []


def bundled_reference_dir() -> Path:
    return Path(__file__).resolve().parents[2] / "data" / REFERENCE_DIR


def reference_path(name: str, data_root: Optional[Path]) -> tuple[Path, bool]:
    """The file to read for ``name`` and whether it is the data root's override."""
    bundled = bundled_reference_dir() / name
    if data_root is not None:
        override = Path(data_root) / REFERENCE_DIR / name
        if override.is_file():
            return override, override.resolve() != bundled.resolve()
    return bundled, False


def read_reference(name: str, data_root: Optional[Path], model: type[_Model]) -> tuple[_Model, bool]:
    """``name`` parsed as ``model``; raises :class:`RateDataError` when it cannot be."""
    path, overridden = reference_path(name, data_root)
    try:
        return model.model_validate(json.loads(path.read_text(encoding="utf-8-sig"))), overridden
    except (OSError, ValueError, ValidationError) as exc:
        raise RateDataError(f"{name} is missing or invalid: {exc}") from exc


def load_rate_list(data_root: Optional[Path] = None) -> tuple[RateList, bool]:
    rate_list, overridden = read_reference(RATES_FILE, data_root, RateList)
    ids = [entry.id for entry in rate_list.rates]
    if len(ids) != len(set(ids)):
        raise RateDataError(f"{RATES_FILE} has repeated rate ids")
    tickers = [entry.ticker.upper() for entry in rate_list.fund_yields]
    if len(tickers) != len(set(tickers)):
        raise RateDataError(f"{RATES_FILE} has repeated fund tickers")
    return rate_list, overridden


def tier_rate(tiers: Sequence[Tier], balance: float, base_rate: Optional[float] = None) -> Optional[float]:
    """The rate of the highest tier ``balance`` reaches, else ``base_rate``."""
    reached = [tier for tier in tiers if balance >= tier.min_balance_gbp]
    return max(reached, key=lambda tier: tier.min_balance_gbp).rate_pct if reached else base_rate


def staleness(as_of: date, report_date: date, max_age_days: int) -> tuple[int, Optional[str]]:
    """Age in days and why an entry cannot be counted: ``stale``, ``dated_after_report`` or ``None``."""
    age = (report_date - as_of).days
    if age < 0:
        return age, "dated_after_report"
    return age, "stale" if age > max_age_days else None


def provider_matches(provider_name: Optional[str], provider: str, aliases: Sequence[str]) -> bool:
    if not provider_name:
        return False
    wanted = provider_name.strip().casefold()
    return wanted in {name.strip().casefold() for name in (provider, *aliases)}
