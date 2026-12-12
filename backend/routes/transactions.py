from __future__ import annotations

import json
import logging
import math
import os
import re
from contextlib import contextmanager
from dataclasses import asdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from enum import Enum, auto
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Literal, Mapping, Optional, Tuple, get_args

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic_core import PydanticCustomError

from backend import importers
from backend.auth import get_active_user, get_owner_check_identity
from backend.common import data_loader, moneyhub_tokens
from backend.common.account_currency import (
    NON_STERLING_LEDGER_DETAIL,
    UnsupportedCurrencyError,
    account_currency,
    is_sterling_account,
    requested_currency,
    with_cash_balance,
)
from backend.common.account_holdings import (
    load_account_holdings_file,
    normalise_account_file_name,
    read_store_holdings,
)
from backend.common.account_identity import (
    BALANCE_CHECKED_FIELD,
    CASH_ISA_KIND,
    CLOSED_DATE_FIELD,
    DISPLAY_NAME_MAX_LENGTH,
    INTEREST_DAY_FIELD,
    INTEREST_RATE_FIELD,
    ISA_ACCOUNT_TYPE,
    ISA_KIND_NAMES,
    METADATA_FIELDS,
    IsaKind,
    account_ids,
    account_metadata,
    account_type_group,
    default_display_name,
    holds_anything,
    is_cash_only_account,
    is_closed,
    is_instrument_row,
    next_account_id,
)
from backend.common.account_models import is_account_file_stem
from backend.common.account_providers import (
    PROVIDER_NAME_MAX_LENGTH,
    confirm_provider,
    discard_unused_provider,
    ensure_provider,
    ensure_provider_with_status,
)
from backend.common.accounts_store import (
    LocalAccountsStore,
    S3AccountsStore,
)
from backend.common.admin import is_admin_identity
from backend.common.authz import ensure_owner_access
from backend.common.cash_kind import CASH_KINDS, classify_cash_kind, is_isa_account, is_pension_account
from backend.common.cash_tickers import is_cash_ticker
from backend.common.core_optional import require_core
from backend.common.cost_basis_import import (
    CostBasisCsvError,
    PurchaseLot,
    parse_purchase_lots,
    plan_cost_basis_lots,
    plan_cost_estimate,
)
from backend.common.currency import CurrencyNormaliser
from backend.common.dividend_attribution import AttributionError, attribute_booked_dividend, mark_attribution_only
from backend.common.holdings_rebuild import COST_BASIS_ESTIMATE_SOURCE, COST_ESTIMATE_FLAG
from backend.common.import_runs import RowOutcome, outcome_from_row, record_import_run, safe_source_name
from backend.common.instruments import get_instrument_meta
from backend.common.ledger_transfers import OPENING_BALANCE_REASON as OPENING_BALANCE_REASON
from backend.common.ledger_transfers import SET_HOLDING_REASON as SET_HOLDING_REASON
from backend.common.ledger_transfers import find_transactions_account
from backend.common.ledger_transfers import offset_transaction as _opening_balance_transaction
from backend.common.ledger_transfers import replayed_units as _replayed_units
from backend.common.portfolio import is_trade
from backend.common.prices import get_price_gbp
from backend.common.realised_gains import compute_disposal_gains
from backend.common.ticker_utils import canonical_ticker, normalise_filter_ticker, split_ticker
from backend.common.trade_fees import FEE_BREAKDOWN_FIELDS, breakdown_error
from backend.config import config
from backend.integrations.moneyhub_api import MoneyhubClient, MoneyhubNotConfiguredError
from backend.interest import bot as interest_bot
from backend.interest.accrual import (
    GENERATED_LEDGER_FIELDS,
    INTEREST_DAY_MAX,
    INTEREST_DAY_MIN,
    INTEREST_RATE_MAX_PCT,
    INTEREST_RATE_MIN_PCT,
)
from backend.interest.generate import InterestError, generate_interest
from backend.logging_setup import sanitise_log_value
from backend.routes._accounts import resolve_accounts_root
from backend.utils import update_holdings_from_csv

try:
    from backend.common import compliance
except ModuleNotFoundError:
    compliance = None

router = APIRouter(tags=["transactions"])
logger = logging.getLogger(__name__)

# resolve_writable_store() has always lived in this module (never in
# data_loader.py); this flag dedupes its missing-DATA_BUCKET warning to
# once per process without touching any other call site.
_warned_missing_data_bucket = False
_moneyhub_client_instance: MoneyhubClient | None = None


def _moneyhub_configured() -> bool:
    """Whether Moneyhub OAuth client credentials are present in the environment."""
    return bool(os.environ.get("MONEYHUB_CLIENT_ID")) and bool(os.environ.get("MONEYHUB_CLIENT_SECRET"))


def check_moneyhub_configured() -> None:
    """Warn (not raise) at startup if Moneyhub credentials are missing.

    Previously the startup lifecycle called ``_get_moneyhub_client()``
    directly, which raised ``RuntimeError`` when credentials were unset and
    crashed the whole app -- taking down every route, not just Moneyhub's
    (#5729). Moneyhub live-API import is an optional feature, so a missing
    credential pair should only disable that feature; the client is still
    built lazily by ``_get_moneyhub_client()`` on first real use.
    """
    if not _moneyhub_configured() and not os.getenv("TESTING"):
        logger.warning(
            "MONEYHUB_CLIENT_ID and/or MONEYHUB_CLIENT_SECRET not set; "
            "Moneyhub live-API transaction import will be unavailable"
        )


def _get_moneyhub_client() -> MoneyhubClient:
    """Return the process-wide Moneyhub client, creating it on first use.

    Raises:
        MoneyhubNotConfiguredError: if credentials are unset (and not in
            ``TESTING`` mode). The application-wide exception handler turns
            this into a 503 response for every request path that creates the
            client.
    """
    global _moneyhub_client_instance

    if _moneyhub_client_instance is None:
        client_id = os.environ.get("MONEYHUB_CLIENT_ID")
        client_secret = os.environ.get("MONEYHUB_CLIENT_SECRET")
        if (not client_id or not client_secret) and not os.getenv("TESTING"):
            raise MoneyhubNotConfiguredError("MONEYHUB_CLIENT_ID and MONEYHUB_CLIENT_SECRET must be set")
        _moneyhub_client_instance = MoneyhubClient(
            client_id=client_id or "",
            client_secret=client_secret or "",
            base_url=os.environ.get("MONEYHUB_BASE_URL", "https://api.moneyhub.co.uk"),
        )
    return _moneyhub_client_instance


# Set only by the dividend refresh bot (#11086), or by the cost estimate route
# (``cost_estimate``, #10095), never taken from a request body.
# Every write route excludes these: create, import, and the PUT update, which
# keeps whatever the stored row already has (#11097).
# A body that sends them gets a normal response with the fields dropped, not a
# 4xx (#11143). The body models ignore every unknown key, and GET returns rows
# that carry these flags, so a client that edits a row it just read must not be
# rejected for sending them back.
# ``attributed_sweep`` (#10060) is likewise set only by the attribute-dividend
# route, never taken from a body.
# The generated-interest provenance (#11617) is written only by
# backend.interest.generate, so an imported row never carries it either.
_BOT_ONLY_FIELDS = frozenset(
    {"estimated", "attribution_only", "attributed_sweep", COST_ESTIMATE_FLAG, *GENERATED_LEDGER_FIELDS}
)


# Far above any real balance; keeps a typo from overflowing totals.
CASH_BALANCE_MAX = 1_000_000_000_000


class Transaction(BaseModel):
    """Simple representation of a transaction record."""

    owner: str
    account: str
    id: str | None = None
    external_id: str | None = None
    date: str | None = None
    ticker: str | None = None
    type: str | None = None
    # What a cash movement is: one of backend.common.cash_kind.CASH_KINDS
    # (personal_contribution, tax_relief, employer_contribution, transfer_in,
    # isa_subscription, isa_transfer_in, withdrawal, interest, fee), or None
    # when not classified (#10797). Moneyhub API rows keep the legacy "account".
    kind: str | None = None
    amount_minor: float | None = None
    currency: str | None = None
    security_ref: str | None = None
    price_gbp: float | None = None
    price: float | None = None
    shares: float | None = None
    units: float | None = None
    # ``fees`` is the trade's total charge; ``stamp_duty`` and ``fx_charge``
    # (GBP) are optional parts of it, never added to it (#10493).
    fees: float | None = None
    stamp_duty: float | None = None
    fx_charge: float | None = None
    comments: str | None = None
    reason: str | None = None
    reason_to_buy: str | None = None
    synthetic: bool = False
    # A dividend refresh estimate, and whether booked income covers it so it
    # only attributes income to a holding (#11086).
    estimated: bool = False
    attribution_only: bool = False
    # A per-ticker part of a booked income sweep, attributed by the owner (#10060).
    attributed_sweep: bool = False
    # Written only by POST /holdings/cost-basis/estimate (#10095): the price is
    # the market price when the estimate was made, not a purchase price.
    cost_estimate: bool = False
    # Written only by interest generation (#11617); declared so reads keep it.
    generated_interest: bool = False
    generated_interest_rate: float | None = None
    generated_interest_period: str | None = None
    instrument_name: str | None = None
    # Derived on read for SELL transactions (Section 104 average cost); never stored.
    realised_gain_gbp: float | None = None
    cost_basis_gbp: float | None = None
    proceeds_gbp: float | None = None
    unmatched_units: float | None = None

    model_config = ConfigDict(extra="ignore", allow_inf_nan=True)


_SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_ID_RE = re.compile(r"^(?P<owner>[A-Za-z0-9_-]+):(?P<account>[A-Za-z0-9_-]+):(?P<index>\d+)$")


AccountsStore = "LocalAccountsStore | S3AccountsStore"


class _RootResolution(Enum):
    """Three-state resolution of a local accounts root."""

    WRITABLE = auto()
    GLOBAL_READONLY = auto()
    NONE = auto()


def _global_demo_root() -> Optional[Path]:
    """Return the resolved bundled demo accounts root (``data/accounts``), if resolvable."""
    try:
        return data_loader.resolve_paths(None, None).accounts_root.resolve()
    except Exception:
        # Returning None disables the read-only guard for the demo dataset in
        # _resolve_local_root, so make the failure visible rather than silent.
        logger.warning(
            "Could not resolve the bundled demo accounts root; demo data write protection is disabled",
            exc_info=True,
        )
        return None


def _resolve_local_root(request: Request) -> Tuple[Optional[Path], _RootResolution]:
    """Resolve the on-disk accounts root for ``request``.

    Returns ``(root, kind)`` where *kind* is one of
    ``_RootResolution.WRITABLE`` (local writable root),
    ``_RootResolution.GLOBAL_READONLY`` (resolves to the shared/global demo
    dataset), or ``_RootResolution.NONE`` (no accounts root configured at all).
    """
    state_value = getattr(request.app.state, "accounts_root", None)
    state_is_global = getattr(request.app.state, "accounts_root_is_global", False)
    if state_value:
        try:
            state_path = Path(state_value).expanduser()
        except (TypeError, ValueError, OSError):
            state_path = None
        else:
            if state_path.exists() and not state_is_global:
                resolved_state = state_path.resolve()
                # ``resolve_accounts_root`` clears ``accounts_root_is_global``
                # whenever the cached root exists, including after it fell back
                # to the bundled demo dataset, so the flag alone can't be
                # trusted: never treat the repo's demo data dir as writable.
                if resolved_state == _global_demo_root():
                    return resolved_state, _RootResolution.GLOBAL_READONLY
                request.app.state.accounts_root = resolved_state
                request.app.state.accounts_root_is_global = False
                return resolved_state, _RootResolution.WRITABLE

    configured_root = getattr(config, "accounts_root", None)
    if not configured_root:
        return None, _RootResolution.NONE

    try:
        configured_path = Path(configured_root).expanduser()
    except (TypeError, ValueError, OSError):
        return None, _RootResolution.NONE

    if not configured_path.exists():
        return configured_path, _RootResolution.NONE

    global_root = _global_demo_root()
    if global_root is not None:
        try:
            configured_resolved = configured_path.resolve()
        except FileNotFoundError:
            configured_resolved = configured_path
        if configured_resolved == global_root:
            return configured_resolved, _RootResolution.GLOBAL_READONLY

    try:
        resolved = resolve_accounts_root(request)
    except FileNotFoundError:  # pragma: no cover - defensive
        return None, _RootResolution.NONE

    if state_is_global or getattr(request.app.state, "accounts_root_is_global", False):
        return resolved, _RootResolution.GLOBAL_READONLY

    if not resolved.exists():
        return resolved, _RootResolution.NONE

    return resolved, _RootResolution.WRITABLE


def resolve_writable_store(
    request: Request,
) -> "tuple[AccountsStore, _RootResolution]":
    """Return ``(store, kind)`` for ``request``.

    In the deployed AWS environment writes target a dedicated, non-global S3
    prefix (separate from the read-only ``accounts/`` demo data).  Locally the
    on-disk accounts root is used, flagged ``is_global`` when it resolves to the
    shared demo dataset so write handlers refuse to mutate it.
    """
    global _warned_missing_data_bucket
    if getattr(config, "app_env", None) == "aws":
        bucket = os.getenv(data_loader.DATA_BUCKET_ENV)
        if bucket:
            return S3AccountsStore(bucket=bucket), _RootResolution.WRITABLE
        if not _warned_missing_data_bucket:
            logger.warning(
                "%s is not set; falling back to local accounts store.",
                sanitise_log_value(data_loader.DATA_BUCKET_ENV),
            )
            _warned_missing_data_bucket = True
    root, kind = _resolve_local_root(request)
    is_global = kind is not _RootResolution.WRITABLE
    return LocalAccountsStore(root=root, is_global=is_global), kind


def _store_disabled_detail(kind: _RootResolution) -> str:
    """Return the 400 detail for a write against a non-writable store."""
    if kind is _RootResolution.NONE:
        return "Create an account to enable manual holdings and " "transaction writes."
    return "Accounts root not configured"


def _require_writable_store(request: Request) -> "AccountsStore":
    """Resolve the writable store, raising a clear 400 when writes are disabled."""
    store, kind = resolve_writable_store(request)
    if getattr(store, "is_global", False):
        raise HTTPException(status_code=400, detail=_store_disabled_detail(kind))
    return store


def _global_accounts_root() -> Optional[Path]:
    """Return the read-only global/demo accounts root for read merges, if any."""
    for args in ((config.repo_root, config.accounts_root), (None, None)):
        try:
            root = data_loader.resolve_paths(*args).accounts_root
        except Exception:
            continue
        if root and root.exists():
            return root.resolve()
    return None


# Trade types a manually entered transaction may carry. The holdings rebuild
# (backend.common.holdings_rebuild) ignores rows without a recognised type, so
# every manual entry must be typed for it to affect positions.
ManualTradeType = Literal["BUY", "SELL"]
# Cash rows a manual entry may add (e.g. an INTEREST row accepted from a
# statement reconciliation, #10474). They carry a positive ``amount_minor``
# in pence instead of price/units; the type gives the direction.
ManualCashType = Literal["DEPOSIT", "WITHDRAWAL", "DIVIDEND", "INTEREST", "FEES"]


def _reject_generated_ledger_fields(data: Any) -> Any:
    """Reject generated-interest provenance fields on a manual body (#11617).

    ``backend.interest.generate`` is the only writer of those fields. Accepting
    them here would let a client pass a row off as generated interest, and a
    later edit strip the marker from one that is.
    """
    if isinstance(data, Mapping):
        found = sorted(GENERATED_LEDGER_FIELDS.intersection(data))
        if found:
            # A custom error, not ValueError: its context carries no exception
            # object, so the 422 response stays JSON-serialisable.
            raise PydanticCustomError(
                "generated_interest_field",
                "{fields} is set by interest generation, not by a manual entry",
                {"fields": ", ".join(found)},
            )
    return data


def _check_cash_kind(kind: Optional[str]) -> Optional[str]:
    """Reject a ``kind`` outside :data:`CASH_KINDS`; blank means "not given" (#12197)."""
    if kind is None or not kind.strip():
        return None
    cleaned = kind.strip()
    if cleaned not in CASH_KINDS:
        raise PydanticCustomError("cash_kind", f"kind must be one of: {', '.join(sorted(CASH_KINDS))}")
    return cleaned


