"""
Owners / groups / portfolio endpoints (shared).

    - /owners
    - /groups
    - /portfolio/{owner}
    - /portfolio-group/{slug}
    - /portfolio-group/{slug}/instruments
"""

from __future__ import annotations

import asyncio
import contextvars
import datetime as dt
import inspect
import logging
import os
import threading
from pathlib import Path
from typing import Annotated, Any, Dict, List, Optional, Sequence, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, Field, SerializerFunctionWrapHandler, model_serializer

from backend.auth import get_current_user, get_owner_check_identity, owner_access_enforced_under_disable_auth
from backend.common import (
    constants,
    data_loader,
    group_portfolio,
    holding_utils,
    instrument_api,
    live_prices,
    look_through,
    portfolio_utils,
    prices,
    refresh_progress,
    refresh_single_flight,
)
from backend.common import portfolio as portfolio_mod
from backend.common.account_identity import CLOSED_DATE_FIELD, read_account_field
from backend.common.account_models import ACCOUNT_METADATA_STEMS, OwnerSummaryRecord, PersonMetadata
from backend.common.authz import ensure_owner_access
from backend.common.child_allowances import is_child_today
from backend.common.constants import PRICE_CHANGE_WINDOWS
from backend.common.core_optional import require_core
from backend.common.errors import log_owner_not_found
from backend.common.packaged import is_packaged_mode
from backend.common.portfolio_cache import (
    cached_group_portfolio,
    cached_owner_portfolio,
    invalidate_group_portfolios,
)
from backend.config import config, demo_identity
from backend.logging_setup import sanitise_exception_traceback, sanitise_log_value
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory
from backend.routes._group_errors import raise_group_not_found
from backend.timeseries.cache import cache_only
from backend.utils.pricing_dates import PricingDateCalculator
from backend.utils.timeseries_helpers import resolve_date_range

try:
    from backend.common import risk
except ModuleNotFoundError:
    risk = None

logger = logging.getLogger(__name__)
router = APIRouter(tags=["portfolio"])
public_router = APIRouter(tags=["portfolio"])
oauth2_optional = OAuth2PasswordBearer(tokenUrl="token", auto_error=False)
_ALLOWED_DAYS = {1, 7, 30, 90, 365}

KEY_TICKER = constants.TICKER
KEY_MARKET_VALUE_GBP = constants.MARKET_VALUE_GBP
KEY_GAINERS = "gainers"
KEY_LOSERS = "losers"


def _coerce_owner_summary_entry(entry: OwnerSummaryRecord | Dict[str, Any] | None) -> OwnerSummaryRecord:
    """Accept typed or legacy dict owner summaries for helper callers."""

    if isinstance(entry, OwnerSummaryRecord):
        return entry
    payload = dict(entry or {})
    raw_full_name = payload.get("full_name")
    raw_email = payload.get("email")
    accounts = payload.get("accounts", [])

    return OwnerSummaryRecord.model_construct(
        owner=str(payload.get("owner", "")),
        accounts=list(accounts) if isinstance(accounts, list) else [],
        full_name=(raw_full_name.strip() if isinstance(raw_full_name, str) and raw_full_name.strip() else None),
        email=(raw_email.strip() if isinstance(raw_email, str) and raw_email.strip() else None),
        has_transactions_artifact=bool(payload.get("has_transactions_artifact", False)),
    )


def _coerce_person_metadata(meta: PersonMetadata | Dict[str, Any] | None) -> PersonMetadata | None:
    """Accept typed or legacy dict metadata for helper callers."""

    if meta is None or isinstance(meta, PersonMetadata):
        return meta
    return PersonMetadata.model_validate(meta)


# --------------------------------------------------------------
# Helpers
# --------------------------------------------------------------
def _resolve_pricing_date(as_of: str | None) -> dt.date | None:
    """Validate an ``as_of`` query parameter and return a pricing date."""

    if not as_of:
        return None

    try:
        candidate = dt.date.fromisoformat(as_of)
    except ValueError as exc:  # pragma: no cover - validation guard
        raise HTTPException(status_code=400, detail="Invalid as_of date") from exc

    if candidate > dt.date.today():
        raise HTTPException(status_code=400, detail="Date cannot be in the future")

    calc = PricingDateCalculator()
    return calc.resolve_weekday(candidate, forward=False)


def _build_group_portfolio_uncached(slug: str, pricing_date: dt.date | None) -> Dict[str, Any]:
    """Return a group portfolio, tolerating simplified test doubles."""

    builder = group_portfolio.build_group_portfolio
    kwargs: Dict[str, Any] = {}

    try:
        params = inspect.signature(builder).parameters
    except (TypeError, ValueError):  # pragma: no cover - defensive
        params = {}

    if pricing_date is not None and "pricing_date" in params:
        kwargs["pricing_date"] = pricing_date

    return builder(slug, **kwargs)


def _build_group_portfolio(slug: str, pricing_date: dt.date | None) -> Dict[str, Any]:
    """Return a group portfolio, served from cache while one is fresh.

    Every endpoint that needs the built portfolio goes through here rather
    than calling ``group_portfolio.build_group_portfolio`` itself, so one page
    load costs one build instead of one per endpoint. See
    ``backend/common/portfolio_cache.py`` for the TTL, the invalidation points
    and -- importantly -- why the key is not just ``(slug, pricing_date)``.
    """

    return cached_group_portfolio(
        slug,
        pricing_date,
        lambda: _build_group_portfolio_uncached(slug, pricing_date),
    )


