import { z } from "zod";

export const SPA_RESPONSE_CONTRACT_VERSION = "2026-12-05";

const nullableString = z.string().nullable().optional();
const nullableNumber = z.number().nullable().optional();
const nullableBoolean = z.boolean().nullable().optional();

export const configTabsContractSchema = z
  .object({
    portfolio: z.boolean(),
    transactions: z.boolean(),
    goals: z.boolean(),
    tax: z.boolean(),
    alerts: z.boolean(),
    performance: z.boolean(),
    wizard: z.boolean(),
    ideas: z.boolean(),
    reports: z.boolean(),
    settings: z.boolean(),
    queries: z.boolean(),
    compliance: z.boolean(),
    "trade-compliance": z.boolean(),
    pension: z.boolean(),
  })
  .strict();

export const configContractSchema = z
  .object({
    app_env: z.string(),
    google_auth_enabled: z.boolean().nullable().optional(),
    google_client_id: nullableString,
    disable_auth: z.boolean(),
    local_login_email: nullableString,
    allowed_emails: z.array(z.string()).nullable().optional(),
    theme: nullableString,
    relative_view_enabled: nullableBoolean,
    base_currency: nullableString,
    tabs: configTabsContractSchema,
    disabled_tabs: z.array(z.string()),
  })
  .strict();

export const ownerSummaryContractSchema = z
  .object({
    owner: z.string(),
    full_name: z.string(),
    accounts: z.array(z.string()),
    email: nullableString,
    has_transactions_artifact: z.boolean().optional().default(false),
    account_labels: z.record(z.string(), z.string()).nullable().optional(),
    closed_accounts: z.record(z.string(), z.string()).nullable().optional(),
  })
  .strict();

export const groupSummaryContractSchema = z
  .object({ slug: z.string(), name: z.string(), members: z.array(z.string()) })
  .strict();

export const holdingContractSchema = z
  .object({
    ticker: z.string(),
    name: z.string(),
    units: z.number(),
    // None when no real transaction/lot date is on record -- must stay
    // genuinely absent rather than a fabricated fallback date (#7220).
    acquired_date: nullableString,
    currency: nullableString,
    price: nullableNumber,
    cost_basis_gbp: nullableNumber,
    cost_basis_currency: nullableString,
    effective_cost_basis_gbp: nullableNumber,
    effective_cost_basis_currency: nullableString,
    market_value_gbp: nullableNumber,
    market_value_currency: nullableString,
    gain_gbp: nullableNumber,
    gain_currency: nullableString,
    gain_pct: nullableNumber,
    income_gbp: nullableNumber,
    income_estimated: nullableBoolean,
    realised_gain_gbp: nullableNumber,
    total_return_gbp: nullableNumber,
    total_return_pct: nullableNumber,
    // Trailing 12-month income over market value, %; null when none (#7019).
    // Mirrors HoldingContract.yield_pct in backend/contracts_spa.py (#10771).
    yield_pct: nullableNumber,
    trailing_income_unknown: nullableBoolean,
    current_price_gbp: nullableNumber,
    current_price_currency: nullableString,
    last_price_date: nullableString,
    last_price_time: nullableString,
    is_stale: nullableBoolean,
    latest_source: nullableString,
    // Where the FX rate valuing a non-GBP holding came from (#9664): "live",
    // "cache", "fallback" (an approximate constant) or "missing" (no rate --
    // the holding is left unpriced); null for GBP/GBX holdings, and for a
    // holding with no metadata currency and an unparseable symbol (treated as GBP).
    fx_rate_source: nullableString,
    price_status: nullableString,
    day_change_gbp: nullableNumber,
    day_change_currency: nullableString,
    change_1w_gbp: nullableNumber,
    change_1m_gbp: nullableNumber,
    change_1y_gbp: nullableNumber,
    change_3y_gbp: nullableNumber,
    instrument_type: nullableString,
    sector: nullableString,
    region: nullableString,
    forward_7d_change_pct: nullableNumber,
    forward_30d_change_pct: nullableNumber,
    days_held: z.number().int().nullable().optional(),
    sell_eligible: nullableBoolean,
    sell_block_reason: nullableString,
    days_until_eligible: z.number().int().nullable().optional(),
    next_eligible_sell_date: nullableString,
  })
  .strict();

export const accountContractSchema = z
  .object({
    account_type: z.string(),
    currency: z.string(),
    last_updated: nullableString,
    value_estimate_gbp: z.number(),
    value_estimate_currency: nullableString,
    holdings: z.array(holdingContractSchema),
    owner: nullableString,
    display_name: nullableString,
    isa_kind: nullableString,
    // The account's own interest settings, as metadata text (#11617). Optional:
    // an account without them omits both rather than sending null.
    interest_rate: nullableString.optional(),
    interest_day: nullableString.optional(),
    provider_id: nullableString,
    closed_date: nullableString.optional(),
    balance_checked: nullableString.optional(),
  })
  .strict();

export const portfolioContractSchema = z
  .object({
    owner: z.string(),
    as_of: z.string(),
    trades_this_month: z.number().int(),
    trades_remaining: z.number().int(),
    total_value_estimate_gbp: z.number(),
    total_value_estimate_currency: nullableString,
    accounts: z.array(accountContractSchema),
  })
  .strict();

export const transactionContractSchema = z
  .object({
    owner: z.string(),
    account: z.string(),
    id: nullableString,
    external_id: nullableString,
    date: nullableString,
    ticker: nullableString,
    type: nullableString,
    kind: nullableString,
    amount_minor: nullableNumber,
    currency: nullableString,
    security_ref: nullableString,
    price_gbp: nullableNumber,
    price: nullableNumber,
    shares: nullableNumber,
    units: nullableNumber,
    fees: nullableNumber,
    // Parts of ``fees``, not added to it (#10493).
    stamp_duty: nullableNumber,
    fx_charge: nullableNumber,
    comments: nullableString,
    reason: nullableString,
    reason_to_buy: nullableString,
    synthetic: z.boolean().optional().default(false),
    estimated: z.boolean().optional().default(false),
    attribution_only: z.boolean().optional().default(false),
    attributed_sweep: z.boolean().optional().default(false),
    // Interest booked from the account's own rate, and how (#11617): present
    // only on generated rows, which is what tells them from statement interest.
    generated_interest: z.boolean().optional(),
    generated_interest_rate: nullableNumber.optional(),
    generated_interest_period: nullableString.optional(),
    instrument_name: nullableString,
    realised_gain_gbp: nullableNumber,
    cost_basis_gbp: nullableNumber,
    proceeds_gbp: nullableNumber,
    unmatched_units: nullableNumber,
  })
  .strict();

export const spaContractEnvelopeSchema = z
  .object({
    version: z.literal(SPA_RESPONSE_CONTRACT_VERSION),
    config: configContractSchema,
    owners: z.array(ownerSummaryContractSchema),
    groups: z.array(groupSummaryContractSchema),
    portfolio: portfolioContractSchema,
    transactions: z.array(transactionContractSchema),
  })
  .strict();