class TransactionCreate(BaseModel):
    owner: str
    account: str
    # Required for BUY/SELL (checked in ``create_transaction``); optional on a
    # cash row, where it links e.g. a DIVIDEND to its instrument.
    ticker: Optional[str] = None
    date: date
    type: ManualTradeType | ManualCashType = "BUY"
    price_gbp: Optional[float] = Field(default=None, gt=0)
    units: Optional[float] = Field(default=None, gt=0)
    amount_minor: Optional[int] = Field(default=None, gt=0)
    # Same constraint as ``TransactionUpdate.fees`` (#11268); omitted stays unknown, not 0.
    fees: Optional[float] = Field(default=None, ge=0)
    # Parts of ``fees`` (GBP), not added to it; see backend.common.trade_fees.
    stamp_duty: Optional[float] = Field(default=None, ge=0)
    fx_charge: Optional[float] = Field(default=None, ge=0)
    comments: Optional[str] = None
    reason: Optional[str] = None
    external_id: Optional[str] = None
    # What a cash movement is (backend.common.cash_kind.CASH_KINDS). Cash rows
    # only; omitted keeps the comment-rule fallback (#12197).
    kind: Optional[str] = None

    @model_validator(mode="before")
    @classmethod
    def _reject_generated_fields(cls, data: Any) -> Any:
        return _reject_generated_ledger_fields(data)

    @field_validator("kind")
    @classmethod
    def _valid_kind(cls, value: Optional[str]) -> Optional[str]:
        return _check_cash_kind(value)

    @model_validator(mode="after")
    def _check_fee_breakdown(self) -> "TransactionCreate":
        _raise_on_breakdown_error(self.fees, self.stamp_duty, self.fx_charge)
        if self.kind and self.type in get_args(ManualTradeType):
            raise PydanticCustomError("cash_kind", "kind applies to cash transactions only")
        return self


def _raise_on_breakdown_error(fees: Any, stamp_duty: Any, fx_charge: Any) -> None:
    """Reject a stamp duty / FX breakdown that does not fit within ``fees`` (#10493)."""
    error = breakdown_error(fees, stamp_duty, fx_charge)
    if error:
        # A custom error, not ValueError: its context carries no exception
        # object, so the 422 response stays JSON-serialisable.
        raise PydanticCustomError("fee_breakdown", error)


_Date = date


class TransactionUpdate(BaseModel):
    """Body for ``PUT /transactions/{id}``.

    Trade-shaped fields are optional here because a non-trade row (e.g. an
    imported DIVIDEND) keeps its stored values for them; for a BUY/SELL or
    untyped row ``update_transaction`` still requires them (#8193).
    """

    owner: str
    account: str
    ticker: Optional[str] = None
    # ``_Date``, not ``date``: the field name would shadow the type here.
    date: Optional[_Date] = None
    # Omitted means "keep the stored type", so editing an imported row of
    # another type (e.g. DIVIDEND) does not silently turn it into a BUY.
    type: Optional[ManualTradeType] = None
    price_gbp: Optional[float] = Field(default=None, gt=0)
    units: Optional[float] = Field(default=None, gt=0)
    # A cash row's amount, so a cash movement can be edited without resending
    # its type (which would demand the trade fields, #11615).
    amount_minor: Optional[int] = Field(default=None, gt=0)
    fees: Optional[float] = Field(default=None, ge=0)
    # Omitted keeps the stored value while ``fees`` is unchanged; a new
    # ``fees`` drops an omitted part, as the old split no longer applies.
    stamp_duty: Optional[float] = Field(default=None, ge=0)
    fx_charge: Optional[float] = Field(default=None, ge=0)
    comments: Optional[str] = None
    reason: Optional[str] = None
    external_id: Optional[str] = None
    # Set or change a cash row's kind; omitted keeps the stored one, an explicit
    # null or blank clears it back to the comment-rule fallback (#12197).
    kind: Optional[str] = None

    @model_validator(mode="before")
    @classmethod
    def _reject_generated_fields(cls, data: Any) -> Any:
        return _reject_generated_ledger_fields(data)

    @field_validator("kind")
    @classmethod
    def _valid_kind(cls, value: Optional[str]) -> Optional[str]:
        return _check_cash_kind(value)

    @model_validator(mode="after")
    def _check_fee_breakdown(self) -> "TransactionUpdate":
        _raise_on_breakdown_error(self.fees, self.stamp_duty, self.fx_charge)
        return self


class TransactionSplit(BaseModel):
    """Split one transaction in two; ``units`` is the size of the first part."""

    units: float = Field(gt=0)


class DividendAttributionPart(BaseModel):
    ticker: str = Field(min_length=1, max_length=40)
    amount_minor: int = Field(gt=0)


class DividendAttribution(BaseModel):
    """Body for ``POST /transactions/{id}/attribute-dividend`` (#10060)."""

    parts: List[DividendAttributionPart] = Field(min_length=1, max_length=100)


# Alias so ManualHoldingCreate can have a field named ``date`` with a default
# (a bare ``date`` annotation would then resolve to the field's default value).
_Date = date


class ManualHoldingCreate(BaseModel):
    """Set ``ticker``'s total units in an account (not a single trade).

    ``date`` dates the offsetting transaction; omitted, an increase is an
    opening balance dated at the account's oldest transaction. ``dry_run``
    returns that transaction without writing it, and ``confirm_price``
    accepts a price far from the last close (see
    :func:`_manual_price_warning`).
    """

    owner: str
    account: str
    ticker: str
    value_gbp: float | None = Field(default=None, gt=0)
    units: float | None = Field(default=None, gt=0)
    price_gbp: float | None = Field(default=None, gt=0)
    currency: str | None = None
    date: Optional[_Date] = None
    dry_run: bool = False
    confirm_price: bool = False


class AccountCreate(BaseModel):
    """Body of ``POST /accounts``; ``isa_kind`` applies to ``account_type`` ``isa`` only."""

    owner: str
    account_type: str
    currency: str | None = None
    isa_kind: IsaKind | None = None
    display_name: str | None = Field(default=None, max_length=DISPLAY_NAME_MAX_LENGTH)
    # A provider's name; one not yet in the shared list is added to it (#11643).
    provider: str | None = Field(default=None, max_length=PROVIDER_NAME_MAX_LENGTH)
    # Annual rate and booking day, as on update; both optional (null or omitted = none).
    interest_rate: Optional[float] = Field(default=None, gt=INTEREST_RATE_MIN_PCT, le=INTEREST_RATE_MAX_PCT)
    interest_day: Optional[int] = Field(default=None, ge=INTEREST_DAY_MIN, le=INTEREST_DAY_MAX)


class AccountUpdate(BaseModel):
    """Body of ``PATCH /accounts/{owner}/{account}``; an omitted field is left as it is."""

    isa_kind: IsaKind | None = None
    # A blank name removes it; an ISA with a kind then gets its default name.
    display_name: str | None = Field(default=None, max_length=DISPLAY_NAME_MAX_LENGTH)
    # Annual rate and the day of the month interest is booked on (#11617).
    # Sending one as null clears it; omitting it keeps the stored value.
    interest_rate: Optional[float] = Field(default=None, gt=INTEREST_RATE_MIN_PCT, le=INTEREST_RATE_MAX_PCT)
    interest_day: Optional[int] = Field(default=None, ge=INTEREST_DAY_MIN, le=INTEREST_DAY_MAX)
    # A provider's name, added to the shared list if new; blank removes it (#11643).
    provider: str | None = Field(default=None, max_length=PROVIDER_NAME_MAX_LENGTH)
    # GBP, USD or EUR; only an account with no holdings or ledger rows changes (#11662).
    currency: str | None = Field(default=None, max_length=3)
    # The cash held in a non-sterling account, in that currency; 0 removes it (#11662).
    cash_balance: float | None = Field(default=None, ge=0, le=CASH_BALANCE_MAX, allow_inf_nan=False)

    model_config = ConfigDict(extra="forbid")


class BalanceCheck(BaseModel):
    """Body of ``POST /accounts/{owner}/{account}/balance-check`` (#12183)."""

    checked_date: Optional[_Date] = None


class AccountClose(BaseModel):
    """Body of ``POST /accounts/{owner}/{account}/close`` (#12161)."""

    # The day the account was closed; defaults to today.
    closed_date: Optional[_Date] = None

    model_config = ConfigDict(extra="forbid")


class InterestGenerationRequest(BaseModel):
    """Body of ``POST /accounts/{owner}/{account}/interest/generate`` (#11617)."""

    # The day the period closes on; defaults to today.
    date: Optional[_Date] = None
    # Books at this rate instead of the account's stored one, for one period.
    rate: Optional[float] = Field(default=None, gt=INTEREST_RATE_MIN_PCT, le=INTEREST_RATE_MAX_PCT)
    # Return the amount and the row without writing anything.
    dry_run: bool = False


def _is_non_holdings_file(name: str) -> bool:
    """True for metadata and ledger files, by the rule account discovery uses (#11640)."""
    return not is_account_file_stem(name.removesuffix(".json"))


def _account_payload_summary(payload: Mapping[str, Any]) -> dict[str, Any]:
    account_type = str(payload.get("account_type") or "").strip()
    currency = str(payload.get("currency") or "GBP").strip().upper() or "GBP"
    holdings_raw = payload.get("holdings")
    holdings = holdings_raw if isinstance(holdings_raw, list) else []
    return {
        "account_type": account_type,
        "currency": currency,
        "holdings": holdings,
        "holding_count": len(holdings),
        **account_metadata(payload),
    }


def _validate_manual_holding_payload(payload: ManualHoldingCreate) -> None:
    has_value = payload.value_gbp is not None
    has_units = payload.units is not None
    has_price = payload.price_gbp is not None
    has_units_price = has_units and has_price
    has_partial_units_price = has_units != has_price
    if has_partial_units_price or not (has_value or has_units_price):
        raise HTTPException(
            status_code=400,
            detail="Provide either value_gbp or both units and price_gbp",
        )


def _build_transaction_id(owner: str, account: str, index: int) -> str:
    return f"{owner}:{account}:{index}"


def _parse_transaction_id(tx_id: str) -> Tuple[str, str, int]:
    match = _ID_RE.fullmatch(tx_id)
    if not match:
        raise HTTPException(status_code=400, detail="Invalid transaction id")
    return (
        match.group("owner"),
        match.group("account"),
        int(match.group("index")),
    )


def _as_non_empty_str(value: object) -> str | None:
    if isinstance(value, str):
        stripped = value.strip()
        if stripped:
            return stripped
    return None


def _instrument_name_from_entry(entry: Mapping[str, Any]) -> str | None:
    for key in ("instrument_name", "name", "display_name"):
        existing = _as_non_empty_str(entry.get(key))
        if existing:
            return existing

    ticker_value = entry.get("ticker") or entry.get("security_ref")
    ticker = _as_non_empty_str(ticker_value)
    if not ticker:
        return None

    try:
        meta = get_instrument_meta(ticker.upper())
    except ValueError:
        return None
    except Exception:  # pragma: no cover - unexpected lookup failure
        logger.debug("Failed to load instrument metadata for ticker %s", sanitise_log_value(ticker))
        return None

    for key in ("name", "instrument_name", "display_name"):
        meta_name = _as_non_empty_str(meta.get(key))
        if meta_name:
            return meta_name
    return None


def _format_transaction_response(
    owner: str, account: str, tx_data: Mapping[str, Any], tx_id: Optional[str] = None
) -> Dict[str, Any]:
    payload: Dict[str, Any] = {"owner": owner, "account": account, **tx_data}
    if tx_id is not None:
        payload["id"] = tx_id

    name = _instrument_name_from_entry(payload)
    if name:
        payload["instrument_name"] = name
    return payload


def _same_amount(a: object, b: object) -> bool:
    if a is None or b is None:
        return a is None and b is None
    try:
        return math.isclose(float(a), float(b), abs_tol=1e-9)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return False


def _prepare_updated_transaction(existing: Mapping[str, object], update: Mapping[str, object]) -> Dict[str, object]:
    """Apply ``update`` to ``existing``; raise 422 if the fee breakdown no longer fits.

    ``stamp_duty``/``fx_charge`` are not managed like ``fees``: the trade
    editors do not show them, so an omitted part is kept while ``fees`` is
    unchanged and dropped (back to unknown) when ``fees`` changes (#10493).

    So a caller that changes ``fees`` must resend every breakdown part it
    wants to keep: ``fees=3.0`` alone drops both stored parts, and
    ``fees=3.0, stamp_duty=1.0`` keeps the new stamp duty but drops a stored
    ``fx_charge``.
    """
    managed_fields = {"ticker", "date", "price_gbp", "units", "fees", "comments", "reason"}
    updated = dict(existing)
    fees_changed = not _same_amount(existing.get("fees"), update.get("fees"))
    for field in managed_fields:
        if field not in update or update.get(field) is None:
            updated.pop(field, None)
    # A new ``fees`` drops each part not resent; see the docstring.
    for field in FEE_BREAKDOWN_FIELDS:
        if fees_changed and update.get(field) is None:
            updated.pop(field, None)
    for key, value in update.items():
        if value is not None:
            updated[key] = value
    updated.pop("id", None)
    # A price the user typed over an estimate (#10095) is a recorded price.
    if not _same_amount(existing.get("price_gbp"), updated.get("price_gbp")):
        updated.pop(COST_ESTIMATE_FLAG, None)
    error = breakdown_error(updated.get("fees"), updated.get("stamp_duty"), updated.get("fx_charge"))
    if error:
        raise HTTPException(status_code=422, detail=error)
    return updated


# Fields that only describe a trade. A non-trade row keeps its stored values
# for these on update, whatever the body carries.
_TRADE_SHAPE_FIELDS = ("ticker", "price_gbp", "units")
_REQUIRED_TRADE_UPDATE_FIELDS = ("ticker", "date", "price_gbp", "units")


def _scope_update_to_type(existing: Mapping[str, object], update: Mapping[str, object]) -> Dict[str, object]:
    """Limit ``update`` to the fields meaningful for the row's type (#8193).

    The row is edited as a trade when the body sets ``type``, or the stored
    type is BUY/SELL or missing (legacy untyped manual entries stay editable
    as before). Then the trade fields are required and replace the stored row.
    Any other stored type (DIVIDEND, TRANSFER_IN, ...) keeps its stored
    ``ticker``/``price_gbp``/``units``, and its ``date`` when omitted.
    """
    stored_type = str(existing.get("type") or "").upper()
    if update.get("type") or not stored_type or stored_type in get_args(ManualTradeType):
        missing = [field for field in _REQUIRED_TRADE_UPDATE_FIELDS if update.get(field) is None]
        if missing:
            raise HTTPException(status_code=422, detail=f"{', '.join(missing)} required to edit a trade")
        # As on create, a trade never takes ``amount_minor`` from the body: the
        # holdings rebuild would read it as the settled cash.
        if update.get("kind"):
            raise HTTPException(status_code=422, detail="kind applies to cash transactions only")
        return {key: value for key, value in update.items() if key != "amount_minor"}

    scoped = {key: value for key, value in update.items() if key not in _TRADE_SHAPE_FIELDS}
    for field in _TRADE_SHAPE_FIELDS:
        scoped[field] = existing.get(field)
    if scoped.get("date") is None:
        scoped["date"] = existing.get("date")
    return scoped


_DERIVED_GAIN_FIELDS = ("realised_gain_gbp", "cost_basis_gbp", "proceeds_gbp", "unmatched_units")


def _transactions_from_doc(
    owner: str,
    account_raw: str,
    data: Mapping[str, Any],
    holdings_doc: Mapping[str, Any] | None = None,
) -> List[Transaction]:
    """Return ``data``'s rows as :class:`Transaction` with SELL gains attached.

    ``holdings_doc`` is the account's ``<account>.json``; its holdings resolve
    ticker-less trades exactly as the holdings rebuild does (#8122).
    """
    results: List[Transaction] = []
    account = account_raw.lower()
    transactions = data.get("transactions", []) or []
    old_holdings = (holdings_doc or {}).get("holdings")
    gains = compute_disposal_gains(transactions, old_holdings if isinstance(old_holdings, list) else None)
    for idx, t in enumerate(transactions):
        t = dict(t)
        t.pop("account", None)
        for derived in _DERIVED_GAIN_FIELDS:
            t.pop(derived, None)
        gain = gains.get(idx)
        if gain is not None:
            t.update(asdict(gain))
        instrument_name = _instrument_name_from_entry(t)
        if instrument_name:
            t["instrument_name"] = instrument_name
        results.append(
            Transaction(
                owner=owner,
                account=account,
                id=_build_transaction_id(owner, account_raw, idx),
                **t,
            )
        )
    return results