# --------------------------------------------------------------
# Pydantic models for validation
# --------------------------------------------------------------
class OwnerSummary(BaseModel):
    owner: str
    full_name: str
    accounts: List[str]
    email: Optional[str] = None
    has_transactions_artifact: bool = False
    account_labels: Optional[Dict[str, str]] = None
    closed_accounts: Optional[Dict[str, str]] = None
    is_child: bool = False
    is_primary: bool = False

    @model_serializer(mode="wrap")
    def _omit_absent_fields(self, handler: SerializerFunctionWrapHandler):
        """Leave the optional fields out when they say nothing, as before they existed."""
        data = handler(self)
        for mapping in ("account_labels", "closed_accounts"):
            if data.get(mapping) is None:
                data.pop(mapping, None)
        for flag in ("is_child", "is_primary"):
            if not data.get(flag):
                data.pop(flag, None)
        return data


class GroupSummary(BaseModel):
    slug: str
    name: str
    members: List[str] = Field(default_factory=list)


class Mover(BaseModel):
    ticker: str
    name: str
    change_pct: float
    last_price_gbp: Optional[float] = None
    last_price_date: Optional[str] = None
    market_value_gbp: Optional[float] = None
    instrument_type: Optional[str] = None


class MoversResponse(BaseModel):
    gainers: List[Mover] = Field(default_factory=list)
    losers: List[Mover] = Field(default_factory=list)


class GroupExposureHolding(BaseModel):
    ticker: str
    total_value_gbp: float
    percentage_of_portfolio: float


class GroupExposureResponse(BaseModel):
    total_portfolio_value_gbp: float
    holdings: List[GroupExposureHolding] = Field(default_factory=list)


# --------------------------------------------------------------
# Simple lists
# --------------------------------------------------------------
_CONVENTIONAL_ACCOUNT_EXTRAS = (
    "brokerage",
    "isa",
    "savings",
    "approvals",
    "settings",
)
_TRANSACTIONS_SUFFIX = "_transactions"


def _default_demo_owner(identity: str | None = None) -> Dict[str, Any]:
    """Return a template summary for the configured demo identity."""

    identity = identity or demo_identity()
    display_name = identity.replace("-", " ").strip() if identity else "Demo"
    if not display_name:
        display_name = "Demo"
    return {
        "owner": identity,
        "full_name": display_name.title(),
        "accounts": list(_CONVENTIONAL_ACCOUNT_EXTRAS),
        "has_transactions_artifact": False,
    }


def _collect_account_stems(owner_dir: Optional[Path]) -> List[str]:
    """Return JSON account stems for ``owner_dir`` excluding metadata files."""

    if not owner_dir:
        return []

    def _score_variant(value: str) -> tuple[int, str]:
        if value.islower():
            return (3, value)
        if any(ch.isupper() for ch in value):
            return (2, value)
        return (1, value)

    try:
        entries = sorted(owner_dir.iterdir())
    except OSError:
        entries = []

    preferred: dict[str, str] = {}

    def _best_variant(stem: str, path: Path) -> str:
        candidate = stem
        score = _score_variant(candidate)

        try:
            resolved = path.resolve()
        except OSError:
            resolved = None
        else:
            if resolved.exists():
                resolved_stem = resolved.stem
                resolved_score = _score_variant(resolved_stem)
                if resolved_score > score:
                    candidate = resolved_stem
                    score = resolved_score
        return candidate.lower()

    for path in entries:
        if not path.is_file() or path.suffix.lower() != ".json":
            continue
        stem = path.stem
        lowered = stem.casefold()
        if lowered in ACCOUNT_METADATA_STEMS:
            continue
        if lowered.endswith(_TRANSACTIONS_SUFFIX):
            continue

        candidate = _best_variant(stem, path)
        existing = preferred.get(lowered)
        if not existing or _score_variant(candidate) > _score_variant(existing):
            preferred[lowered] = candidate

    stems = sorted(
        preferred.values(),
        key=lambda name: (
            name.casefold(),
            -_score_variant(name)[0],
            name,
        ),
    )

    return stems


def _has_transactions_artifact(owner_dir: Optional[Path], owner: str) -> bool:
    """Return ``True`` when ``owner_dir`` exposes a transactions export."""

    if not owner_dir:
        return False

    owner_slug = str(owner or "").strip()
    candidate_slugs: list[str] = []
    seen_slugs_cf: set[str] = set()
    if owner_slug:
        candidate_slugs.append(owner_slug)
        seen_slugs_cf.add(owner_slug.casefold())

    dir_name = owner_dir.name.strip() if owner_dir.name else ""
    dir_name_cf = dir_name.casefold() if dir_name else ""
    if dir_name and dir_name_cf not in seen_slugs_cf:
        candidate_slugs.append(dir_name)
        seen_slugs_cf.add(dir_name_cf)

    if not candidate_slugs:
        return False

    target_files = {f"{slug}{_TRANSACTIONS_SUFFIX}.json".casefold() for slug in candidate_slugs}
    target_dirs = {f"{slug}{_TRANSACTIONS_SUFFIX}".casefold() for slug in candidate_slugs}

    try:
        entries = list(owner_dir.iterdir())
    except OSError:
        entries = []

    for entry in entries:
        name_cf = entry.name.casefold()
        if name_cf in target_files and entry.is_file():
            return True
        if name_cf in target_dirs and entry.is_dir():
            return True

    return False


