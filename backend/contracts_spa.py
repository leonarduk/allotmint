from __future__ import annotations

from typing import Dict, List

from pydantic import BaseModel, ConfigDict, Field

SPA_RESPONSE_CONTRACT_VERSION = "2026-12-05"


class SpaContractBase(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AwsUiAuthContract(SpaContractBase):
    enabled: bool
    domain: str | None = None
    client_id: str | None = Field(default=None, alias="clientId")


class ConfigTabsContract(SpaContractBase):
    instrument: bool
    performance: bool
    transactions: bool
    screener: bool
    query: bool
    trading: bool
    timeseries: bool
    watchlist: bool
    movers: bool
    market: bool
    allocation: bool
    rebalance: bool
    instrumentadmin: bool
    group: bool
    owner: bool
    dataadmin: bool
    dataquality: bool
    datasources: bool
    dataexplorer: bool
    awscosts: bool
    virtual: bool
    support: bool
    settings: bool
    alerts: bool
    alertsettings: bool
    trade_compliance: bool = Field(alias="trade-compliance")
    trail: bool
    taxtools: bool
    profile: bool
    pension: bool
    reports: bool
    scenario: bool
    logs: bool
    dividends: bool
    riskreturn: bool
    tradingcosts: bool
    cashdrag: bool
    research: bool
    plot: bool
    help: bool
    bots: bool
    accounts: bool
    backup: bool


class ConfigContract(SpaContractBase):
    """Describes the subset of the real ``GET /config`` response the SPA relies on.

    ``serialise_config()`` also exposes internal/backend-only settings (API
    keys, rate limits, file paths, etc.) that the SPA never reads, so extra
    top-level fields are ignored here. ``tabs`` is still validated strictly
    via ``ConfigTabsContract`` since tab-name drift is what previously broke
    the SPA (see #5871).

    Fields deliberately left out of this contract (present on
    ``backend.config.Config`` but not validated/consumed here) include
    ``rate_limit_per_minute``, ``signup_rate_limit``, ``portfolio_xml_path``,
    ``transactions_output_root``, ``repo_root``, ``data_root``,
    ``accounts_root``, and similar file-path/limit settings -- none of these
    are secrets, so ``extra="ignore"`` is a reasonable relaxation for them.

    However, ``backend.config.Config`` *also* holds real secrets --
    ``telegram_bot_token``, ``alpha_vantage_key``, ``yahoo_news_key``,
    ``google_news_key`` -- and ``routes/config.py:read_config`` returns
    ``serialise_config()``'s full dict (typed ``Dict[str, Any]``, not this
    contract) directly as the HTTP response body, so these are not actually
    filtered out before reaching the client. ``extra="ignore"`` here only
    affects this test/contract-validation model; it does not redact the
    live API response. This is tracked for a dedicated fix rather than
    handled in this contract (see issue #5953).
    ``serialise_config()`` also exposes internal/backend-only settings (rate
    limits, file paths, etc.) that the SPA never reads, so extra top-level
    fields are ignored here. ``tabs`` is still validated strictly via
    ``ConfigTabsContract`` since tab-name drift is what previously broke the
    SPA (see #5871).

    NOTE: ``extra="ignore"`` here is a validation convenience, not a security
    boundary — it only relaxes what this *test-time* contract checks, it does
    not redact anything from the real HTTP response. Secrets (API keys,
    tokens, SNS ARNs) must never reach ``serialise_config()``'s return value
    in the first place; they are stripped explicitly in
    ``backend.routes.config._SECRET_CONFIG_FIELDS`` before this contract is
    ever applied (see #5953).
    """

    model_config = ConfigDict(extra="ignore")

    app_env: str
    google_auth_enabled: bool | None = None
    google_client_id: str | None = None
    disable_auth: bool
    local_login_email: str | None = None
    allowed_emails: List[str] | None = None
    theme: str | None = None
    relative_view_enabled: bool | None = None
    base_currency: str | None = None
    tabs: ConfigTabsContract
    disabled_tabs: List[str] = Field(default_factory=list)
    aws_ui_auth: AwsUiAuthContract | None = Field(default=None, alias="awsUiAuth")


class OwnerSummaryContract(SpaContractBase):
    owner: str
    full_name: str
    accounts: List[str]
    email: str | None = None
    has_transactions_artifact: bool = False
    # ``{account: display_name}`` for the accounts that have one (#11551).
    account_labels: Dict[str, str] | None = None
    # ``{account: closed_date}`` for the closed accounts (#12161).
    closed_accounts: Dict[str, str] | None = None
    # Present (true) only for owners under 18, so pages do not open on a child.
    is_child: bool = False
    # Present (true) only for the owner marked ``primary`` in ``person.json``.
    is_primary: bool = False


class GroupSummaryContract(SpaContractBase):
    slug: str
    name: str
    members: List[str] = Field(default_factory=list)


class HoldingContract(SpaContractBase):
    ticker: str
    name: str
    units: float
    # None when no real transaction/lot date is on record -- must stay
    # genuinely absent rather than a fabricated fallback date (#7220).
    acquired_date: str | None = None
    currency: str | None = None
    price: float | None = None
    cost_basis_gbp: float | None = None
    cost_basis_currency: str | None = None
    effective_cost_basis_gbp: float | None = None
    effective_cost_basis_currency: str | None = None
    market_value_gbp: float | None = None
    market_value_currency: str | None = None
    gain_gbp: float | None = None
    gain_currency: str | None = None  # currency code e.g. "GBP", not a numeric value
    gain_pct: float | None = None
    # Total return (#9038): capital gain plus income received and gains
    # already realised on the position; see backend/common/position_returns.py.
    income_gbp: float | None = None
    # True when income_gbp is estimated from stored dividend history because
    # no transaction row names the instrument (#10351).
    income_estimated: bool | None = None
    realised_gain_gbp: float | None = None
    total_return_gbp: float | None = None
    total_return_pct: float | None = None
    # Trailing 12-month income received over market value, % (#7019); None
    # when no income was received in that window.
    yield_pct: float | None = None
    # True when income in that window can't be established (#11513), so a null
    # yield_pct is "unknown" rather than "nothing received".
    trailing_income_unknown: bool | None = None
    current_price_gbp: float | None = None
    current_price_currency: str | None = None  # currency code e.g. "GBP"
    last_price_date: str | None = None
    last_price_time: str | None = None
    is_stale: bool | None = None
    latest_source: str | None = None
    # Where the FX rate valuing a non-GBP holding came from (#9664): "live",
    # "cache", "fallback" (an approximate constant) or "missing" (no rate --
    # the holding is left unpriced); None for GBP/GBX holdings, and for a
    # holding with no metadata currency and an unparseable symbol (treated as GBP).
    fx_rate_source: str | None = None
    # Why the holding has or lacks a GBP price (#10318): "priced", "unconverted"
    # (a close exists but was never converted to GBP) or "no_data"; None for a
    # holding with no units.
    price_status: str | None = None
    day_change_gbp: float | None = None
    day_change_currency: str | None = None  # currency code e.g. "GBP"
    # Price change on current units over trailing 7/30/365/1095 days (#10746);
    # None when there is no close for the window start.
    change_1w_gbp: float | None = None
    change_1m_gbp: float | None = None
    change_1y_gbp: float | None = None
    change_3y_gbp: float | None = None
    instrument_type: str | None = None
    sector: str | None = None
    region: str | None = None
    forward_7d_change_pct: float | None = None
    forward_30d_change_pct: float | None = None
    days_held: int | None = None
    sell_eligible: bool | None = None
    # "hold_period" | "needs_approval" when sell_eligible is False (#10812).
    sell_block_reason: str | None = None
    days_until_eligible: int | None = None
    next_eligible_sell_date: str | None = None


class AccountContract(SpaContractBase):
    account_type: str
    currency: str
    last_updated: str | None = None
    value_estimate_gbp: float
    value_estimate_currency: str | None = None
    holdings: List[HoldingContract]
    owner: str | None = None
    # Set on accounts created with them (#11551); absent on older account files.
    display_name: str | None = None
    isa_kind: str | None = None
    # The account's own interest settings, as metadata text (#11617).
    interest_rate: str | None = None
    interest_day: str | None = None
    # Id of an entry in ``GET /account-providers`` (#11643).
    provider_id: str | None = None
    # Set once the account is closed (#12161).
    closed_date: str | None = None
    # The day the owner last confirmed the recorded balance (#12183).
    balance_checked: str | None = None


class PortfolioContract(SpaContractBase):
    owner: str
    as_of: str
    trades_this_month: int
    trades_remaining: int
    total_value_estimate_gbp: float
    total_value_estimate_currency: str | None = None
    accounts: List[AccountContract]


class TransactionContract(SpaContractBase):
    owner: str
    account: str
    id: str | None = None
    external_id: str | None = None
    date: str | None = None
    ticker: str | None = None
    type: str | None = None
    kind: str | None = None
    amount_minor: float | None = None
    currency: str | None = None
    security_ref: str | None = None
    price_gbp: float | None = None
    price: float | None = None
    shares: float | None = None
    units: float | None = None
    fees: float | None = None
    # Parts of ``fees``, not added to it (#10493).
    stamp_duty: float | None = None
    fx_charge: float | None = None
    comments: str | None = None
    reason: str | None = None
    reason_to_buy: str | None = None
    synthetic: bool = False
    # Dividend refresh estimate / covered by booked income (#11086).
    estimated: bool = False
    attribution_only: bool = False
    # A per-holding part of a booked income sweep, attributed by the owner (#10060).
    attributed_sweep: bool = False
    # A "use current price as cost" estimate row (#10095).
    cost_estimate: bool = False
    # Interest this app booked from the account's own rate (#11617): true only
    # on generated rows, which is what tells them from statement interest.
    generated_interest: bool = False
    generated_interest_rate: float | None = None
    generated_interest_period: str | None = None
    instrument_name: str | None = None
    realised_gain_gbp: float | None = None
    cost_basis_gbp: float | None = None
    proceeds_gbp: float | None = None
    unmatched_units: float | None = None


class ContractEnvelope(SpaContractBase):
    version: str = SPA_RESPONSE_CONTRACT_VERSION
    config: ConfigContract
    owners: List[OwnerSummaryContract]
    groups: List[GroupSummaryContract]
    portfolio: PortfolioContract
    transactions: List[TransactionContract]


__all__ = [
    "SPA_RESPONSE_CONTRACT_VERSION",
    "AwsUiAuthContract",
    "ConfigContract",
    "OwnerSummaryContract",
    "GroupSummaryContract",
    "PortfolioContract",
    "TransactionContract",
    "ContractEnvelope",
]