def load_all_transactions(store: Optional["AccountsStore"] = None) -> List[Transaction]:
    """Load transactions from the global demo dataset, overlaid by writable store.

    Writable documents take precedence over the read-only global dataset for the
    same ``(owner, account)`` so freshly written transactions are reflected in
    deployed read endpoints.

    Read-only: unlike ``account_scaffold.load_transactions`` it never creates
    owner files. Rows carry ids, instrument names and SELL realised gains, as
    ``GET /transactions`` returns them. allotmint-pro's MCP ``get_transactions``
    tool calls this.
    """
    # files look like data/accounts/<owner>/<ACCOUNT>_transactions.json
    merged: Dict[Tuple[str, str], List[Transaction]] = {}

    if config.accounts_root:
        data_root = Path(config.accounts_root)
        if data_root.exists():
            for path in data_root.glob("*/*_transactions.json"):
                try:
                    data = json.loads(path.read_text())
                except (OSError, json.JSONDecodeError):
                    continue
                if not isinstance(data, dict):
                    continue
                owner = str(data.get("owner") or path.parent.name)
                account_raw = str(data.get("account_type") or path.stem.replace("_transactions", ""))
                file_account = normalise_account_file_name(path.stem.removesuffix("_transactions"))
                holdings_doc = load_account_holdings_file(path.parent / f"{file_account}.json", owner, account_raw)
                merged[(owner.lower(), account_raw.lower())] = _transactions_from_doc(
                    owner, account_raw, data, holdings_doc
                )

    if store is not None:
        for owner, account_raw, data in store.iter_transaction_documents():
            holdings_doc = read_store_holdings(store, owner, account_raw)
            merged[(owner.lower(), account_raw.lower())] = _transactions_from_doc(
                owner, account_raw, data, holdings_doc
            )

    results: List[Transaction] = []
    for txs in merged.values():
        results.extend(txs)
    return results


def _find_transaction_account(owner: str, account: str, store: "AccountsStore") -> str:
    """Return the canonical account name for ``owner``'s transactions file.

    Looks in the writable store first, then falls back to the read-only global
    dataset.  Raises ``404`` when no matching transactions file exists.
    """
    account_lower = account.lower()
    found = find_transactions_account(store, owner, account)
    if found is not None:
        return found

    global_root = _global_accounts_root()
    if global_root is not None:
        owner_dir = global_root / owner
        if owner_dir.exists():
            for candidate in owner_dir.glob("*_transactions.json"):
                candidate_account = candidate.stem.replace("_transactions", "")
                if candidate_account.lower() == account_lower:
                    return candidate_account

    raise HTTPException(status_code=404, detail="Transaction not found")


@contextmanager
def _locked_transactions_data(owner: str, account: str, store: "AccountsStore") -> Iterator[Tuple[dict, None]]:
    default = {"owner": owner, "account_type": account, "transactions": []}
    with store.edit_document(owner, f"{account}_transactions.json", default=default) as data:
        data.setdefault("owner", owner)
        data.setdefault("account_type", account)
        if not isinstance(data.get("transactions"), list):
            data["transactions"] = []
        yield data, None


@contextmanager
def _locked_account_holdings_data(
    owner: str, account: str, store: "AccountsStore"
) -> Iterator[Tuple[dict[str, Any], None]]:
    with store.edit_document(owner, f"{account}.json", default={}, trailing_newline=True) as data:
        data.setdefault("owner", owner)
        data.setdefault("account_type", account)
        data.setdefault("currency", "GBP")
        if not isinstance(data.get("holdings"), list):
            data["holdings"] = []
        yield data, None


def _rebuild_portfolio(owner: str, account: str, store: "AccountsStore") -> None:
    """Rebuild the holdings document for *owner*/*account* from its transactions.

    Delegates to the store-specific implementation so both local on-disk and
    S3-backed stores are handled correctly.
    """
    store.rebuild_portfolio(owner, account)


@router.get("/transactions/compliance")
def transactions_with_compliance(
    owner: str,
    request: Request,
    account: Optional[str] = None,
    ticker: Optional[str] = None,
    identity: str | None = Depends(get_active_user),
):
    """Return transactions for ``owner`` annotated with compliance warnings."""

    require_core(compliance, "Compliance")
    _ensure_owners_access(request, identity, [owner])
    store, _ = resolve_writable_store(request)
    txs = [t.model_dump() for t in load_all_transactions(store) if t.owner.lower() == owner.lower()]
    if account:
        txs = [t for t in txs if (t.get("account") or "").lower() == account.lower()]
    norm_ticker = normalise_filter_ticker(
        ticker,
        offline_mode=bool(config.offline_mode),
        fallback=getattr(config, "offline_fundamentals_ticker", None),
    )
    if norm_ticker:
        txs = [t for t in txs if (t.get("ticker") or "").upper() == norm_ticker]
    txs.sort(key=lambda t: _parse_date(t.get("date")) or date.min)
    evaluated = compliance.evaluate_trades(owner, [_compliance_input(t) for t in txs], request.app.state.accounts_root)
    return {"transactions": [_annotate_compliance_row(t, e) for t, e in zip(txs, evaluated, strict=True)]}


def _compliance_input(row: Dict[str, Any]) -> Dict[str, Any]:
    """``row`` as the rule engine should read it.

    ``Transaction.model_dump()`` always carries ``shares``, ``None`` on rows that
    record ``units``. The engine reads ``shares`` before ``units``, so it saw
    those positions as empty and stopped flagging early sales after the first
    one (#11632). Dropping the empty key lets it fall back to ``units``.
    """
    if row.get("shares") is not None:
        return row
    return {k: v for k, v in row.items() if k != "shares"}


def _annotate_compliance_row(row: Dict[str, Any], evaluated: Dict[str, Any]) -> Dict[str, Any]:
    """``row`` with the engine's warnings and whether the rules could be applied.

    The engine skips a buy or sell with no ticker (nothing to look up or
    approve against) and only logs it, so ``compliance_checked`` is ``False``
    for those rows and the caller can tell "no warnings" from "not checked"
    (#11632). The response row is built from ``row`` so its ``shares`` stays
    as the ledger has it.
    """
    unchecked = is_trade(row) and not str(row.get("ticker") or "").strip()
    return {**row, "warnings": evaluated["warnings"], "compliance_checked": not unchecked}


def _parse_date(d: Optional[str]) -> Optional[datetime.date]:
    if not d:
        return None
    try:
        return datetime.fromisoformat(d).date()
    except ValueError:
        return None


_SAFE_COMPONENT_RE = re.compile(r"^[A-Za-z0-9_-]+$")


def _validate_component(value: str, field: str) -> str:
    if not _SAFE_COMPONENT_RE.fullmatch(value):
        raise HTTPException(status_code=400, detail=f"Invalid {field}")
    return value


def _ensure_owners_access(request: Request, identity: Optional[str], owners: Iterable[str]) -> None:
    """Raise a 403 unless ``identity`` may access every one of ``owners``.

    The router is registered without auth dependencies, so each route checks
    here before it writes anything. A request that touches an owner the
    caller can't access then writes nothing at all (#11342). Like
    :func:`ensure_owner_access`, this is a no-op when auth is disabled, except
    for demo-scoped requests.
    """
    accounts_root = resolve_accounts_root(request)
    for owner in sorted(set(owners)):
        ensure_owner_access(identity, owner, accounts_root)


def _persist_transaction(store: "AccountsStore", owner: str, account: str, tx_data: Dict[str, Any]) -> Dict[str, Any]:
    """Append ``tx_data`` to owner/account's transaction log and rebuild the portfolio.

    Shared by :func:`create_transaction` (single, request-validated write) and
    :func:`import_transactions` (bulk write from a parsed import, #4965) so
    both go through the exact same append/rebuild path rather than
    duplicating it. Imported bank-style rows (e.g. Moneyhub) carry no
    ticker/price/units at all -- ``rebuild_account_holdings`` already skips any
    transaction entry without a ticker.
    """

    store.ensure_owner(owner)
    with _locked_transactions_data(owner, account, store) as (data, _file):
        transactions = data.setdefault("transactions", [])
        transactions.append(tx_data)
        data["owner"] = owner
        data["account_type"] = account
        new_index = len(transactions) - 1

    try:
        _rebuild_portfolio(owner, account, store)
    except Exception:
        with _locked_transactions_data(owner, account, store) as (data, _file):
            data.setdefault("transactions", []).pop(new_index)
        raise

    tx_id = _build_transaction_id(owner, account, new_index)
    return _format_transaction_response(owner, account, tx_data, tx_id)


def _rollback_persisted_transaction(store: "AccountsStore", persisted: Mapping[str, Any]) -> Tuple[str, str]:
    """Remove one transaction previously returned by ``_persist_transaction``.

    The transaction log is the only record of what was posted: there is no
    process-global copy to keep in step, which would be empty after a restart
    and differ between workers (#8262).
    """
    owner, account, index = _parse_transaction_id(str(persisted["id"]))
    with _locked_transactions_data(owner, account, store) as (data, _file):
        stored = data.setdefault("transactions", [])
        if index >= len(stored):
            raise RuntimeError(f"Cannot roll back missing transaction {persisted['id']}")
        stored.pop(index)

    return owner, account


def _rollback_import(store: "AccountsStore", persisted: List[Dict[str, Any]]) -> None:
    """Compensate all writes from a failed bulk import in reverse order."""
    affected = {_rollback_persisted_transaction(store, row) for row in reversed(persisted)}
    for owner, account in affected:
        _rebuild_portfolio(owner, account, store)


_TRADE_ONLY_FIELDS = ("price_gbp", "units", "fees", *FEE_BREAKDOWN_FIELDS)

_FUTURE_DATE_DETAIL = "date cannot be in the future"


def _is_future_date(tx_date: Optional[date]) -> bool:
    """Whether ``tx_date`` is more than a day after the server's today.

    One day of slack allows for a browser whose local date is ahead of the
    server's (e.g. just after midnight in the UK against a UTC server).
    """
    return tx_date is not None and tx_date > date.today() + timedelta(days=1)


def _reject_future_date(tx_date: Optional[date]) -> None:
    """400 for a future-dated write, which the rebuild would count in today's holdings (#10898)."""
    if _is_future_date(tx_date):
        raise HTTPException(status_code=400, detail=_FUTURE_DATE_DETAIL)


def _drop_unset_breakdown(tx_data: Dict[str, Any]) -> None:
    """Store ``stamp_duty``/``fx_charge`` only when known, so rows without them are unchanged (#10493)."""
    for field in FEE_BREAKDOWN_FIELDS:
        if tx_data.get(field) is None:
            tx_data.pop(field, None)


_CASH_ISA_DETAIL = "A cash ISA accepts only cash transactions"


def _account_document(store: "AccountsStore", owner: str, account: str) -> Optional[Mapping[str, Any]]:
    """``owner``'s holdings document for ``account``, matched ignoring case; None if absent.

    Writable store first, then the read-only global dataset: a write to an
    account that so far exists only there must obey its ``isa_kind`` too.
    """
    wanted = f"{normalise_account_file_name(account)}.json".casefold()
    for name in store.list_owner_files(owner):
        if name.casefold() == wanted:
            return store.read_document(owner, name)
    global_root = _global_accounts_root()
    if global_root is not None:
        for path in (global_root / owner).glob("*.json"):
            if path.name.casefold() == wanted:
                return load_account_holdings_file(path, owner, path.stem)
    return None


def _is_cash_isa(store: "AccountsStore", owner: str, account: str) -> bool:
    document = _account_document(store, owner, account)
    return document is not None and is_cash_only_account(document)


def _reject_instrument_on_cash_isa(store: "AccountsStore", owner: str, account: str, row: Mapping[str, Any]) -> None:
    """400 when ``row`` concerns an instrument and targets a cash ISA, which is cash-only (#11615).

    A cash ISA's ``isa_kind`` is a constraint on its ledger, not only a label:
    the SPA hides trade entry for these accounts, and this keeps the API from
    accepting one anyway.
    """
    if is_instrument_row(row) and _is_cash_isa(store, owner, account):
        raise HTTPException(status_code=400, detail=_CASH_ISA_DETAIL)


def _reject_holding_on_cash_isa(store: "AccountsStore", owner: str, account: str, ticker: str) -> None:
    """400 when a non-cash manual holding targets a cash ISA, which holds no instruments (#11615)."""
    if not is_cash_ticker(ticker) and _is_cash_isa(store, owner, account):
        raise HTTPException(status_code=400, detail=_CASH_ISA_DETAIL)


def _is_non_sterling(store: "AccountsStore", owner: str, account: str) -> bool:
    """Whether ``account`` is held in a currency the pounds-only ledger cannot record (#11662)."""
    document = _account_document(store, owner, account)
    return document is not None and not is_sterling_account(document)


def _reject_ledger_write_on_non_sterling(store: "AccountsStore", owner: str, account: str) -> None:
    """400 when a write would add pounds to a non-sterling account (#11662)."""
    if _is_non_sterling(store, owner, account):
        raise HTTPException(status_code=400, detail=NON_STERLING_LEDGER_DETAIL)


def _validate_create_shape(tx_data: Dict[str, Any]) -> None:
    """Check ``tx_data`` has the fields its type needs, and drop the ones it cannot use.

    A trade needs ticker, price and units and never stores ``amount_minor``
    (it was not part of a manual trade before #10474, and the holdings
    rebuild would read it as the settled cash); a cash row needs
    ``amount_minor`` and stores no price/units/fees.
    """
    if str(tx_data.get("type") or "BUY") in get_args(ManualTradeType):
        if tx_data.get("price_gbp") is None or tx_data.get("units") is None:
            raise HTTPException(status_code=400, detail="price_gbp and units are required")
        if not tx_data.get("ticker"):
            raise HTTPException(status_code=400, detail="ticker is required")
        tx_data.pop("amount_minor", None)
        tx_data.pop("kind", None)
        return
    if not tx_data.get("amount_minor"):
        raise HTTPException(status_code=400, detail="amount_minor is required for a cash transaction")
    if not tx_data.get("kind"):
        tx_data.pop("kind", None)
    for field in _TRADE_ONLY_FIELDS:
        tx_data.pop(field, None)
    if not tx_data.get("ticker"):
        tx_data.pop("ticker", None)


_ISA_ONLY_KINDS = frozenset({"isa_subscription", "isa_transfer_in"})
_PENSION_ONLY_KINDS = frozenset({"personal_contribution", "tax_relief", "employer_contribution"})
_KIND_REQUIRED_TYPE = {"withdrawal": "WITHDRAWAL", "interest": "INTEREST", "fee": "FEES"}


def _reject_inconsistent_kind(account: str, tx_type: object, kind: Optional[str]) -> None:
    """422 when ``kind`` cannot describe a ``tx_type`` row in ``account`` (#12197).

    A deposit-style kind needs a DEPOSIT (or cash TRANSFER_IN); an ISA kind needs
    an ISA account and a contribution kind a pension, so a row cannot be
    classified into an allowance it does not belong to.
    """
    if not kind:
        return
    kind_type = _KIND_REQUIRED_TYPE.get(kind)
    row_type = str(tx_type or "").upper()
    if kind_type is not None:
        ok = row_type == kind_type or (kind == "fee" and row_type == "FEE")
    else:
        ok = row_type in ("DEPOSIT", "TRANSFER_IN")
    if kind in _ISA_ONLY_KINDS and not is_isa_account(account):
        ok = False
    if kind in _PENSION_ONLY_KINDS and not is_pension_account(account):
        ok = False
    if not ok:
        raise HTTPException(
            status_code=422, detail=f"kind {kind} does not fit a {row_type or 'untyped'} row in {account}"
        )


@router.post("/transactions", status_code=201)
def create_transaction(
    request: Request, tx: TransactionCreate, identity: str | None = Depends(get_active_user)
) -> dict:
    """Store a new transaction and return it.

    If the owner does not yet have a writable account root, one is created
    implicitly via :meth:`~backend.common.accounts_store.AccountsStore.ensure_owner`.
    There is no separate account-creation endpoint; see
    :mod:`backend.common.signup_provision` for the admin-approval provisioning
    path that runs before any user write.

    The caller must be authorised for ``tx.owner`` (:func:`ensure_owner_access`).
    """

    store = _require_writable_store(request)

    tx_data = tx.model_dump(mode="json", exclude=_BOT_ONLY_FIELDS)
    owner = _validate_component(tx_data.pop("owner"), "owner")
    account = _validate_component(tx_data.pop("account"), "account")
    _ensure_owners_access(request, identity, [owner])
    if not tx_data.get("reason"):
        raise HTTPException(status_code=400, detail="reason is required")
    _reject_future_date(tx.date)

    _validate_create_shape(tx_data)
    _drop_unset_breakdown(tx_data)

    account = _transactions_account_name(owner, account, store)
    _reject_ledger_write_on_non_sterling(store, owner, account)
    _reject_instrument_on_cash_isa(store, owner, account, tx_data)
    _reject_inconsistent_kind(account, tx_data.get("type"), tx_data.get("kind"))

    return _persist_transaction(store, owner, account, tx_data)