def _resolve_full_name(
    owner: str,
    entry: OwnerSummaryRecord | Dict[str, Any] | None,
    meta: PersonMetadata | Dict[str, Any] | None,
) -> str:
    """Determine the preferred display name for ``owner``."""

    entry_record = _coerce_owner_summary_entry(entry)
    meta_record = _coerce_person_metadata(meta)

    if entry_record.full_name:
        return entry_record.full_name

    if meta_record:
        for value in (meta_record.full_name, meta_record.display_name, meta_record.preferred_name, meta_record.owner):
            if isinstance(value, str) and value.strip():
                return value.strip()

    return owner


def _normalise_owner_entry(
    entry: OwnerSummaryRecord | Dict[str, Any] | None,
    accounts_root: Path,
    *,
    meta: PersonMetadata | None = None,
    include_conventional_extras: bool = True,
) -> Optional[Dict[str, Any]]:
    """Return a cleaned owner summary enriched with conventional accounts."""

    entry_record = _coerce_owner_summary_entry(entry)
    owner = entry_record.owner.strip()
    if not owner:
        return None

    owner_dir = resolve_owner_directory(accounts_root, owner)

    def _score_variant(value: str) -> tuple[int, str]:
        if value.isupper():
            return (3, value)
        if any(ch.isupper() for ch in value):
            return (2, value)
        return (1, value)

    accounts: List[str] = []
    seen: dict[str, int] = {}

    def _append(name: str, *, prefer_variant: bool) -> None:
        lowered = name.casefold()
        if lowered in seen:
            if not prefer_variant:
                return
            idx = seen[lowered]
            if _score_variant(name) > _score_variant(accounts[idx]):
                accounts[idx] = name
            return
        seen[lowered] = len(accounts)
        accounts.append(name)

    meta_provided = meta is not None

    sources = [
        (entry_record.accounts, False),
        (_collect_account_stems(owner_dir), True),
    ]

    for source, allow_variant in sources:
        if not isinstance(source, list):
            continue
        for candidate in source:
            if not isinstance(candidate, str):
                continue
            stripped = candidate.strip()
            if not stripped:
                continue
            _append(stripped, prefer_variant=allow_variant)

    if meta_provided and include_conventional_extras:
        for conventional in _CONVENTIONAL_ACCOUNT_EXTRAS:
            _append(conventional, prefer_variant=True)

    transactions_entry: Optional[str] = None
    if owner_dir:
        owner_slug = owner.strip()
        target = f"{owner_slug}{_TRANSACTIONS_SUFFIX}".casefold()
        try:
            for entry_path in owner_dir.iterdir():
                if entry_path.name.casefold() == target and entry_path.is_dir():
                    transactions_entry = entry_path.name
                    break
        except OSError:
            transactions_entry = None

    if transactions_entry:
        _append(transactions_entry, prefer_variant=True)

    resolved_meta = _coerce_person_metadata(meta)
    if resolved_meta is None:
        try:
            resolved_meta = _coerce_person_metadata(data_loader.load_person_metadata(owner, accounts_root))
        except Exception:  # pragma: no cover - metadata lookup failures are tolerated
            resolved_meta = PersonMetadata()

    summary: Dict[str, Any] = {
        "owner": owner,
        "full_name": _resolve_full_name(owner, entry, resolved_meta),
        "accounts": accounts,
    }

    for key, field in (("account_labels", "display_name"), ("closed_accounts", CLOSED_DATE_FIELD)):
        values = read_account_field(owner_dir, accounts, field)
        if values:
            summary[key] = values

    artifact_present = _has_transactions_artifact(owner_dir, owner)
    if not meta_provided:
        summary["has_transactions_artifact"] = artifact_present

    if resolved_meta and resolved_meta.email:
        summary["email"] = resolved_meta.email.strip()

    # Only the flag is exposed, never the date of birth.
    if resolved_meta and is_child_today(resolved_meta.dob):
        summary["is_child"] = True
    if resolved_meta and resolved_meta.primary is True:
        summary["is_primary"] = True

    return summary


def _resolve_demo_owner(accounts_root: Path) -> tuple[str, Path | None]:
    """Return the preferred demo identity and resolved directory."""

    for identity in data_loader.demo_identity_aliases():
        owner_dir = resolve_owner_directory(accounts_root, identity)
        if owner_dir:
            return identity, owner_dir
    identity = demo_identity()
    return identity, resolve_owner_directory(accounts_root, identity)


def _build_demo_summary(accounts_root: Path) -> Dict[str, Any]:
    """Construct an owner summary for the configured demo account."""

    identity, demo_dir = _resolve_demo_owner(accounts_root)
    accounts = _collect_account_stems(demo_dir)
    try:
        meta = data_loader.load_person_metadata(identity, accounts_root)
    except Exception:  # pragma: no cover - metadata lookup failures fall back to defaults
        meta = PersonMetadata()

    entry = OwnerSummaryRecord(owner=identity, accounts=accounts)
    summary = _normalise_owner_entry(
        entry,
        accounts_root,
        meta=meta,
        include_conventional_extras=False,
    )
    if summary:
        full_name = summary.get("full_name")
        if isinstance(full_name, str) and full_name.casefold() == identity.casefold():
            summary["full_name"] = _default_demo_owner(identity)["full_name"]
        summary["has_transactions_artifact"] = _has_transactions_artifact(demo_dir, identity)
        return summary
    fallback = _default_demo_owner(identity).copy()
    fallback["has_transactions_artifact"] = _has_transactions_artifact(demo_dir, identity)
    return fallback