def _update_target(tx: TransactionUpdate) -> Tuple[str, str, Dict[str, Any]]:
    """``(new owner, new account, fields to apply)`` from a validated PUT body."""
    # TransactionUpdate has no bot-only fields today (extras are ignored); the
    # exclude keeps that true if they are ever added to the model.
    tx_data = tx.model_dump(mode="json", exclude=_BOT_ONLY_FIELDS)
    new_owner = _validate_component(tx_data.pop("owner"), "owner")
    new_account = _validate_component(tx_data.pop("account"), "account")
    if not tx_data.get("reason"):
        raise HTTPException(status_code=400, detail="reason is required")
    _reject_future_date(tx.date)
    return new_owner, new_account, tx_data


def _append_moved_entry(store: "AccountsStore", owner: str, account: str, entry: Dict[str, object]) -> Tuple[str, int]:
    """Append an entry moved from another ledger; return ``(file account, new index)``."""
    file_account = _transactions_account_name(owner, account, store)
    with _locked_transactions_data(owner, file_account, store) as (data, _):
        transactions = data.setdefault("transactions", [])
        transactions.append(entry)
        data["owner"] = owner
        data["account_type"] = file_account
        new_index = len(transactions) - 1
    return file_account, new_index


@router.put("/transactions/{tx_id}")
def update_transaction(
    request: Request, tx_id: str, tx: TransactionUpdate, identity: str | None = Depends(get_active_user)
) -> dict:
    """Edit a transaction, moving it when the body names another owner/account.

    The caller must be authorised for both the owner in ``tx_id`` and the
    body's owner (:func:`ensure_owner_access`), checked before any write.
    """
    store = _require_writable_store(request)

    original_owner, original_account_raw, index = _parse_transaction_id(tx_id)
    original_owner = _validate_component(original_owner, "owner")
    original_account = _validate_component(original_account_raw, "account")

    new_owner, new_account, tx_data = _update_target(tx)
    _ensure_owners_access(request, identity, [original_owner, new_owner])

    original_account_canonical = _find_transaction_account(original_owner, original_account, store)

    same_owner = new_owner.lower() == original_owner.lower()
    same_account = new_account.lower() == original_account_canonical.lower()
    same_location = same_owner and same_account

    new_entry: Dict[str, object]
    pending_entry: Optional[Dict[str, object]] = None

    store.ensure_owner(new_owner)
    with _locked_transactions_data(original_owner, original_account_canonical, store) as (data, _):
        transactions = data.setdefault("transactions", [])
        if index >= len(transactions) or index < 0:
            raise HTTPException(status_code=404, detail="Transaction not found")
        existing = transactions[index]

        tx_data = _scope_update_to_type(existing, tx_data)
        # The stored fields count too: a trade moved into a cash ISA keeps its
        # stored BUY/SELL when the body omits ``type``.
        merged = {**existing, **{key: value for key, value in tx_data.items() if value is not None}}
        _reject_instrument_on_cash_isa(store, new_owner, new_account, merged)
        # An explicit blank/null kind clears the stored one; an omitted kind keeps it (#12197).
        clear_kind = "kind" in tx.model_fields_set and not tx_data.get("kind")
        _reject_inconsistent_kind(new_account, merged.get("type"), tx_data.get("kind"))
        if not same_location:
            # Rows already on a non-sterling account may be corrected; none may move onto one.
            _reject_ledger_write_on_non_sterling(store, new_owner, new_account)
        if same_location:
            updated_entry = _prepare_updated_transaction(existing, tx_data)
            if clear_kind:
                updated_entry.pop("kind", None)
            transactions[index] = updated_entry
            data["owner"] = new_owner
            data["account_type"] = original_account_canonical
            new_entry = updated_entry
        else:
            removed_entry = transactions.pop(index)
            data["owner"] = original_owner
            data["account_type"] = original_account_canonical
            pending_entry = _prepare_updated_transaction(removed_entry, tx_data)
            if clear_kind:
                pending_entry.pop("kind", None)
            new_entry = pending_entry

    new_index = index

    if same_location:
        new_account = original_account_canonical
    else:
        if pending_entry is None:
            raise HTTPException(status_code=500, detail="Failed to update transaction")
        new_account, new_index = _append_moved_entry(store, new_owner, new_account, pending_entry)

    affected: List[Tuple[str, str]] = [(new_owner, new_account)]
    if not same_location:
        affected.append((original_owner, original_account_canonical))

    for owner_val, account_val in affected:
        _rebuild_portfolio(owner_val, account_val, store)

    new_id = _build_transaction_id(new_owner, new_account, new_index)
    account_response = new_account.lower()
    return _format_transaction_response(new_owner, account_response, new_entry, new_id)


def _split_transaction_entry(entry: Mapping[str, Any], first_units: float) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Return the two halves of ``entry``; per-unit values are kept, totals pro-rated."""

    total = entry.get("units")
    if not isinstance(total, (int, float)) or isinstance(total, bool) or total <= 0:
        raise HTTPException(status_code=400, detail="Transaction has no units to split")
    if not 0 < first_units < total:
        raise HTTPException(status_code=400, detail="units must be between 0 and the transaction's units")
    first = dict(entry)
    second = dict(entry)
    first["units"] = round(first_units, 8)
    second["units"] = round(total - first_units, 8)
    ratio = first_units / total
    for key in ("amount_minor", "fees", *FEE_BREAKDOWN_FIELDS):
        value = entry.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            # The second half is the remainder, so the two always sum to the original.
            first[key] = round(value * ratio, 2)
            second[key] = round(value - first[key], 2)
    halves = [first, second]
    # Keep external ids unique so re-importing the source does not duplicate a half.
    if halves[1].get("external_id"):
        halves[1]["external_id"] = f"{halves[1]['external_id']}#split"
    return halves[0], halves[1]


@router.post("/transactions/{tx_id}/split")
def split_transaction(
    request: Request, tx_id: str, body: TransactionSplit, identity: str | None = Depends(get_active_user)
) -> dict:
    """Split a transaction into two rows (same date, price and type).

    The second row is inserted directly after the first, so later transactions'
    ids shift by one.  Position cost is unchanged, so holdings are not rebuilt.
    The caller must be authorised for the owner in ``tx_id``.
    """
    store = _require_writable_store(request)

    owner, account_raw, index = _parse_transaction_id(tx_id)
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _find_transaction_account(owner, _validate_component(account_raw, "account"), store)

    with _locked_transactions_data(owner, account, store) as (data, _):
        transactions = data.setdefault("transactions", [])
        if index >= len(transactions) or index < 0:
            raise HTTPException(status_code=404, detail="Transaction not found")
        first, second = _split_transaction_entry(transactions[index], body.units)
        transactions[index : index + 1] = [first, second]
        data["owner"] = owner
        data["account_type"] = account

    return {
        "status": "split",
        "transactions": [
            _format_transaction_response(owner, account.lower(), first, _build_transaction_id(owner, account, index)),
            _format_transaction_response(
                owner, account.lower(), second, _build_transaction_id(owner, account, index + 1)
            ),
        ],
    }


@router.post("/transactions/{tx_id}/attribute-dividend")
def attribute_dividend(
    request: Request, tx_id: str, body: DividendAttribution, identity: str | None = Depends(get_active_user)
) -> dict:
    """Split a booked dividend with no ticker into per-holding rows (#10060).

    For an income sweep such as Hargreaves Lansdown's "Transfer from Income
    Account": the owner names, from their broker's income statement, how much
    of it each holding paid. The rows add up to the original amount (any rest
    stays unattributed), so income and cash totals do not change. The new rows
    replace the original in place, so later transactions' ids shift. Estimates
    the sweep covered stay ``attribution_only``.
    """
    store = _require_writable_store(request)
    owner, account_raw, index = _parse_transaction_id(tx_id)
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _find_transaction_account(owner, _validate_component(account_raw, "account"), store)
    _reject_instrument_on_cash_isa(store, owner, account, {"type": "DIVIDEND"})
    parts = [(canonical_ticker(part.ticker.strip()), part.amount_minor) for part in body.parts]

    with _locked_transactions_data(owner, account, store) as (data, _):
        transactions = data.setdefault("transactions", [])
        if index >= len(transactions) or index < 0:
            raise HTTPException(status_code=404, detail="Transaction not found")
        try:
            rows = attribute_booked_dividend(transactions[index], parts)
        except AttributionError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        transactions[index : index + 1] = rows
        _ = mark_attribution_only(transactions)  # count of re-marked estimates is not needed here
        data["owner"] = owner
        data["account_type"] = account

    return {
        "status": "attributed",
        "transactions": [
            _format_transaction_response(owner, account.lower(), row, _build_transaction_id(owner, account, index + i))
            for i, row in enumerate(rows)
        ],
    }


@router.delete("/transactions/{tx_id}")
def delete_transaction(request: Request, tx_id: str, identity: str | None = Depends(get_active_user)) -> dict:
    """Delete a transaction; the caller must be authorised for the owner in ``tx_id``."""
    store = _require_writable_store(request)

    owner, account_raw, index = _parse_transaction_id(tx_id)
    owner = _validate_component(owner, "owner")
    account = _validate_component(account_raw, "account")
    _ensure_owners_access(request, identity, [owner])

    account_canonical = _find_transaction_account(owner, account, store)

    removed_entry: Optional[Mapping[str, object]] = None

    with _locked_transactions_data(owner, account_canonical, store) as (data, _):
        transactions = data.setdefault("transactions", [])
        if index >= len(transactions) or index < 0:
            raise HTTPException(status_code=404, detail="Transaction not found")
        removed_entry = transactions.pop(index)
        data["owner"] = owner
        data["account_type"] = account_canonical

    if removed_entry is None:
        raise HTTPException(status_code=500, detail="Failed to delete transaction")

    _rebuild_portfolio(owner, account_canonical, store)

    return {"status": "deleted"}


# How far before a trade date an imported row may borrow the last stored FX
# rate (weekends and market holidays have no fixing of their own).
_IMPORT_FX_LOOKBACK_DAYS = 5


class ImportPriceCurrencyError(ValueError):
    """An imported row's price cannot be resolved to a single GBP value.

    Raised when a native-currency price has no usable trade-date FX rate, or
    when ``price`` and ``price_gbp`` disagree (#9701). Import callers route it
    to the per-row ``skipped`` list rather than failing the whole batch.
    """


def _float_or_none(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _trade_date_fx_rate(currency: str, tx_date: str | None) -> float:
    """GBP per unit of ``currency`` on ``tx_date``, from the stored FX history only.

    Takes the latest stored rate on or up to ``_IMPORT_FX_LOOKBACK_DAYS``
    before the trade date. Never fetches and never falls back to a constant
    (#9664): no usable rate raises :class:`ImportPriceCurrencyError`.
    """
    from backend.timeseries.cache import load_fx_history

    try:
        trade_date = date.fromisoformat(str(tx_date or "")[:10])
    except ValueError:
        raise ImportPriceCurrencyError(
            f"{currency} price needs a valid trade date for FX conversion (date={tx_date!r})"
        ) from None
    fx = load_fx_history(currency, trade_date - timedelta(days=_IMPORT_FX_LOOKBACK_DAYS), trade_date)
    for _day, raw_rate in sorted(zip(fx["Date"], fx["Rate"]), key=lambda pair: pair[0], reverse=True):
        rate = _float_or_none(raw_rate)
        if rate is not None and rate > 0:
            return rate
    raise ImportPriceCurrencyError(f"No stored {currency}->GBP FX rate on or shortly before {trade_date.isoformat()}")


def _coalesce_price_gbp(tx_data: Dict[str, Any]) -> None:
    """Fill ``price_gbp`` from the importer's ``price``, converting non-GBP prices (#9679).

    GBP, pence (the importer has already scaled it to pounds) and absent
    currencies copy ``price`` across unchanged and drop it. Any other
    currency is converted at the trade-date rate and keeps its native
    ``price``/``currency`` on the record alongside ``price_gbp``.
    """
    price = tx_data.get("price")
    price_gbp = tx_data.get("price_gbp")
    if price is not None and price_gbp is not None and Decimal(str(price)) != Decimal(str(price_gbp)):
        raise ImportPriceCurrencyError(f"Conflicting values for price ({price}) and price_gbp ({price_gbp})")
    norm = CurrencyNormaliser.from_raw(tx_data.get("currency"))
    if price is None or price_gbp is not None or norm.is_pence or norm.canonical == "GBP":
        if price_gbp is None:
            tx_data["price_gbp"] = price
        tx_data.pop("price", None)
        return
    rate = _trade_date_fx_rate(norm.canonical, tx_data.get("date"))
    tx_data["price_gbp"] = float(price) * rate


def _tx_data_from_parsed(row: Transaction, account: str | None = None) -> Dict[str, Any]:
    """Normalise a parsed import ``Transaction`` into the persisted-record shape.

    Importers set ``price``/``reason_to_buy`` (hargreaves) while the
    persisted shape (matching ``TransactionCreate``) uses
    ``price_gbp``/``reason`` -- coalesce rather than storing both (see
    :func:`_coalesce_price_gbp` for non-GBP prices). Bank-style
    rows (Moneyhub) carry no ticker/price/units at all; those fields persist
    as ``None``, which ``rebuild_account_holdings`` already treats as "no
    security impact" (#4965).

    With the destination ``account``, a row the importer left without a
    ``kind`` gets one from :func:`classify_cash_kind` when the row is
    unambiguous (#10797); otherwise ``kind`` stays ``None``.

    Raises :class:`ImportPriceCurrencyError` when ``price`` and
    ``price_gbp`` conflict, or a non-GBP price has no stored trade-date FX
    rate.
    """

    tx_data = row.model_dump(mode="json", exclude={"owner", "account", "id", *_BOT_ONLY_FIELDS})
    _drop_unset_breakdown(tx_data)
    _coalesce_price_gbp(tx_data)
    if not tx_data.get("reason"):
        tx_data["reason"] = tx_data.get("reason_to_buy")
    tx_data.pop("reason_to_buy", None)
    if account and not tx_data.get("kind"):
        tx_data["kind"] = classify_cash_kind(tx_data, account)
    return tx_data


def _missing_ledger_fields(row: Transaction) -> str:
    """Return the ledger fields (``date``/``type``) an imported row lacks, joined by ``/``.

    Rows without either cannot be valued, rebuilt or sorted, so the importer
    skips them rather than persisting blank ledger entries (#10948).
    """
    missing = [field for field in ("date", "type") if not str(getattr(row, field) or "").strip()]
    return "/".join(missing)


def _schedule_guardian_run(
    background_tasks: BackgroundTasks, persisted: List[Dict[str, Any]], actor: str | None
) -> None:
    """Run the allowance guardian bot after the response once an import persisted rows (#10495)."""
    if not persisted:
        return
    from backend.allowance_guardian.bot import run_after_import

    background_tasks.add_task(run_after_import, actor)


# A parsed import row ready to persist: (owner, account, record).
_PlannedImportRow = Tuple[str, str, Dict[str, Any]]

# Provider name recorded on import runs pulled from the live Moneyhub API (#11769).
MONEYHUB_API_PROVIDER = "moneyhub_api"
_NO_TICKER_REASON = "no ticker/code in the export row, so it was not stored as a holding"


def _skip_row(row: Transaction, reason: str) -> Dict[str, Any]:
    return {**row.model_dump(mode="json"), "skip_reason": reason}


def _plan_import_row(row: Transaction, owner: str | None, account: str | None) -> _PlannedImportRow | str:
    """The row's ``(owner, account, record)``, or why it is skipped.

    ``owner``/``account`` are the form fallbacks for a row that names neither.
    """
    row_owner = row.owner or owner
    row_account = row.account or account
    if not row_owner or not row_account:
        return "missing owner/account"
    missing_fields = _missing_ledger_fields(row)
    if missing_fields:
        # e.g. a Hargreaves holdings export (Code,Units held,...) has no date or type (#10948).
        return f"missing {missing_fields}"
    try:
        row_owner = _validate_component(row_owner, "owner")
        row_account = _validate_component(row_account, "account")
    except HTTPException as exc:
        return str(exc.detail)
    try:
        tx_data = _tx_data_from_parsed(row, row_account)
    except ImportPriceCurrencyError as exc:
        return str(exc)
    if _is_future_date(_parse_date(tx_data.get("date"))):
        # Skipped per row, like other bad rows, so one typo does not block a historical import.
        return _FUTURE_DATE_DETAIL
    return row_owner, row_account, tx_data


def _skip_refused_rows(
    store: "AccountsStore", planned: List[_PlannedImportRow], skipped: List[Dict[str, Any]]
) -> List[_PlannedImportRow]:
    """``planned`` without the rows their account refuses, which go to ``skipped``.

    A non-sterling account takes no ledger rows (#11662); a cash ISA takes no
    instrument rows (#11615).
    """
    kept: List[_PlannedImportRow] = []
    for owner, account, tx_data in planned:
        if _is_non_sterling(store, owner, account):
            reason = NON_STERLING_LEDGER_DETAIL
        elif is_instrument_row(tx_data) and _is_cash_isa(store, owner, account):
            reason = _CASH_ISA_DETAIL
        else:
            kept.append((owner, account, tx_data))
            continue
        skipped.append({**tx_data, "owner": owner, "account": account, "skip_reason": reason})
    return kept


def _persist_import_rows(store: "AccountsStore", planned: List[_PlannedImportRow]) -> List[Dict[str, Any]]:
    """Persist every planned row, rolling all of them back if one write fails."""
    persisted: List[Dict[str, Any]] = []
    # Transactions-file spelling per destination, looked up once per account.
    file_accounts: Dict[Tuple[str, str], str] = {}
    for row_owner, row_account, tx_data in planned:
        target = (row_owner, row_account)
        if target not in file_accounts:
            file_accounts[target] = _transactions_account_name(row_owner, row_account, store)
        try:
            persisted.append(_persist_transaction(store, row_owner, file_accounts[target], tx_data))
        except Exception:
            _rollback_import(store, persisted)
            raise
    return persisted


def _record_failed_import(
    provider: str,
    source_file: str | None,
    started_at: datetime,
    fallback_owner: str | None,
    error: str,
    outcomes: Optional[List[RowOutcome]] = None,
) -> None:
    """Leave a ``failed`` run behind for an import that never reached the ledger (#11769)."""
    record_import_run(
        provider=provider,
        source_file=source_file,
        outcomes=outcomes or [],
        started_at=started_at,
        fallback_owner=fallback_owner,
        error=error,
    )


def _holdings_outcomes(
    rows: List[Transaction], owner: str, account: str, not_stored_reason: Optional[str] = None
) -> List[RowOutcome]:
    """What happened to each row of a holdings export.

    Rows without a ticker are never stored. ``not_stored_reason`` rejects the
    others too, for an import that failed and left the holdings as they were.
    """
    outcomes: List[RowOutcome] = []
    for row in rows:
        fields = {**row.model_dump(mode="json"), "owner": owner, "account": account}
        reason = not_stored_reason if row.ticker else _NO_TICKER_REASON
        outcomes.append(outcome_from_row("rejected" if reason else "accepted", fields, reason=reason))
    return outcomes


def _import_outcomes(
    duplicates: List[Transaction],
    skipped: List[Dict[str, Any]],
    persisted: List[Dict[str, Any]],
    fallback_owner: str | None,
) -> List[RowOutcome]:
    """What happened to every row an import read: already stored, skipped, or persisted (#11769)."""
    outcomes = [outcome_from_row("duplicate", row.model_dump(mode="json"), fallback_owner) for row in duplicates]
    outcomes += [outcome_from_row("rejected", row, fallback_owner, row.get("skip_reason")) for row in skipped]
    outcomes += [outcome_from_row("accepted", row, fallback_owner) for row in persisted]
    return outcomes


@router.post("/transactions/import")
async def import_transactions(
    request: Request,
    background_tasks: BackgroundTasks,
    provider: str = Form(...),
    file: UploadFile = File(...),
    owner: str | None = Form(default=None),
    account: str | None = Form(default=None),
    identity: str | None = Depends(get_active_user),
) -> Dict[str, List[Dict[str, Any]]]:
    """Parse a transaction export, persist rows not already imported, and report the rest.

    Candidates carrying a stable ``external_id`` (e.g. Moneyhub's per-row
    ``Id``) are filtered against previously persisted transactions so
    re-importing the same export file does not persist duplicates.

    ``owner``/``account`` are optional fallbacks used only when a parsed row
    doesn't carry its own (e.g. Hargreaves exports never set owner/account —
    the caller must supply the destination explicitly). Rows for which no
    owner/account can be resolved are reported in ``skipped`` rather than
    persisted or silently dropped.

    When any row was persisted the allowance guardian bot runs afterwards
    (#10495).

    Rows can each name their own owner, so the caller must be authorised for
    every owner the import writes to (:func:`ensure_owner_access`). All of
    them are checked before the first row is written: one denied owner is a
    403 and nothing is persisted (#11342).
    """

    started_at = datetime.now(timezone.utc)
    source_file = safe_source_name(file.filename)
    fallback_owner = owner or identity
    data = await file.read()
    try:
        parsed = importers.parse(provider, data)
    except importers.UnknownProvider as exc:
        _record_failed_import(provider, source_file, started_at, fallback_owner, f"Unknown provider: {exc}")
        raise HTTPException(status_code=400, detail=f"Unknown provider: {exc}")
    except Exception as exc:  # pragma: no cover - parsing errors
        _record_failed_import(provider, source_file, started_at, fallback_owner, f"Failed to parse file: {exc}")
        raise HTTPException(status_code=400, detail=f"Failed to parse file: {exc}")

    if not parsed:
        # Nothing to persist or dedupe against -- skip resolving a writable
        # store entirely so an empty parse (e.g. the "test" provider used by
        # smoke tests, which always returns []) never 400s for callers with
        # no writable account root.
        record_import_run(
            provider=provider,
            source_file=source_file,
            outcomes=[],
            started_at=started_at,
            fallback_owner=fallback_owner,
        )
        return {"persisted": [], "skipped": []}

    store = _require_writable_store(request)

    duplicates: List[Transaction] = []
    if any(t.external_id for t in parsed):
        existing = load_all_transactions(store)
        kept = importers.dedupe_against_existing(parsed, existing)
        kept_ids = {id(row) for row in kept}
        duplicates = [row for row in parsed if id(row) not in kept_ids]
        parsed = kept

    planned: List[_PlannedImportRow] = []
    skipped: List[Dict[str, Any]] = []
    for row in parsed:
        plan = _plan_import_row(row, owner, account)
        if isinstance(plan, str):
            skipped.append(_skip_row(row, plan))
        else:
            planned.append(plan)

    _ensure_owners_access(request, identity, (row_owner for row_owner, _account, _data in planned))
    try:
        persisted = _persist_import_rows(store, _skip_refused_rows(store, planned, skipped))
    except Exception as exc:
        # File the failure under every owner the rows were bound for, not just the form's owner (#11769).
        for failed_owner in sorted({row_owner for row_owner, _account, _data in planned}) or [fallback_owner]:
            _record_failed_import(provider, source_file, started_at, failed_owner, f"Failed to persist rows: {exc}")
        raise

    record_import_run(
        provider=provider,
        source_file=source_file,
        outcomes=_import_outcomes(duplicates, skipped, persisted, fallback_owner),
        started_at=started_at,
        fallback_owner=fallback_owner,
    )
    _schedule_guardian_run(background_tasks, persisted, None)
    return {"persisted": persisted, "skipped": skipped}


@router.post(
    "/transactions/import/moneyhub",
    responses={
        403: {"description": "Caller is not authorized for the given `owner` (see `ensure_owner_access`)."},
        424: {"description": "Owner has not completed the Moneyhub OAuth consent flow."},
    },
)
def import_moneyhub_transactions(
    request: Request,
    background_tasks: BackgroundTasks,
    owner: str = Form(...),
    identity: str | None = Depends(get_active_user),
) -> Dict[str, List[Dict[str, Any]]]:
    """Pull ``owner``'s transactions from the live Moneyhub API, persist the new ones, and report the rest.

    Unlike :func:`import_transactions` (file upload), this pulls directly
    from Moneyhub using the owner's stored OAuth consent (see
    :mod:`backend.common.moneyhub_tokens`) -- the access method and auth
    flow decided in ``docs/moneyhub-integration.md`` (#2749). Requires the
    owner to have already completed the Moneyhub consent flow and have a
    token set stored; there is no self-service way for this endpoint to
    initiate that consent itself.

    ``owner`` is only a valid import target when the caller is authorized
    for it -- :func:`ensure_owner_access` (the same check used by
    ``/accounts/{owner}/approvals`` and ``/user-config/{owner}``) raises a
    403 otherwise, so this endpoint can no longer be triggered for an
    arbitrary owner by anyone who can guess the name (#5704).
    """
    owner = _validate_component(owner, "owner")
    ensure_owner_access(identity, owner, resolve_accounts_root(request))

    from backend.importers import moneyhub_api as moneyhub_mapper
    from backend.integrations.moneyhub_api import MoneyhubAPIError

    started_at = datetime.now(timezone.utc)
    client = _get_moneyhub_client()
    try:
        access_token = moneyhub_tokens.get_valid_access_token(owner, client)
    except moneyhub_tokens.MoneyhubAuthError as exc:
        _record_failed_import(MONEYHUB_API_PROVIDER, None, started_at, owner, str(exc))
        raise HTTPException(status_code=424, detail=str(exc))

    try:
        raw = client.fetch_transactions(access_token)
    except MoneyhubAPIError as exc:
        _record_failed_import(MONEYHUB_API_PROVIDER, None, started_at, owner, str(exc))
        raise HTTPException(status_code=502, detail=str(exc))

    parsed = moneyhub_mapper.map_transactions(raw, owner)
    if not parsed:
        record_import_run(
            provider=MONEYHUB_API_PROVIDER, source_file=None, outcomes=[], started_at=started_at, fallback_owner=owner
        )
        return {"persisted": [], "skipped": []}

    store = _require_writable_store(request)

    duplicates: List[Transaction] = []
    if any(t.external_id for t in parsed):
        existing = load_all_transactions(store)
        kept = importers.dedupe_against_existing(parsed, existing)
        kept_ids = {id(row) for row in kept}
        duplicates = [row for row in parsed if id(row) not in kept_ids]
        parsed = kept

    persisted: List[Dict[str, Any]] = []
    skipped: List[Dict[str, Any]] = []
    # Transactions-file spelling per destination, looked up once per account.
    file_accounts: Dict[Any, str] = {}

    for row in parsed:
        row_account = row.account
        if not row_account:
            skipped.append({**row.model_dump(mode="json"), "skip_reason": "missing account"})
            continue
        try:
            row_account = _validate_component(row_account, "account")
        except HTTPException as exc:
            skipped.append({**row.model_dump(mode="json"), "skip_reason": str(exc.detail)})
            continue

        try:
            tx_data = _tx_data_from_parsed(row)
        except ImportPriceCurrencyError as exc:
            skipped.append({**row.model_dump(mode="json"), "skip_reason": str(exc)})
            continue
        if not _skip_refused_rows(store, [(owner, row_account, tx_data)], skipped):
            continue
        if row_account not in file_accounts:
            file_accounts[row_account] = _transactions_account_name(owner, row_account, store)
        persisted.append(_persist_transaction(store, owner, file_accounts[row_account], tx_data))

    record_import_run(
        provider=MONEYHUB_API_PROVIDER,
        source_file=None,
        outcomes=_import_outcomes(duplicates, skipped, persisted, owner),
        started_at=started_at,
        fallback_owner=owner,
    )
    _schedule_guardian_run(background_tasks, persisted, identity)
    return {"persisted": persisted, "skipped": skipped}


@router.post("/holdings/import")
async def import_holdings(
    request: Request,
    owner: str = Form(...),
    account: str = Form(...),
    provider: str = Form(...),
    file: UploadFile = File(...),
    identity: str | None = Depends(get_active_user),
) -> dict[str, str]:
    """Parse a holdings export and persist it to the accounts store.

    Returns a mapping containing the path of the written holdings file. The
    caller must be authorised for ``owner`` (:func:`ensure_owner_access`).

    A failure leaves the holdings unchanged and is a 400, except when the new
    file could not be rolled back: that is a 500 saying it was written (#11779).
    """

    _ensure_owners_access(request, identity, [owner])
    started_at = datetime.now(timezone.utc)
    source_file = safe_source_name(file.filename)
    data = await file.read()
    parsed_rows: List[Transaction] = []
    try:
        result = update_holdings_from_csv.update_from_csv(owner, account, provider, data, parsed_out=parsed_rows)
    except importers.UnknownProvider as exc:
        _record_failed_import(provider, source_file, started_at, owner, f"Unknown provider: {exc}")
        raise HTTPException(status_code=400, detail=f"Unknown provider: {exc}")
    except update_holdings_from_csv.HoldingsWrittenError as exc:
        outcomes = _holdings_outcomes(parsed_rows, owner, account)
        _record_failed_import(provider, source_file, started_at, owner, str(exc), outcomes)
        raise HTTPException(status_code=500, detail=str(exc))
    except Exception as exc:  # pragma: no cover - parsing errors
        outcomes = _holdings_outcomes(parsed_rows, owner, account, "not imported: the import failed")
        _record_failed_import(provider, source_file, started_at, owner, f"Failed to import file: {exc}", outcomes)
        raise HTTPException(status_code=400, detail=f"Failed to import file: {exc}")

    record_import_run(
        provider=provider,
        source_file=source_file,
        outcomes=_holdings_outcomes(parsed_rows, owner, account),
        started_at=started_at,
        fallback_owner=owner,
    )
    return result


@router.post("/holdings/reconcile")
async def reconcile_holdings(
    request: Request,
    owner: str = Form(...),
    account: str = Form(...),
    provider: str = Form(...),
    file: UploadFile = File(...),
    identity: str | None = Depends(get_active_user),
) -> dict[str, object]:
    """Return the difference between a broker export and stored holdings.

    This endpoint deliberately uses only the store's read API and the pure
    reconciliation helper; applying the reported changes remains explicit.
    It reads ``owner``'s holdings, so the caller must be authorised for them.
    """
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = normalise_account_file_name(_validate_component(account, "account"))
    logger.debug("Reconciling holdings for %s/%s", sanitise_log_value(owner), sanitise_log_value(account))

    store, _ = resolve_writable_store(request)

    document = store.read_document(owner, f"{account}.json") or {}
    raw_holdings = document.get("holdings")
    stored_holdings = raw_holdings if isinstance(raw_holdings, list) else []
    data = await file.read()

    logger.info("Parsing holdings file: %s", sanitise_log_value(file.filename or ""))

    try:
        diff = update_holdings_from_csv.reconcile_from_csv(provider, data, stored_holdings)
    except importers.UnknownProvider as exc:
        raise HTTPException(status_code=400, detail=f"Unknown provider: {exc}")
    except Exception as exc:  # pragma: no cover - parsing errors
        raise HTTPException(status_code=400, detail=f"Failed to reconcile file: {exc}")
    return {"owner": owner, "account": account, "provider": provider, **diff}


# (owner, account slug) -> canonical ticker -> that holding's lots.
_LotGroups = Dict[Tuple[str, str], Dict[str, List[PurchaseLot]]]


def _lot_skip(lot: PurchaseLot, reason: str, account: Optional[str] = None) -> Dict[str, Any]:
    return {"line": lot.line, "ticker": lot.ticker, "account": account or lot.account, "skip_reason": reason}


def _group_purchase_lots(
    lots: List[PurchaseLot], owner: Optional[str], account: Optional[str], skipped: List[Dict[str, Any]]
) -> _LotGroups:
    """Group lots by destination holding; a row with no usable owner/account goes to ``skipped``."""
    groups: _LotGroups = {}
    for lot in lots:
        lot_owner, lot_account = lot.owner or owner, lot.account or account
        if not lot_owner or not lot_account:
            skipped.append(_lot_skip(lot, "missing owner/account"))
            continue
        if not _SAFE_COMPONENT_RE.fullmatch(lot_owner) or not _SAFE_COMPONENT_RE.fullmatch(lot_account):
            skipped.append(_lot_skip(lot, "Invalid owner or account"))
            continue
        target = (lot_owner, normalise_account_file_name(lot_account))
        groups.setdefault(target, {}).setdefault(canonical_ticker(lot.ticker), []).append(lot)
    return groups


# The ledger and holdings an account's import was planned against.
_PlannedState = Tuple[List[Any], List[Any]]


def _read_holdings(store: "AccountsStore", owner: str, account: str) -> List[Any]:
    return list((store.read_document(owner, f"{account}.json") or {}).get("holdings") or [])


def _plan_account_lots(
    store: "AccountsStore", owner: str, account: str, by_ticker: Dict[str, List[PurchaseLot]]
) -> Tuple[str, List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], _PlannedState]:
    """``(transactions account, rows to append, updated holdings, skipped rows, state planned against)``."""
    tx_account = _transactions_account_name(owner, account, store)
    tx_doc = store.read_document(owner, f"{tx_account}_transactions.json") or {}
    transactions = list(tx_doc.get("transactions") or [])
    holdings = _read_holdings(store, owner, account)
    rows: List[Dict[str, Any]] = []
    updated: List[Dict[str, Any]] = []
    skipped: List[Dict[str, Any]] = []
    non_sterling = _is_non_sterling(store, owner, account)
    for lots in by_ticker.values():
        if non_sterling:
            skipped.extend(_lot_skip(lot, NON_STERLING_LEDGER_DETAIL, account) for lot in lots)
            continue
        txs, reason = plan_cost_basis_lots(transactions, holdings, lots[0].ticker, lots)
        if reason:
            skipped.extend(_lot_skip(lot, reason, account) for lot in lots)
            continue
        rows.extend(txs)
        updated.append(
            {
                "owner": owner,
                "account": account,
                "ticker": txs[0]["ticker"],
                "units": sum(tx["units"] for tx in txs),
                "cost_basis_gbp": round(sum(tx["units"] * tx["price_gbp"] for tx in txs), 2),
                "lots": len(txs),
            }
        )
    return tx_account, rows, updated, skipped, (transactions, holdings)


def _append_and_rebuild(
    store: "AccountsStore",
    owner: str,
    account: str,
    tx_account: str,
    rows: List[Dict[str, Any]],
    planned: _PlannedState,
) -> int:
    """Append ``rows`` to the account's ledger in one write, rebuild, and return the first new index.

    ``planned`` is the ledger and holdings the rows were planned against. If
    either changed before the lock was taken (another write landed in
    between), the "holding not yet tracked" or "lots add up to the units
    held" check may be stale, so the import is refused with a 409 instead.
    Holdings are re-read too because a manual holding edit changes units
    without adding a transaction. A failed rebuild removes the rows again
    before re-raising and puts the account's holdings back in line with the
    restored ledger (see :func:`_restore_planned_holdings`).
    """
    planned_transactions, planned_holdings = planned
    store.ensure_owner(owner)
    with _locked_transactions_data(owner, tx_account, store) as (data, _file):
        transactions = data["transactions"]
        if transactions != planned_transactions or _read_holdings(store, owner, account) != planned_holdings:
            raise HTTPException(
                status_code=409,
                detail=f"The {account} account changed during the import; nothing was written. Try again.",
            )
        start = len(transactions)
        transactions.extend(rows)
    try:
        _rebuild_portfolio(owner, tx_account, store)
    except Exception:
        _remove_appended(store, owner, tx_account, start, rows)
        try:
            # The failed rebuild may have written part of the holdings; bring them back in line.
            _restore_planned_holdings(store, owner, account, tx_account, planned_holdings)
        except Exception:
            logger.exception(
                "Could not rebuild %s/%s after rolling back a cost-basis import",
                sanitise_log_value(owner),
                sanitise_log_value(tx_account),
            )
        raise
    return start


def _restore_planned_holdings(
    store: "AccountsStore", owner: str, account: str, tx_account: str, planned_holdings: List[Any]
) -> None:
    """Put back the holdings an import was planned against, then rebuild from the ledger.

    Call after the import's rows are removed. A rebuild alone cannot undo the
    import: it carries the cost of units the ledger does not explain forward
    from the current holdings document, which by then holds the import's cost
    (#11227). Positions still come from the ledger replay.
    """
    with _locked_account_holdings_data(owner, account, store) as (doc, _file):
        doc["holdings"] = json.loads(json.dumps(planned_holdings))
    _rebuild_portfolio(owner, tx_account, store)


def _find_appended(transactions: List[Any], start: int, rows: List[Dict[str, Any]]) -> Optional[int]:
    """Where ``rows`` sit in ``transactions``: at ``start`` if still there, else their last run, else None."""
    count = len(rows)
    if transactions[start : start + count] == rows:
        return start
    for index in range(len(transactions) - count, -1, -1):
        if transactions[index : index + count] == rows:
            return index
    return None


def _remove_appended(
    store: "AccountsStore", owner: str, tx_account: str, start: int, rows: List[Dict[str, Any]]
) -> None:
    """Remove exactly the ``rows`` an import appended, matched by content rather than position.

    Another write may have edited or deleted an earlier row since the append,
    shifting indexes, so a positional slice could delete someone else's rows.
    If the rows can't be found they are left in place and the failure logged.
    """
    with _locked_transactions_data(owner, tx_account, store) as (data, _file):
        transactions = data["transactions"]
        index = _find_appended(transactions, start, rows)
        if index is None:
            logger.error(
                "Could not find the rows an import appended to %s/%s; not removing them",
                sanitise_log_value(owner),
                sanitise_log_value(tx_account),
            )
            return
        del transactions[index : index + len(rows)]


@router.post("/holdings/cost-basis/import")
async def import_cost_basis(
    request: Request,
    file: UploadFile = File(...),
    owner: str | None = Form(default=None),
    account: str | None = Form(default=None),
    identity: str | None = Depends(get_active_user),
) -> Dict[str, List[Dict[str, Any]]]:
    """Give holdings already on file a recorded cost from a CSV of purchase lots (#10095).

    Columns: ``ticker``, ``date``, ``units``, ``unit_cost`` (GBP per unit),
    and optionally ``owner``/``account``, which default to the form fields.
    Each matched holding's lots are written as priced ``TRANSFER_IN`` rows and
    the account rebuilt; see :mod:`backend.common.cost_basis_import` for which
    holdings qualify. Units held never change. Returns the holdings
    ``updated`` and the CSV rows ``skipped``, each with a reason.

    The caller must be authorised for every owner the CSV writes to
    (:func:`ensure_owner_access`, as for ``/transactions/import/moneyhub``);
    it is checked for all of them before anything is written.
    """
    try:
        lots, skipped = parse_purchase_lots(await file.read())
    except CostBasisCsvError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    groups = _group_purchase_lots(lots, owner, account, skipped)
    if not groups:
        return {"updated": [], "skipped": skipped}

    accounts_root = resolve_accounts_root(request)
    for lot_owner in sorted({lot_owner for lot_owner, _account in groups}):
        ensure_owner_access(identity, lot_owner, accounts_root)

    store = _require_writable_store(request)
    updated: List[Dict[str, Any]] = []
    written: List[Tuple[str, str, str, int, List[Dict[str, Any]], List[Any]]] = []
    try:
        for (lot_owner, lot_account), by_ticker in groups.items():
            tx_account, rows, account_updated, account_skipped, planned = _plan_account_lots(
                store, lot_owner, lot_account, by_ticker
            )
            skipped.extend(account_skipped)
            if rows:
                start = _append_and_rebuild(store, lot_owner, lot_account, tx_account, rows, planned)
                written.append((lot_owner, lot_account, tx_account, start, rows, planned[1]))
                updated.extend(account_updated)
    except Exception:
        # All or nothing across accounts, like /transactions/import.
        # One account's failed rollback must not leave the others written, so
        # each is undone on its own and failures are logged; the original
        # error is what the caller sees.
        for lot_owner, lot_account, tx_account, start, appended, planned_holdings in reversed(written):
            try:
                _remove_appended(store, lot_owner, tx_account, start, appended)
                _restore_planned_holdings(store, lot_owner, lot_account, tx_account, planned_holdings)
            except Exception:
                logger.exception(
                    "Could not roll back %s/%s after a failed cost-basis import",
                    sanitise_log_value(lot_owner),
                    sanitise_log_value(tx_account),
                )
        raise
    return {"updated": updated, "skipped": skipped}


class CostEstimateCreate(BaseModel):
    """Body for ``POST /holdings/cost-basis/estimate``: the holding to value at today's price (#10095)."""

    owner: str
    account: str
    ticker: str


def _current_price_gbp(ticker: str) -> float:
    """Today's (last cached) GBP price for ``ticker``; 400 when none is known."""
    price = get_price_gbp(ticker)
    if price is None or not math.isfinite(price) or price <= 0:
        raise HTTPException(
            status_code=400,
            detail=f"No current price is known for {ticker}, so no estimate can be made",
        )
    return float(price)


@router.post("/holdings/cost-basis/estimate")
def estimate_cost_basis(
    request: Request,
    payload: CostEstimateCreate,
    identity: str | None = Depends(get_owner_check_identity),
) -> Dict[str, Any]:
    """Record today's price as the *estimated* cost of a holding whose purchase price is lost (#10095).

    Writes one priced ``TRANSFER_IN`` of the units held, flagged
    ``cost_estimate``, and rebuilds the account; the holding's cost is then
    tagged ``cost_basis_source: "estimate"`` (never ``"book"``), so every
    surface can show it as an estimate and gain/loss counts from today. The
    same rules as the purchase-price CSV import apply (see
    :func:`backend.common.cost_basis_import.plan_cost_estimate`): only a
    holding no transaction mentions yet qualifies, and units held never
    change. Anything else is refused with 409 and the reason.

    The caller must be authorised for ``payload.owner``
    (:func:`ensure_owner_access`), checked before anything is read or written.
    """
    owner = _validate_component(payload.owner, "owner")
    account = normalise_account_file_name(_validate_component(payload.account, "account"))
    _ensure_owners_access(request, identity, [owner])
    ticker = canonical_ticker(payload.ticker)
    if not ticker:
        raise HTTPException(status_code=400, detail="ticker is required")
    store = _require_writable_store(request)
    _reject_ledger_write_on_non_sterling(store, owner, account)
    price = _current_price_gbp(ticker)
    day = date.today().isoformat()
    tx_account = _transactions_account_name(owner, account, store)
    tx_doc = store.read_document(owner, f"{tx_account}_transactions.json") or {}
    transactions = list(tx_doc.get("transactions") or [])
    holdings = _read_holdings(store, owner, account)
    rows, reason = plan_cost_estimate(transactions, holdings, ticker, price, day)
    if reason:
        raise HTTPException(status_code=409, detail=reason)
    _append_and_rebuild(store, owner, account, tx_account, rows, (transactions, holdings))
    units = rows[0]["units"]
    return {
        "owner": owner,
        "account": account,
        "ticker": rows[0]["ticker"],
        "units": units,
        "price_gbp": price,
        "cost_basis_gbp": round(units * price, 2),
        "cost_basis_source": COST_BASIS_ESTIMATE_SOURCE,
        "estimate_date": day,
    }


# A manual price this many times above (or below) the last close is rejected
# unless confirmed: a pence/pounds mix-up is exactly 100x.
PRICE_MISMATCH_FACTOR = 50.0


def _manual_holding_units_and_price(payload: ManualHoldingCreate, ticker: str) -> Tuple[float, float]:
    """Units and GBP price for a manual holding.

    A value is converted to units at ``price_gbp`` when given, else at the
    cached last close.
    """
    if payload.value_gbp is None:
        return float(payload.units), float(payload.price_gbp)
    price = payload.price_gbp or get_price_gbp(ticker)
    if not price or price <= 0:
        raise HTTPException(
            status_code=400,
            detail=f"No price is known for {ticker}; provide units and price_gbp instead of value_gbp",
        )
    return float(payload.value_gbp) / price, float(price)


def _transactions_account_name(owner: str, account: str, store: "AccountsStore") -> str:
    """The existing transactions file's account spelling; a new file uses the lower-case slug.

    Every write goes through this so an account typed as ``ISA`` and ``isa``
    shares one file: on a case-sensitive filesystem or S3, two spellings would
    be two files, and the rebuild would read only one of them.
    """
    try:
        return _find_transaction_account(owner, account, store)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        return normalise_account_file_name(account)


def _manual_price_warning(ticker: str, price: float) -> Optional[Dict[str, Any]]:
    """A warning when ``price`` is ~100x (or 1/100x) the cached last close, else None.

    A pence price typed into a GBP field (or the reverse) is off by exactly
    100x; :data:`PRICE_MISMATCH_FACTOR` flags anything that far out. No cached
    close means no warning.
    """
    latest = get_price_gbp(ticker)
    if not latest or latest <= 0:
        return None
    ratio = price / latest
    if 1 / PRICE_MISMATCH_FACTOR < ratio < PRICE_MISMATCH_FACTOR:
        return None
    suggested = price / 100 if ratio > 1 else price * 100
    mix_up = "pence entered as pounds" if ratio > 1 else "pounds entered as pence"
    return {
        "latest_price_gbp": latest,
        "ratio": ratio,
        "suggested_price_gbp": suggested,
        "message": (
            f"Price £{price:,.2f} for {ticker} is {ratio:,.1f}x the latest known price "
            f"£{latest:,.2f}; possibly {mix_up} (did you mean £{suggested:,.2f}?)"
        ),
    }


def _manual_tx_date(payload: ManualHoldingCreate) -> Optional[str]:
    """The requested transaction date as ISO text, rejecting a future date."""
    if payload.date is None:
        return None
    _reject_future_date(payload.date)
    return payload.date.isoformat()


def _manual_holding_plan(
    store: "AccountsStore", owner: str, account: str, ticker: str, units: float, price: float, tx_date: Optional[str]
) -> Tuple[str, float, Optional[Dict[str, Any]]]:
    """``(transactions account, units held now, offsetting transaction or None)`` for a manual holding."""
    tx_account = _transactions_account_name(owner, account, store)
    existing = store.read_document(owner, f"{tx_account}_transactions.json") or {}
    holdings_doc = store.read_document(owner, f"{normalise_account_file_name(account)}.json") or {}
    transactions = list(existing.get("transactions") or [])
    holdings = list(holdings_doc.get("holdings") or [])
    held = _replayed_units(transactions, holdings, ticker)
    tx = _opening_balance_transaction(transactions, holdings, ticker, units, price, tx_date)
    return tx_account, held, tx


def _reject_currency_change_by_holding(
    store: "AccountsStore", owner: str, account: str, currency: Optional[str]
) -> None:
    """400 when a manual holding names a currency other than its account's (#11662).

    Saving a holding must not re-denominate an account: that goes through
    ``PATCH /accounts``, which checks the account is empty. An account created
    by the save is sterling, since the holding is recorded in pounds.
    """
    if not (currency or "").strip():
        return
    named = {"currency": currency}
    document = _account_document(store, owner, normalise_account_file_name(account))
    expected = account_currency(document)
    if account_currency(named) != expected:
        raise HTTPException(status_code=400, detail=f"This holding is recorded against a {expected} account")


@router.post("/holdings/manual")
def create_manual_holding(
    request: Request, payload: ManualHoldingCreate, identity: str | None = Depends(get_active_user)
) -> dict[str, Any]:
    """Set a holding's total units by recording the transaction that brings the account to it.

    Holdings are rebuilt from transactions on every transaction write, so a
    holding written straight into ``<account>.json`` could be lost. Instead
    this records an offsetting TRANSFER_IN/TRANSFER_OUT (see
    :func:`_opening_balance_transaction`) and rebuilds the account.

    ``dry_run`` returns that transaction (and any price warning) without
    writing anything, so the UI can preview it. A save whose price looks like
    a pence/pounds mix-up (:func:`_manual_price_warning`) is rejected with 422
    unless ``confirm_price`` is set.

    If the owner does not yet have a writable account root, one is created
    implicitly via :meth:`~backend.common.accounts_store.AccountsStore.ensure_owner`.
    There is no separate account-creation endpoint; see
    :mod:`backend.common.signup_provision` for the admin-approval provisioning
    path that runs before any user write.

    The caller must be authorised for ``payload.owner``, for a ``dry_run``
    preview as well as a save.
    """
    _validate_manual_holding_payload(payload)
    owner = _validate_component(payload.owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _validate_component(payload.account, "account")
    ticker = str(payload.ticker or "").strip().upper()
    if not ticker:
        raise HTTPException(status_code=400, detail="ticker is required")
    tx_date = _manual_tx_date(payload)

    store = _require_writable_store(request)
    _reject_ledger_write_on_non_sterling(store, owner, account)
    _reject_currency_change_by_holding(store, owner, account, payload.currency)
    _reject_holding_on_cash_isa(store, owner, account, ticker)
    units, price = _manual_holding_units_and_price(payload, ticker)
    price_warning = _manual_price_warning(ticker, price)
    result: dict[str, Any] = {
        "owner": owner,
        "account": normalise_account_file_name(account),
        "holding": {"ticker": ticker, "units": units, "price": price},
        "price_warning": price_warning,
    }
    if payload.dry_run:
        _, held, tx = _manual_holding_plan(store, owner, account, ticker, units, price, tx_date)
        return {**result, "status": "preview", "units_before": held, "transaction": tx}
    if price_warning and not payload.confirm_price:
        raise HTTPException(status_code=422, detail=price_warning["message"])

    store.ensure_owner(owner)
    if payload.currency:
        with _locked_account_holdings_data(owner, normalise_account_file_name(account), store) as (doc, _):
            doc["currency"] = payload.currency.strip().upper() or "GBP"
    tx_account, held, tx = _manual_holding_plan(store, owner, account, ticker, units, price, tx_date)
    persisted = _persist_transaction(store, owner, tx_account, tx) if tx else None
    return {**result, "status": "saved", "units_before": held, "transaction": persisted}


def _owner_account_documents(
    store: "AccountsStore", owner: str
) -> Tuple[set[str], List[Tuple[str, Mapping[str, Any]]]]:
    """``(ids in use, (filename, account document) pairs)`` for ``owner``, global and writable."""
    filenames: List[str] = []
    documents: List[Tuple[str, Mapping[str, Any]]] = []
    global_root = _global_accounts_root()
    if global_root is not None and (global_root / owner).is_dir():
        for path in (global_root / owner).glob("*.json"):
            filenames.append(path.name)
            if not _is_non_holdings_file(path.name):
                documents.append((path.name, load_account_holdings_file(path, owner, path.stem)))
    for name in store.list_owner_files(owner):
        filenames.append(name)
        if not _is_non_holdings_file(name):
            documents.append((name, store.read_document(owner, name) or {}))
    return account_ids(filenames), documents


def accounts_using_provider(store: "AccountsStore", provider_id: str) -> int:
    """How many accounts, of any owner, refer to ``provider_id``."""
    count = 0
    for owner in store.list_owners():
        _, documents = _owner_account_documents(store, owner)
        # An account can be in both the global and the writable data: count it once.
        count += len({name.casefold() for name, doc in documents if doc.get("provider_id") == provider_id})
    return count


def _used_display_names(documents: Iterable[Tuple[str, Mapping[str, Any]]], except_file: str = "") -> set[str]:
    """Case-folded display names of ``documents``, leaving out the account in ``except_file``."""
    return {
        account_metadata(doc).get("display_name", "").casefold()
        for name, doc in documents
        if name.casefold() != except_file.casefold()
    }


def _reject_taken_display_name(name: str, used_names: set[str]) -> None:
    if name and name.casefold() in used_names:
        raise HTTPException(status_code=422, detail="An account with that display name already exists")


def _reject_isa_kind_on(account_type: str, isa_kind: Optional[str]) -> None:
    if isa_kind and account_type.casefold() != ISA_ACCOUNT_TYPE:
        raise HTTPException(status_code=400, detail="isa_kind applies to ISA accounts only")


def _reject_cash_isa_kind_change(document: Mapping[str, Any], isa_kind: Optional[str]) -> None:
    """400 when a cash ISA would become a stocks & shares ISA (#11615).

    Cash is the only kind a cash ISA may keep: its ledger is cash-only, so
    re-labelling it would leave trade-free history under a trade-bearing kind.
    """
    if isa_kind and isa_kind != CASH_ISA_KIND and is_cash_only_account(document):
        raise HTTPException(status_code=400, detail="A cash ISA stays a cash ISA")


def _account_exists(store: "AccountsStore", owner: str, slug: str) -> bool:
    """Whether ``<slug>.json`` is in the writable store or the global dataset (a ledger alone is not)."""
    if store.read_document(owner, f"{slug}.json") is not None:
        return True
    global_root = _global_accounts_root()
    if global_root is None:
        return False
    return any(path.stem.casefold() == slug.casefold() for path in (global_root / owner).glob("*.json"))


def _plan_new_account(
    store: "AccountsStore", owner: str, slug: str, payload: AccountCreate
) -> Tuple[str, Dict[str, str]]:
    """``(account id, metadata to store)`` for a new account, rejecting a clash.

    Only an ISA sent with ``isa_kind`` may join an existing account of its
    type; without it a repeat request is still a 409, so older callers cannot
    create a second account by accident.
    """
    _reject_isa_kind_on(slug, payload.isa_kind)
    if payload.isa_kind is None and _account_exists(store, owner, slug):
        raise HTTPException(status_code=409, detail="Account already exists")

    taken, documents = _owner_account_documents(store, owner)
    used_names = _used_display_names(documents)
    display_name = (payload.display_name or "").strip()
    _reject_taken_display_name(display_name, used_names)
    if payload.isa_kind is None:
        return slug, {"display_name": display_name} if display_name else {}
    name = display_name or default_display_name(payload.isa_kind, used_names)
    return next_account_id(slug, taken), {"isa_kind": payload.isa_kind, "display_name": name}


def _new_account_interest(payload: AccountCreate) -> Dict[str, str]:
    """The interest settings a new account is created with; unset ones are left out."""
    values = ((INTEREST_RATE_FIELD, payload.interest_rate), (INTEREST_DAY_FIELD, payload.interest_day))
    return {field: f"{value:g}" for field, value in values if value is not None}


def _write_new_account(store: "AccountsStore", owner: str, account: str, fields: Mapping[str, str]) -> None:
    """Create ``<account>.json``; 409 if another request created it first."""
    document = {"owner": owner, "account_type": account, **fields, "holdings": []}
    if not store.create_document(owner, f"{account}.json", document):
        raise HTTPException(status_code=409, detail="Account already exists")


@router.post("/accounts", status_code=201)
def create_account(
    request: Request, payload: AccountCreate, identity: str | None = Depends(get_active_user)
) -> dict[str, Any]:
    """Create an empty portfolio account for ``payload.owner``.

    Produces a skeleton ``<id>.json`` document without requiring a holding to
    be added first, and returns the ``id`` as ``account`` (see
    :mod:`backend.common.account_identity`). The id is the account type,
    except for a further ISA (``isa-2``, ...), which ``isa_kind`` asks for.
    Returns 409 if the account already exists and 422 if ``display_name`` is
    taken. The caller must be authorised for ``payload.owner``.
    """

    owner = _validate_component(payload.owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account_type = _validate_component(payload.account_type, "account_type")
    account_slug = normalise_account_file_name(account_type)
    if _is_non_holdings_file(f"{account_slug}.json"):
        raise HTTPException(status_code=400, detail="Invalid account_type")

    currency = _requested_account_currency(payload.currency, account_slug)
    store = _require_writable_store(request)
    account, metadata = _plan_new_account(store, owner, account_slug, payload)

    store.ensure_owner(owner)
    # Resolved only once the request is known to be valid, so a rejected one adds no provider.
    name = (payload.provider or "").strip()
    provider = ensure_provider(store, name) if name else None
    if provider:
        metadata = {**metadata, "provider_id": provider["id"]}
    metadata = {**metadata, **_new_account_interest(payload)}
    fields = {"currency": currency, "last_updated": date.today().isoformat(), **metadata}
    _write_new_account(store, owner, account, fields)
    if provider:
        confirm_provider(store, provider)

    return {"status": "created", "owner": owner, "account": account, "currency": currency, **metadata}


def _account_filename(store: "AccountsStore", owner: str, account: str) -> str:
    """The writable store's file for ``account``, matched ignoring case; 404 if it has none."""
    wanted = f"{normalise_account_file_name(account)}.json"
    matches = [name for name in store.list_owner_files(owner) if name.casefold() == wanted.casefold()]
    if _is_non_holdings_file(wanted) or not matches:
        raise HTTPException(status_code=404, detail="Account not found")
    return wanted if wanted in matches else matches[0]


def _reject_cash_kind_over_investments(
    store: "AccountsStore", owner: str, account: str, document: Mapping[str, Any], isa_kind: Optional[str]
) -> None:
    """400 when an ISA that holds or has traded instruments would be marked cash (#11615)."""
    if isa_kind != CASH_ISA_KIND or is_cash_only_account(document):
        return
    holdings = document.get("holdings") or []
    rows = (*holdings, *_ledger_transactions(store, owner, account))
    if any(isinstance(row, Mapping) and is_instrument_row(row) for row in rows):
        raise HTTPException(status_code=400, detail="This ISA has investments, so it cannot become a cash ISA")


def _plan_account_update(
    account: str, document: Mapping[str, Any], used_names: set[str], payload: AccountUpdate
) -> Dict[str, str]:
    """The ``display_name``/``isa_kind`` ``account`` should have after ``payload``.

    ``used_names`` are those of the owner's other accounts. As on creation, an
    ISA given a kind and no name gets the kind's default name.
    """
    account_type = account_type_group(account)
    _reject_isa_kind_on(account_type, payload.isa_kind)
    _reject_cash_isa_kind_change(document, payload.isa_kind)
    fields = account_metadata(document)
    if payload.isa_kind:
        fields["isa_kind"] = payload.isa_kind
    if payload.display_name is not None:
        name = payload.display_name.strip()
        # Resending the current name is not a clash, even if the files already share it.
        if name.casefold() != fields.get("display_name", "").casefold():
            _reject_taken_display_name(name, used_names)
        fields["display_name"] = name
    changing = payload.isa_kind is not None or payload.display_name is not None
    is_isa = account_type.casefold() == ISA_ACCOUNT_TYPE
    if is_isa and changing and not fields.get("display_name") and fields.get("isa_kind") in ISA_KIND_NAMES:
        fields["display_name"] = default_display_name(fields["isa_kind"], used_names)
    _apply_interest_update(fields, payload)
    return {field: value for field, value in fields.items() if value}


def _apply_interest_update(fields: Dict[str, str], payload: AccountUpdate) -> None:
    """Apply the interest settings ``payload`` explicitly sends (#11617).

    An omitted field keeps its stored value; one sent as ``null`` clears it.
    ``model_fields_set`` is what tells the two apart, since both arrive as None.
    """
    for field, value in (
        (INTEREST_RATE_FIELD, payload.interest_rate),
        (INTEREST_DAY_FIELD, payload.interest_day),
    ):
        if field not in payload.model_fields_set:
            continue
        if value is None:
            fields.pop(field, None)
        else:
            fields[field] = f"{value:g}"


def _apply_provider(
    store: "AccountsStore", fields: Dict[str, str], name: Optional[str]
) -> Optional[Tuple[Dict[str, str], bool]]:
    """Point ``fields`` at the provider called ``name``; return ``(provider, created)``.

    ``created`` is true when this call added the provider to the list. A blank
    name removes the provider and ``None`` leaves it; both return ``None``.
    """
    if name is None:
        return None
    if not name.strip():
        fields.pop("provider_id", None)
        return None
    provider, created = ensure_provider_with_status(store, name)
    fields["provider_id"] = provider["id"]
    return provider, created


def _requested_account_currency(value: Optional[str], account: str) -> str:
    """:func:`~backend.common.account_currency.requested_currency`, refusing with a 400."""
    try:
        return requested_currency(value, account)
    except UnsupportedCurrencyError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


def _apply_currency_update(
    store: "AccountsStore", owner: str, account: str, document: Dict[str, Any], payload: AccountUpdate
) -> None:
    """Apply ``payload``'s currency and cash balance to ``document`` (#11662).

    Existing holdings and ledger rows are amounts in the old currency (the
    ledger's are pounds), and nothing converts them, so a currency change is
    409 unless the account has neither. A cash balance is set directly only on
    a non-sterling account with no ledger; a sterling account's cash comes from
    its transactions.
    """
    if payload.currency is None and payload.cash_balance is None:
        return
    rows = _ledger_transactions(store, owner, account)
    if payload.currency is not None:
        currency = _requested_account_currency(payload.currency, account)
        if currency != account_currency(document):
            if rows or document.get("holdings"):
                raise HTTPException(
                    status_code=409,
                    detail="The currency can only be changed while the account has no holdings or transactions",
                )
            document["currency"] = currency
    if payload.cash_balance is None:
        return
    if is_sterling_account(document):
        raise HTTPException(status_code=400, detail="A GBP account's cash comes from its transactions")
    if rows:
        raise HTTPException(status_code=409, detail="This account has transactions, so its cash cannot be set directly")
    holdings = list(document.get("holdings") or [])
    document["holdings"] = with_cash_balance(holdings, account_currency(document), payload.cash_balance)
    document["last_updated"] = date.today().isoformat()


def _write_account_metadata(
    store: "AccountsStore", owner: str, filename: str, used_names: set[str], payload: AccountUpdate
) -> Dict[str, str]:
    """Apply ``payload`` to ``filename``'s metadata fields, touching nothing else."""
    account = filename.removesuffix(".json")
    unreadable = HTTPException(status_code=409, detail="Account file could not be read")
    # Checked first: editing an unparseable document would replace its contents.
    if not store.read_document(owner, filename):
        raise unreadable
    applied: Optional[Tuple[Dict[str, str], bool]] = None
    try:
        with store.edit_document(owner, filename, default={}, trailing_newline=True) as document:
            if not document:
                raise unreadable
            before = account_metadata(document)
            _apply_currency_update(store, owner, account, document, payload)
            _reject_cash_kind_over_investments(store, owner, account, document, payload.isa_kind)
            fields = _plan_account_update(account, document, used_names, payload)
            applied = _apply_provider(store, fields, payload.provider)
            for field in METADATA_FIELDS:
                # Unchanged values stay as stored, including a blank or null one.
                if fields.get(field) == before.get(field):
                    continue
                if field in fields:
                    document[field] = fields[field]
                else:
                    document.pop(field, None)
    except Exception:
        # The account was not saved: drop a provider added for it, unless an account uses it.
        if applied and applied[1]:
            discard_unused_provider(store, applied[0], accounts_using_provider)
        raise
    if applied:
        confirm_provider(store, applied[0])
    return fields


@router.patch("/accounts/{owner}/{account}")
def update_account(
    request: Request,
    owner: str,
    account: str,
    payload: AccountUpdate,
    identity: str | None = Depends(get_active_user),
) -> dict[str, Any]:
    """Set or change an existing account's ``display_name``, ``isa_kind``, provider and currency.

    The account id and ledger never change, and holdings only through
    ``cash_balance`` on a non-sterling account (see
    :func:`_apply_currency_update` for that and for ``currency``). Returns 404
    if the writable store has no ``<account>.json``, 400 for ``isa_kind`` on a
    non-ISA or for moving a cash ISA to another kind, 422 if ``display_name``
    is taken and 409 if the file cannot be read. The caller must be authorised
    for ``owner``.
    """
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _validate_component(account, "account")

    store = _require_writable_store(request)
    filename = _account_filename(store, owner, account)
    _, documents = _owner_account_documents(store, owner)
    metadata = _write_account_metadata(store, owner, filename, _used_display_names(documents, filename), payload)

    changed = {} if payload.currency is None else {"currency": account_currency({"currency": payload.currency})}
    return {"status": "updated", "owner": owner, "account": filename.removesuffix(".json"), **metadata, **changed}


def _reject_close_before_last_transaction(store: "AccountsStore", owner: str, account: str, closed_date: date) -> None:
    """400 when the ledger has a row dated after ``closed_date``: the account was in use then (#12161)."""
    rows = _ledger_transactions(store, owner, account)
    dates = (_parse_date(str(row.get("date") or "")[:10]) for row in rows if isinstance(row, Mapping))
    latest = max((d for d in dates if d is not None), default=None)
    if latest is not None and latest > closed_date:
        raise HTTPException(status_code=400, detail=f"The account has a transaction on {latest}, after that date")


def _set_closed_date(
    request: Request, owner: str, account: str, identity: Optional[str], closed_date: Optional[_Date]
) -> dict[str, Any]:
    """Store ``closed_date`` on the account, or remove it when ``None``; nothing else changes."""
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _validate_component(account, "account")
    store = _require_writable_store(request)
    filename = _account_filename(store, owner, account)
    unreadable = HTTPException(status_code=409, detail="Account file could not be read")
    # Checked first: editing an unparseable document would replace its contents.
    if not store.read_document(owner, filename):
        raise unreadable
    if closed_date is not None:
        _reject_close_before_last_transaction(store, owner, filename.removesuffix(".json"), closed_date)
    with store.edit_document(owner, filename, default={}, trailing_newline=True) as document:
        if not document:
            raise unreadable
        if closed_date is None:
            document.pop(CLOSED_DATE_FIELD, None)
        elif holds_anything(document):
            raise HTTPException(
                status_code=409,
                detail="This account still holds cash or investments; record them leaving before closing it",
            )
        else:
            document[CLOSED_DATE_FIELD] = closed_date.isoformat()
    result: dict[str, Any] = {"owner": owner, "account": filename.removesuffix(".json")}
    if closed_date is None:
        return {"status": "reopened", **result}
    return {"status": "closed", **result, CLOSED_DATE_FIELD: closed_date.isoformat()}


@router.post("/accounts/{owner}/{account}/close")
def close_account(
    request: Request,
    owner: str,
    account: str,
    payload: AccountClose,
    identity: str | None = Depends(get_active_user),
) -> dict[str, Any]:
    """Mark an account closed, keeping its file, ledger and history (#12161).

    Only an empty account can be closed, so hiding it never changes a current
    total. Returns 404 for an unknown account, 409 if it still holds anything
    and 400 for a future date. The caller must be authorised for ``owner``.
    """
    closed_date = payload.closed_date or date.today()
    _reject_future_date(closed_date)
    return _set_closed_date(request, owner, account, identity, closed_date)


@router.post("/accounts/{owner}/{account}/reopen")
def reopen_account(
    request: Request,
    owner: str,
    account: str,
    identity: str | None = Depends(get_active_user),
) -> dict[str, Any]:
    """Undo :func:`close_account`; reopening an open account changes nothing."""
    return _set_closed_date(request, owner, account, identity, None)


@router.post("/accounts/{owner}/{account}/balance-check")
def record_balance_check(
    request: Request,
    owner: str,
    account: str,
    payload: BalanceCheck,
    identity: str | None = Depends(get_active_user),
) -> dict[str, Any]:
    """Store the day the recorded balance was confirmed against the provider (#12183).

    Only that date changes: holdings, ledger and ``last_updated`` are left as
    they are. ``checked_date`` defaults to today. Returns 404 for an unknown
    account, 400 for a future date and 409 if the file cannot be read. The
    caller must be authorised for ``owner``.
    """
    checked = payload.checked_date or date.today()
    _reject_future_date(checked)
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _validate_component(account, "account")
    store = _require_writable_store(request)
    filename = _account_filename(store, owner, account)
    unreadable = HTTPException(status_code=409, detail="Account file could not be read")
    # Checked first: editing an unparseable document would replace its contents.
    if not store.read_document(owner, filename):
        raise unreadable
    with store.edit_document(owner, filename, default={}, trailing_newline=True) as document:
        if not document:
            raise unreadable
        document[BALANCE_CHECKED_FIELD] = checked.isoformat()
    return {"owner": owner, "account": filename.removesuffix(".json"), BALANCE_CHECKED_FIELD: checked.isoformat()}


@router.post("/accounts/{owner}/{account}/interest/generate")
def generate_account_interest(
    request: Request,
    owner: str,
    account: str,
    payload: InterestGenerationRequest,
    identity: str | None = Depends(get_active_user),
) -> dict[str, Any]:
    """Book the interest ``account``'s own rate earns for the chosen day (#11617).

    The row is an ordinary ``INTEREST`` cash row plus the generated-interest
    marker, so it counts as income everywhere statement interest does while
    staying distinguishable from it. It is idempotent per account and period: a
    second call for the same period reports ``already_booked`` and writes
    nothing, as does a period the owner's statement interest already covers.
    ``dry_run`` returns the amount without writing. Returns 404 for an unknown
    account and 400 when there is no rate to book at. The caller must be
    authorised for ``owner``.
    """
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _validate_component(account, "account")
    when = payload.date or date.today()
    _reject_future_date(when)

    store = _require_writable_store(request)
    stem = _account_filename(store, owner, account).removesuffix(".json")
    started_at = datetime.now(timezone.utc)
    try:
        result = generate_interest(store, owner, stem, as_of=when, rate_pct=payload.rate, dry_run=payload.dry_run)
    except InterestError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    if result.booked:
        interest_bot.record_page_run(result, actor=identity, started_at=started_at)
    return result.as_response()


def _ledger_transactions(store: "AccountsStore", owner: str, account: str) -> List[Any]:
    """The entries in ``account``'s ledger, without creating one when it is absent."""
    ledger = find_transactions_account(store, owner, account)
    if ledger is None:
        return []
    document = store.read_document(owner, f"{ledger}_transactions.json")
    if document is None:
        raise HTTPException(status_code=409, detail="Transactions file could not be read")
    transactions = document.get("transactions")
    return transactions if isinstance(transactions, list) else []


def _delete_document(store: "AccountsStore", owner: str, filename: str) -> None:
    """Delete a document known to exist; 500 if the store reports it did not go."""
    if not store.delete_document(owner, filename):
        logger.error("Could not delete %s for %s", sanitise_log_value(filename), sanitise_log_value(owner))
        raise HTTPException(status_code=500, detail="Failed to delete the account")


def _delete_account_files(store: "AccountsStore", owner: str, account: str) -> None:
    """Remove ``account``'s ledger, if it has one, then its holdings document."""
    ledger = find_transactions_account(store, owner, account)
    if ledger is not None:
        _delete_document(store, owner, f"{ledger}_transactions.json")
    _delete_document(store, owner, f"{account}.json")


@router.delete("/accounts/{owner}/{account}")
def delete_account(
    request: Request,
    owner: str,
    account: str,
    force: bool = False,
    identity: str | None = Depends(get_active_user),
) -> dict[str, Any]:
    """Remove an account and its ledger (#11615).

    An account that still has transactions is refused with 409 unless
    ``force=true``: deleting it would drop that history, and a plain yes/no
    should not be enough to do that by accident. Returns 404 when the writable
    store has no account of that name (a read-only demo account included).
    The caller must be authorised for ``owner``.
    """
    owner = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner])
    account = _validate_component(account, "account")

    store = _require_writable_store(request)
    name = _account_filename(store, owner, account).removesuffix(".json")
    transactions = _ledger_transactions(store, owner, name)
    if transactions and not force:
        raise HTTPException(
            status_code=409,
            detail=f"Account has {len(transactions)} transactions; delete with force=true to remove them",
        )

    _delete_account_files(store, owner, name)
    return {
        "status": "deleted",
        "owner": owner,
        "account": name,
        "transactions_deleted": len(transactions),
    }


class OwnerCreate(BaseModel):
    """Body of ``POST /owners``: a new household user (#11615)."""

    owner: str
    full_name: str | None = Field(default=None, max_length=DISPLAY_NAME_MAX_LENGTH)
    email: str | None = Field(default=None, max_length=254)


def _require_admin(identity: Optional[str]) -> None:
    """403 unless ``identity`` may create or remove owners (#11615).

    Same privilege as approving a signup request: creating an owner also
    records the email that :func:`backend.auth._allowed_emails` admits at login.
    """
    if not is_admin_identity(identity):
        raise HTTPException(status_code=403, detail="Admin access required")


def _account_files(store: "AccountsStore", owner: str) -> List[str]:
    """``owner``'s account documents, and ledgers that still hold rows, in the writable store."""
    found: List[str] = []
    for name in store.list_owner_files(owner):
        if name.endswith("_transactions.json"):
            if _ledger_transactions(store, owner, name.removesuffix("_transactions.json")):
                found.append(name)
        elif not _is_non_holdings_file(name):
            found.append(name)
    return found


@router.post("/owners", status_code=201)
def create_owner(
    request: Request, payload: OwnerCreate, identity: str | None = Depends(get_active_user)
) -> dict[str, Any]:
    """Add a household user (#11615).

    Scaffolds the owner's ``person.json`` (recording ``full_name``/``email`` so
    the identity can sign in) and leaves their accounts empty. Admin-only, and
    409 when the owner already exists. The owner id is the SPA's account of
    which household member an account belongs to, so it must be a slug.
    """
    _require_admin(identity)
    owner = _validate_component(payload.owner, "owner")
    store = _require_writable_store(request)
    global_root = _global_accounts_root()
    if store.owner_exists(owner) or (global_root is not None and (global_root / owner).is_dir()):
        raise HTTPException(status_code=409, detail="Owner already exists")

    full_name = (payload.full_name or "").strip()
    email = (payload.email or "").strip()
    if email and "@" not in email:
        raise HTTPException(status_code=400, detail="Invalid email")

    store.ensure_owner(owner)
    with store.edit_document(owner, "person.json", default={}) as document:
        document.setdefault("owner", owner)
        document.setdefault("holdings", [])
        document.setdefault("viewers", [])
        if full_name:
            document["full_name"] = full_name
        if email:
            document["email"] = email

    return {"status": "created", "owner": owner, "full_name": full_name, "email": email}


@router.delete("/owners/{owner}")
def delete_owner(request: Request, owner: str, identity: str | None = Depends(get_active_user)) -> dict[str, Any]:
    """Remove a household user whose accounts are all gone (#11615).

    409 while the owner still holds accounts: removing them would delete ISAs
    and their ledgers, which a user removal must never do implicitly. Admin-only,
    and 404 when the writable store has no such owner.
    """
    _require_admin(identity)
    owner = _validate_component(owner, "owner")
    store = _require_writable_store(request)
    if not store.owner_exists(owner):
        raise HTTPException(status_code=404, detail="Owner not found")

    accounts = _account_files(store, owner)
    if accounts:
        raise HTTPException(
            status_code=409,
            detail=f"Owner still holds accounts: {', '.join(accounts)}",
        )

    if not store.delete_owner(owner):
        raise HTTPException(status_code=500, detail="Failed to delete the owner")
    return {"status": "deleted", "owner": owner}


def _put_account_summary(summaries: dict[str, dict[str, Any]], slug: str, document: Mapping[str, Any]) -> None:
    """Summarise ``document`` under ``slug``, or drop the slug when the account is closed (#12161)."""
    if is_closed(document):
        summaries.pop(slug, None)
    else:
        summaries[slug] = _account_payload_summary(document)


@router.get("/holdings/manual")
def list_manual_holdings(
    request: Request,
    owner: str,
    identity: str | None = Depends(get_active_user),
) -> dict[str, Any]:
    """Summarise ``owner``'s accounts; the caller must be authorised for ``owner``."""
    owner_name = _validate_component(owner, "owner")
    _ensure_owners_access(request, identity, [owner_name])
    store, _ = resolve_writable_store(request)

    # Merge the read-only global/demo dataset with the writable store, with
    # writable documents taking precedence per account slug.  Reads therefore
    # still surface demo content while reflecting any manual writes.
    summaries: dict[str, dict[str, Any]] = {}

    global_root = _global_accounts_root()
    if global_root is not None:
        owner_dir = global_root / owner_name
        if owner_dir.exists():
            for path in sorted(owner_dir.glob("*.json")):
                if _is_non_holdings_file(path.name):
                    continue
                payload = load_account_holdings_file(path, owner_name, path.stem.lower())
                _put_account_summary(summaries, path.stem.lower(), payload)

    for name in store.list_owner_files(owner_name):
        if _is_non_holdings_file(name):
            continue
        slug = name[:-5].lower() if name.endswith(".json") else name.lower()
        doc = store.read_document(owner_name, name)
        if doc is None:
            continue
        doc.setdefault("owner", owner_name)
        doc.setdefault("account_type", slug)
        if not isinstance(doc.get("holdings"), list):
            doc["holdings"] = []
        _put_account_summary(summaries, slug, doc)

    accounts = [summaries[slug] for slug in sorted(summaries)]
    return {"owner": owner_name, "accounts": accounts}


@router.get("/transactions", response_model=List[Transaction])
def list_transactions(
    request: Request,
    owner: Optional[str] = None,
    account: Optional[str] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    tx_type: Optional[str] = Query(None, alias="type"),
    ticker: Optional[str] = None,
    ticker_match: Literal["exact", "base"] = "exact",
    identity: str | None = Depends(get_active_user),
):
    """Return transactions with optional filtering.

    ``ticker`` matches the whole symbol case-insensitively by default.  With
    ``ticker_match=base`` the exchange suffix is ignored on both sides, so
    ``VOD.L`` also returns rows stored as ``VOD`` (but never ``VODX``); the
    instrument chart's trade overlay relies on this because transaction rows
    are not guaranteed to carry the charted instrument's suffix (#7791).

    With ``owner`` the caller must be authorised for that owner. Without it
    the listing is not scoped per owner (see #11342).
    """

    if owner:
        _ensure_owners_access(request, identity, [owner])
    start_d = _parse_date(start)
    end_d = _parse_date(end)
    base_symbol = split_ticker(ticker)[0] if ticker and ticker_match == "base" else None

    store, _ = resolve_writable_store(request)
    txs: List[Transaction] = []
    for t in load_all_transactions(store):
        if owner and t.owner.lower() != owner.lower():
            continue
        if account and t.account.lower() != account.lower():
            continue
        if tx_type and (t.type or "").upper() != tx_type.upper():
            continue
        if base_symbol is not None:
            # Ticker-less rows (cash movements, fees) split to  and never match.
            if split_ticker(t.ticker or "")[0] != base_symbol:
                continue
        elif ticker and (t.ticker or "").upper() != ticker.upper():
            continue
        tx_date = _parse_date(t.date)
        if start_d and (not tx_date or tx_date < start_d):
            continue
        if end_d and (not tx_date or tx_date > end_d):
            continue
        txs.append(t)

    return txs


_ISO_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}")


def _is_recorded_activity(t: Transaction) -> bool:
    """False for rows the app wrote itself; they say nothing about account updates."""
    return not (t.synthetic or t.estimated or t.cost_estimate or t.generated_interest)


@router.get("/transactions/latest-dates")
def latest_transaction_dates(
    request: Request,
    owner: str,
    on_or_before: Optional[str] = None,
    identity: str | None = Depends(get_active_user),
):
    """Latest recorded transaction date per account for ``owner`` (#12204).

    A summary of ``GET /transactions`` for the data-freshness checks, which
    only need one date per account and so need not download every ledger.
    Synthetic, estimated and generated rows are ignored, as are rows dated
    after ``on_or_before`` (the caller's today; without it nothing is
    cut off), so the dates match what the
    frontend used to derive from the full ledger. Keys are lower-case account
    names; an account with no qualifying row is absent.
    """

    _ensure_owners_access(request, identity, [owner])
    limit = _parse_date(on_or_before)
    store, _ = resolve_writable_store(request)
    latest: Dict[str, str] = {}
    for t in load_all_transactions(store):
        if t.owner.lower() != owner.lower() or not _is_recorded_activity(t):
            continue
        match = _ISO_DAY_RE.match(t.date or "")
        if not match:
            continue
        day = match.group(0)
        if limit and _parse_date(day) and _parse_date(day) > limit:
            continue
        key = t.account.lower()
        if day > latest.get(key, ""):
            latest[key] = day
    return {"owner": owner, "latest": latest}


@router.get("/dividends", response_model=List[Transaction])
def list_dividends(
    request: Request,
    owner: Optional[str] = None,
    account: Optional[str] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    ticker: Optional[str] = None,
    identity: str | None = Depends(get_active_user),
):
    """Return only dividend transactions, grouped per owner/instrument.

    With ``owner`` the caller must be authorised for that owner. Without it
    the listing is not scoped per owner (see #11342).
    """

    if owner:
        _ensure_owners_access(request, identity, [owner])
    start_d = _parse_date(start)
    end_d = _parse_date(end)
    norm_ticker = normalise_filter_ticker(
        ticker,
        offline_mode=bool(config.offline_mode),
        fallback=getattr(config, "offline_fundamentals_ticker", None),
    )

    store, _ = resolve_writable_store(request)
    txs: List[Transaction] = []
    for t in load_all_transactions(store):
        ttype = (t.type or "").upper()
        if ttype not in {"DIVIDEND", "DIVIDENDS"}:
            continue
        if owner and t.owner.lower() != owner.lower():
            continue
        if account and t.account.lower() != account.lower():
            continue
        if norm_ticker and (t.ticker or "").upper() != norm_ticker:
            continue
        tx_date = _parse_date(t.date)
        if start_d and (not tx_date or tx_date < start_d):
            continue
        if end_d and (not tx_date or tx_date > end_d):
            continue
        txs.append(t)

    return txs