def _list_owner_summaries(request: Request, current_user: Optional[str] = None) -> List[OwnerSummary]:
    """Return owner summaries enriched with conventional account entries."""

    accounts_root = resolve_accounts_root(request, allow_missing=True)

    raw_entries = data_loader.list_plots(accounts_root, current_user)
    summaries: List[Dict[str, Any]] = []

    for entry in raw_entries:
        normalised = _normalise_owner_entry(entry, accounts_root)
        if normalised:
            summaries.append(normalised)

    if is_packaged_mode() or owner_access_enforced_under_disable_auth():
        # The packaged app ships no demo accounts, so it must not invent a
        # synthetic one either: an empty install lists no owners and the SPA
        # sends the user to first-run setup (see backend/routes/setup.py).
        # The synthetic demo fallbacks below are for local/demo mode. With
        # owner access enforced (#11087) the listing is exactly the owners the
        # caller may read -- empty for a caller with none, or no identity.
        return [OwnerSummary(**summary) for summary in summaries]

    def _append_demo_summary() -> None:
        summaries.append(_build_demo_summary(accounts_root))

    if not summaries:
        _append_demo_summary()

    demo_aliases = {alias.lower() for alias in data_loader.demo_identity_aliases()}
    known = {summary["owner"].lower() for summary in summaries}
    if not known.intersection(demo_aliases):
        # When real owners already exist, add the demo owner only if it is on
        # disk (e.g. a demo directory whose slug doesn't match
        # ``demo_identity()``); otherwise this would surface a phantom owner
        # for data sets that avoid the reserved slug. One with no accounts
        # left stays listed so it can still be selected and removed (#11640).
        demo_summary = _build_demo_summary(accounts_root)
        if demo_summary.get("accounts") or resolve_owner_directory(accounts_root, demo_summary["owner"]):
            summaries.append(demo_summary)

    return [OwnerSummary(**summary) for summary in summaries]


if config.disable_auth:

    @router.get("/owners", response_model=List[OwnerSummary])
    def owners(request: Request) -> List[OwnerSummary]:
        """List available owners including demo defaults when necessary."""

        return _list_owner_summaries(request)

else:

    @router.get("/owners", response_model=List[OwnerSummary])
    def owners(request: Request, current_user: str = Depends(get_current_user)) -> List[OwnerSummary]:
        """List available owners including demo defaults when necessary."""

        return _list_owner_summaries(request, current_user)


@router.get("/groups", response_model=List[GroupSummary])
def groups():
    return group_portfolio.list_groups()


# --------------------------------------------------------------
# Owner / group portfolios
# --------------------------------------------------------------
@router.get("/portfolio/{owner}")
def portfolio(
    owner: str, request: Request, as_of: str | None = None, identity: Optional[str] = Depends(get_owner_check_identity)
):
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(identity, owner, accounts_root)
    pricing_date = _resolve_pricing_date(as_of)

    def build() -> dict:
        return portfolio_mod.build_owner_portfolio(owner, accounts_root, pricing_date=pricing_date)

    try:
        if pricing_date is not None:
            return build()
        # Built afresh, and kept for the forecast the same page asks for (#12122).
        return cached_owner_portfolio(owner, accounts_root, build, reuse_cached=False)
    except FileNotFoundError:
        log_owner_not_found(owner)
        raise HTTPException(status_code=404, detail="Owner not found")


@router.get("/portfolio/{owner}/sectors")
def portfolio_sectors(
    owner: str, request: Request, as_of: str | None = None, identity: Optional[str] = Depends(get_owner_check_identity)
):
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(identity, owner, accounts_root)
    pricing_date = _resolve_pricing_date(as_of)

    try:
        portfolio_data = portfolio_mod.build_owner_portfolio(owner, accounts_root, pricing_date=pricing_date)
    except FileNotFoundError:
        log_owner_not_found(owner)
        raise HTTPException(status_code=404, detail="Owner not found")

    # Page request: aggregation reads cached prices and FX only (#8028).
    with cache_only():
        return portfolio_utils.aggregate_by_sector(portfolio_data)


@router.get("/portfolio/{owner}/currencies")
def portfolio_currencies(
    owner: str, request: Request, as_of: str | None = None, identity: Optional[str] = Depends(get_owner_check_identity)
):
    """Exposure by quote currency (#9686); GBP-listed global funds count as GBP."""
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(identity, owner, accounts_root)
    pricing_date = _resolve_pricing_date(as_of)

    try:
        portfolio_data = portfolio_mod.build_owner_portfolio(owner, accounts_root, pricing_date=pricing_date)
    except FileNotFoundError:
        log_owner_not_found(owner)
        raise HTTPException(status_code=404, detail="Owner not found")

    # Page request: aggregation reads cached prices and FX only (#8028).
    with cache_only():
        return portfolio_utils.aggregate_by_currency(portfolio_data)


@router.get("/portfolio/{owner}/look-through")
def portfolio_look_through(
    owner: str,
    request: Request,
    as_of: str | None = None,
    holdings_limit: int = Query(look_through.DEFAULT_HOLDINGS_LIMIT, ge=0, le=look_through.MAX_HOLDINGS_LIMIT),
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Real exposure by country, sector and holding, looking through funds (#9974)."""
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(identity, owner, accounts_root)
    pricing_date = _resolve_pricing_date(as_of)

    try:
        portfolio_data = portfolio_mod.build_owner_portfolio(owner, accounts_root, pricing_date=pricing_date)
    except FileNotFoundError:
        log_owner_not_found(owner)
        raise HTTPException(status_code=404, detail="Owner not found")

    # Page request: aggregation reads cached prices and FX only (#8028).
    with cache_only():
        return look_through.compute_look_through(portfolio_data, holdings_limit)


@router.get("/var/{owner}")
def portfolio_var(
    owner: str,
    request: Request,
    identity: Optional[str] = Depends(get_owner_check_identity),
    days: int = 365,
    confidence: float = 0.95,
    exclude_cash: bool = False,
):
    require_core(risk, "Portfolio VaR")
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(identity, owner, accounts_root)
    try:
        var = risk.compute_portfolio_var(owner, days=days, confidence=confidence, include_cash=not exclude_cash)
    except FileNotFoundError:
        log_owner_not_found(owner)
        raise HTTPException(status_code=404, detail="Owner not found")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    calc = PricingDateCalculator()
    return {
        "owner": owner,
        "as_of": calc.reporting_date.isoformat(),
        "var": var,
    }


@router.get("/var/{owner}/breakdown")
def portfolio_var_breakdown(
    owner: str,
    request: Request,
    identity: Optional[str] = Depends(get_owner_check_identity),
    days: int = 365,
    confidence: float = 0.95,
    exclude_cash: bool = False,
    horizon_days: int = 1,
):
    require_core(risk, "Portfolio VaR")
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(identity, owner, accounts_root)
    try:
        var = risk.compute_portfolio_var(owner, days=days, confidence=confidence, include_cash=not exclude_cash)
        scenario_payload = risk.compute_portfolio_var_scenarios(
            owner,
            days=days,
            confidence=confidence,
            horizon_days=horizon_days,
            include_cash=not exclude_cash,
        )
        breakdown = risk.compute_portfolio_var_breakdown(
            owner,
            days=days,
            confidence=confidence,
            include_cash=not exclude_cash,
            scenario_date=scenario_payload.get("var_date"),
            horizon_days=horizon_days,
        )
    except FileNotFoundError:
        log_owner_not_found(owner)
        raise HTTPException(status_code=404, detail="Owner not found")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    calc = PricingDateCalculator()
    return {
        "owner": owner,
        "as_of": calc.reporting_date.isoformat(),
        "var": var,
        "breakdown": breakdown,
        "scenarios": scenario_payload.get("scenarios", []),
        "var_date": scenario_payload.get("var_date"),
        "var_loss_percent": scenario_payload.get("var_loss_percent"),
    }


@router.post("/var/{owner}/recompute")
def portfolio_var_recompute(
    owner: str,
    request: Request,
    identity: Optional[str] = Depends(get_owner_check_identity),
    days: int = 365,
    confidence: float = 0.95,
):
    require_core(risk, "Portfolio VaR")
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, owner)
    if owner_dir:
        owner = owner_dir.name
    ensure_owner_access(identity, owner, accounts_root)
    try:
        var = risk.compute_portfolio_var(owner, days=days, confidence=confidence)
    except FileNotFoundError:
        log_owner_not_found(owner)
        raise HTTPException(status_code=404, detail="Owner not found")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"owner": owner, "var": var}


@router.get("/portfolio-group/{slug}")
def portfolio_group(slug: str, as_of: str | None = None):
    try:
        pricing_date = _resolve_pricing_date(as_of)
        return _build_group_portfolio(slug, pricing_date)
    except data_loader.InvalidPayload:
        raise  # the app-wide handler logs it with the path and answers 500 (#11428)
    except Exception as exc:
        logger.warning("Failed to load group %s: %s", sanitise_log_value(slug), sanitise_log_value(exc))
        raise_group_not_found(exc)


# --------------------------------------------------------------
# Group-level aggregation
# --------------------------------------------------------------
def _normalise_filter_values(values: Optional[Sequence[str]]) -> set[str] | None:
    if values is None:
        return None
    if isinstance(values, str):
        values = [values]
    normalised = {str(value).strip().lower() for value in values if value is not None and str(value).strip()}
    return normalised or None


def _account_matches_filters(account: Dict[str, Any], filters: Dict[str, set[str]]) -> bool:
    for key, allowed_values in filters.items():
        value = account.get(key)
        if value is None:
            return False
        candidate = str(value).strip().lower()
        if candidate not in allowed_values:
            return False
    return True


@router.get("/portfolio-group/{slug}/instruments")
def group_instruments(
    slug: str,
    owner: Optional[Sequence[str]] = Query(
        None,
        description="Filter holdings to accounts owned by the provided slug(s).",
    ),
    account_type: Optional[Sequence[str]] = Query(
        None,
        description="Filter holdings to specific account type(s).",
    ),
    as_of: str | None = None,
):
    try:
        pricing_date = _resolve_pricing_date(as_of)
        gp = _build_group_portfolio(slug, pricing_date)
    except ValueError as exc:
        raise_group_not_found(exc)

    owner_filters = _normalise_filter_values(owner)
    account_type_filters = _normalise_filter_values(account_type)

    filters: Dict[str, set[str]] = {}
    if owner_filters:
        filters["owner"] = owner_filters
    if account_type_filters:
        filters["account_type"] = account_type_filters

    portfolio_for_aggregation: Dict[str, Any]
    if filters:
        filtered_accounts = [
            account for account in gp.get("accounts", []) if _account_matches_filters(account, filters)
        ]
        portfolio_for_aggregation = {**gp, "accounts": filtered_accounts}
    else:
        portfolio_for_aggregation = gp

    # Page request: aggregation reads cached prices and FX only (#8028).
    with cache_only():
        rows = portfolio_utils.aggregate_by_ticker(portfolio_for_aggregation)
    return _without_price_changes(rows) if as_of else rows


def _without_price_changes(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Blank the trailing % changes: they end today, so a dated request has none (#11628)."""
    return [{**row, **dict.fromkeys(PRICE_CHANGE_WINDOWS)} for row in rows]


@router.get("/portfolio-group/{slug}/sectors")
def group_sectors(slug: str, as_of: str | None = None):
    try:
        pricing_date = _resolve_pricing_date(as_of)
        gp = _build_group_portfolio(slug, pricing_date)
    except ValueError as exc:
        raise_group_not_found(exc)
    with cache_only():
        return portfolio_utils.aggregate_by_sector(gp)


@router.get("/portfolio-group/{slug}/regions")
def group_regions(slug: str, as_of: str | None = None):
    try:
        pricing_date = _resolve_pricing_date(as_of)
        gp = _build_group_portfolio(slug, pricing_date)
    except ValueError as exc:
        raise_group_not_found(exc)
    with cache_only():
        return portfolio_utils.aggregate_by_region(gp)


@router.get("/portfolio-group/{slug}/currencies")
def group_currencies(slug: str, as_of: str | None = None):
    """Exposure by quote currency (#9686); GBP-listed global funds count as GBP."""
    try:
        pricing_date = _resolve_pricing_date(as_of)
        gp = _build_group_portfolio(slug, pricing_date)
    except ValueError as exc:
        raise_group_not_found(exc)
    with cache_only():
        return portfolio_utils.aggregate_by_currency(gp)


@router.get("/portfolio-group/{slug}/look-through")
def group_look_through(
    slug: str,
    as_of: str | None = None,
    holdings_limit: int = Query(look_through.DEFAULT_HOLDINGS_LIMIT, ge=0, le=look_through.MAX_HOLDINGS_LIMIT),
):
    """Real exposure by country, sector and holding, looking through funds (#9974)."""
    try:
        pricing_date = _resolve_pricing_date(as_of)
        gp = _build_group_portfolio(slug, pricing_date)
    except ValueError as exc:
        raise_group_not_found(exc)
    with cache_only():
        return look_through.compute_look_through(gp, holdings_limit)


@router.get("/portfolio-group/{slug}/exposure", response_model=GroupExposureResponse)
def group_exposure(slug: str, as_of: str | None = None):
    pricing_date = _resolve_pricing_date(as_of)
    try:
        gp = _build_group_portfolio(slug, pricing_date)
    except ValueError as exc:
        raise_group_not_found(exc)
    return group_portfolio.aggregate_group_exposure(gp)


def _calculate_weights_and_market_values(
    summaries: Sequence[Dict[str, Any]],
) -> Tuple[List[str], Dict[str, float], Dict[str, float]]:
    tickers: List[str] = []
    seen_tickers_upper: set[str] = set()
    market_values: Dict[str, float] = {}
    bare_alias_source: Dict[str, str] = {}
    for s in summaries:
        t = s.get("ticker")
        if not t:
            continue
        ticker = str(t).strip()
        if not ticker:
            continue
        ticker_upper = ticker.upper()
        if ticker_upper not in seen_tickers_upper:
            tickers.append(ticker_upper)
            seen_tickers_upper.add(ticker_upper)
        mv = s.get("market_value_gbp")
        if mv is not None:
            mv_float = float(mv)
            bare = ticker_upper.split(".", 1)[0]
            market_values[ticker_upper] = market_values.get(ticker_upper, 0.0) + mv_float
            if bare != ticker_upper:
                alias_source = bare_alias_source.get(bare)
                if alias_source in (None, ticker_upper):
                    bare_alias_source[bare] = ticker_upper
                    market_values[bare] = market_values[ticker_upper]

    n = len(tickers)
    if n == 0:
        return tickers, {}, market_values
    equal_weight = 100.0 / n
    weights = {t: equal_weight for t in tickers}
    return tickers, weights, market_values


def _enrich_movers_with_market_values(
    movers: Dict[str, List[Dict[str, Any]]],
    market_values: Dict[str, float],
) -> Dict[str, List[Dict[str, Any]]]:
    for side in ("gainers", "losers"):
        for row in movers.get(side, []):
            mv = market_values.get(row["ticker"].upper())
            if mv is None:
                mv = market_values.get(row["ticker"].split(".")[0])
            row["market_value_gbp"] = mv
    return movers


@router.get(
    "/portfolio-group/{slug}/movers",
    response_model=MoversResponse,
)
def group_movers(
    slug: str,
    days: int = Query(1, description="Lookback window"),
    limit: int = Query(10, description="Max results per side", le=100),
    min_weight: float = Query(0.0, description="Exclude positions below this percent"),
):
    if days not in _ALLOWED_DAYS:
        raise HTTPException(status_code=400, detail="Invalid days")
    try:
        summaries = instrument_api.instrument_summaries_for_group(slug)
    except data_loader.InvalidPayload:
        raise  # the app-wide handler logs it with the path and answers 500 (#11428)
    except Exception as exc:
        logger.warning(
            "Failed to load instrument summaries for group %s: %s",
            sanitise_log_value(slug),
            sanitise_log_value(exc),
        )
        raise_group_not_found(exc)

    tickers, weight_map, market_values = _calculate_weights_and_market_values(summaries)
    total_mv = sum(float(s.get("market_value_gbp") or 0.0) for s in summaries)

    if not tickers:
        return {KEY_GAINERS: [], KEY_LOSERS: []}

    if total_mv:
        weight_map = {t: (market_values.get(t.upper(), 0.0) / total_mv * 100.0) for t in tickers}

    movers = instrument_api.top_movers(
        tickers,
        days,
        limit,
        min_weight=min_weight,
        weights=weight_map,
    )

    return _enrich_movers_with_market_values(movers, market_values)


@router.get("/account/{owner}/{account}")
def get_account(
    owner: str, account: str, request: Request, identity: Optional[str] = Depends(get_owner_check_identity)
):
    root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(root, owner)
    ensure_owner_access(identity, owner_dir.name if owner_dir else owner, root)

    try:
        data = data_loader.load_account_record(owner, account, root).model_dump(exclude_unset=True)
    except data_loader.ProviderUnavailable as exc:
        logger.warning(
            "portfolio.account_provider_unavailable; traceback: %s",
            sanitise_exception_traceback(exc),
            extra={
                "event": "portfolio.account_provider_unavailable",
                "owner": sanitise_log_value(owner),
                "account": sanitise_log_value(account),
            },
        )
        raise HTTPException(status_code=503, detail="Account data provider unavailable") from exc
    except data_loader.InvalidPayload as exc:
        logger.warning(
            "portfolio.account_invalid_payload; traceback: %s",
            sanitise_exception_traceback(exc),
            extra={
                "event": "portfolio.account_invalid_payload",
                "owner": sanitise_log_value(owner),
                "account": sanitise_log_value(account),
            },
        )
        raise HTTPException(status_code=502, detail="Account data payload is invalid") from exc
    except FileNotFoundError:
        # resolve_owner_directory uses safe_join internally (backend/routes/_accounts.py)
        # and returns None for any traversal attempt (e.g. "../evil"), so a None result
        # here means either a legitimate missing owner or a blocked traversal — both
        # map to HTTP 404 below, avoiding information leakage.
        owner_dir = resolve_owner_directory(root, owner)

        if owner_dir is None:
            fallback_paths = data_loader.resolve_paths(None, None)
            owner_dir = resolve_owner_directory(fallback_paths.accounts_root, owner)

        if owner_dir is None:
            raise HTTPException(status_code=404, detail="Account not found")

        match = next(
            (f.stem for f in owner_dir.glob("*.json") if f.stem.lower() == account.lower()),
            None,
        )
        if not match:
            raise HTTPException(status_code=404, detail="Account not found")
        try:
            data = data_loader.load_account_record(owner_dir.name, match, owner_dir.parent).model_dump(
                exclude_unset=True
            )
        except data_loader.ProviderUnavailable as exc:
            raise HTTPException(status_code=503, detail="Account data provider unavailable") from exc
        except data_loader.InvalidPayload as exc:
            raise HTTPException(status_code=502, detail="Account data payload is invalid") from exc
        account = match

    original_account_field = data.get("account")
    holdings = data.pop("holdings", data.pop("approvals", [])) or []
    account_type_value = data.get("account_type")

    data["holdings"] = holdings
    display_type: str | None = None
    if isinstance(account_type_value, str) and account_type_value.strip():
        display_type = account_type_value.strip()

    if display_type and display_type.lower() != account.lower() and original_account_field is None:
        data["account_display_type"] = display_type
        data["account_type"] = account
    else:
        data["account_type"] = display_type or account

    return data


@router.get("/portfolio-group/{slug}/instrument/{ticker}")
def instrument_detail(
    slug: str,
    ticker: str,
    start_date: Annotated[Optional[dt.date], Query(description="Inclusive start date (YYYY-MM-DD)")] = None,
    end_date: Annotated[Optional[dt.date], Query(description="Inclusive end date (YYYY-MM-DD)")] = None,
):
    """Return prices and positions for one instrument within a portfolio group.

    Date-range semantics
    --------------------
    When neither *start_date* nor *end_date* is supplied the window defaults
    to the 365 calendar days ending **yesterday** (``resolve_date_range``
    defaults to yesterday, not today — this differs intentionally from the
    ``/instrument`` endpoint which anchors to today).

    *start_date* and *end_date* are always resolved to concrete dates before
    being forwarded to ``timeseries_for_ticker`` so the guard
    ``start > end`` and the actual data fetch use the same window.

    Positions scope
    ---------------
    ``positions_for_ticker`` returns current holdings (a portfolio snapshot).
    Positions are not date-bounded by *start_date*/*end_date* — those params
    control only the price-series window.  A position exists or it doesn't;
    there is no historical positions API here.
    """
    resolved_start, resolved_end = resolve_date_range(365, start_date=start_date, end_date=end_date)
    if resolved_start > resolved_end:
        raise HTTPException(status_code=400, detail="start_date must not be after end_date")
    try:
        series = instrument_api.timeseries_for_ticker(ticker, start_date=resolved_start, end_date=resolved_end)
        prices_list = series.get("prices", [])
        positions_list = instrument_api.positions_for_ticker(slug, ticker)
    except Exception:
        raise HTTPException(status_code=404, detail="Instrument not found")

    if not prices_list and not positions_list:
        raise HTTPException(status_code=404, detail="Instrument not found")

    return {"prices": prices_list, "mini": series.get("mini", {}), "positions": positions_list}


def _run_background_refresh(run: refresh_single_flight.RefreshRun) -> None:
    try:
        refresh_single_flight.execute(run, lambda: prices.run_price_refresh(include_extra=False))
    except Exception as exc:  # recorded on the run for the progress poll
        logger.error("Background price refresh failed: %s", sanitise_exception_traceback(exc))


def _start_background_refresh() -> dict:
    """Start (or join) a refresh and return at once; poll the progress route for its end."""
    # Never blocks: any run in progress covers a held-and-watched request.
    run, owner = refresh_single_flight.begin(include_extra=False)
    run.when_succeeded(invalidate_group_portfolios)
    if owner:
        # Copy the context so owner discovery still sees the request's user.
        context = contextvars.copy_context()
        try:
            threading.Thread(target=context.run, args=(_run_background_refresh, run), daemon=True).start()
        except Exception as exc:
            refresh_single_flight.abandon(run, exc)
            raise
    return {"status": "running", "run_id": run.id, "joined": not owner}


async def _do_refresh_prices(wait: bool = True) -> dict:
    logger.info("Refreshing prices via /prices/refresh")
    # A Lambda is frozen once it responds, so a background run would stall there.
    if not wait and not os.getenv("AWS_LAMBDA_FUNCTION_NAME"):
        return _start_background_refresh()
    result = await asyncio.to_thread(prices.refresh_prices, include_extra=False)
    # Every cached group portfolio was valued at the old prices, so a refresh
    # that left them in place would return "ok" and change nothing the user
    # can see for up to the TTL.
    invalidate_group_portfolios()
    return {"status": "ok", **result}


@router.get("/prices/refresh", operation_id="refresh_prices_get")
async def refresh_prices_get(wait: bool = True):
    return await _do_refresh_prices(wait)


@router.post("/prices/refresh", operation_id="refresh_prices_post")
async def refresh_prices_post(wait: bool = True):
    """Refresh held and watched prices. ``wait=false`` returns while it runs."""
    return await _do_refresh_prices(wait)


@router.get("/prices/refresh/progress", operation_id="refresh_prices_progress")
async def refresh_prices_progress(run_id: Optional[str] = None):
    """Poll-friendly status for an in-flight ``/prices/refresh`` job.

    Read-only and side-effect-free, unlike ``/prices/refresh`` itself. With
    ``run_id`` (from ``wait=false``) also reports how that run stands; ``unknown``
    means this process has no record of it, e.g. after a restart.
    """
    progress: Dict[str, Any] = dict(refresh_progress.snapshot())
    if run_id is not None:
        run = refresh_single_flight.get_run(run_id)
        state = run.state if run else "unknown"
        timestamp = run.result.get("timestamp") if run and state == "ok" and run.result else None
        progress["run"] = {"state": state, "timestamp": timestamp}
    return progress


@router.get("/prices/live", operation_id="prices_live_get")
async def prices_live(
    tickers: Annotated[
        Optional[str],
        Query(description="Comma-separated tickers, e.g. HFEL.L,VOD.L. Defaults to the full portfolio universe."),
    ] = None,
):
    """Return live and stored/last-known prices side by side for each ticker.

    Unlike ``get_price_snapshot`` (which collapses live and stored prices into
    a single ``last_price`` fallback), this endpoint surfaces both values so
    callers can compare them directly.
    """
    ticker_list = (
        [t.strip() for t in tickers.split(",") if t.strip()] if tickers else portfolio_utils.list_all_unique_tickers()
    )

    live = await asyncio.to_thread(holding_utils.load_live_prices, ticker_list)
    stored = await asyncio.to_thread(holding_utils.load_latest_prices, ticker_list)
    now = dt.datetime.now(dt.timezone.utc)

    result: Dict[str, Dict[str, Any]] = {}
    for ticker in ticker_list:
        live_info = live.get(ticker.upper())
        live_price = live_info.get("price") if live_info else None
        ts = live_info.get("timestamp") if live_info else None
        is_stale = (now - ts) > dt.timedelta(minutes=15) if ts else True

        result[ticker] = {
            "live_price": float(live_price) if live_price is not None else None,
            "stored_price": stored.get(ticker),
            "last_price_time": ts.isoformat().replace("+00:00", "Z") if ts else None,
            "is_stale": is_stale,
        }

    return {"prices": result}


# Bounds one poll to a dashboard's worth of tickers (one provider call each).
MAX_LIVE_QUOTE_TICKERS = 100


@router.get("/prices/live/quotes", operation_id="prices_live_quotes_get")
async def prices_live_quotes(
    tickers: Annotated[str, Query(description="Comma-separated tickers, e.g. ADBE.N,VOD.L.")],
):
    """Intraday quotes for ``tickers``, scaled exactly like the stored closes.

    Each quote carries ``price`` in the units of the instrument's historical
    ``close`` (scaling override applied, no FX) and ``price_gbp`` in the units
    of its ``close_gbp`` / holding price, so a page can show it beside either.
    Tickers with no quote are omitted; the map is empty in offline mode.
    """
    ticker_list = list(dict.fromkeys(t.strip().upper() for t in tickers.split(",") if t.strip()))
    if len(ticker_list) > MAX_LIVE_QUOTE_TICKERS:
        raise HTTPException(status_code=400, detail=f"At most {MAX_LIVE_QUOTE_TICKERS} tickers per request")
    quotes = await asyncio.to_thread(live_prices.load_live_quotes, ticker_list)
    return {
        "quotes": {
            full: {**quote, "timestamp": quote["timestamp"].isoformat().replace("+00:00", "Z")}
            for full, quote in quotes.items()
        }
    }
