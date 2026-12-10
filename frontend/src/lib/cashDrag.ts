/** Types and formatting for the cash-drag report, `GET /cash-drag/{owner}` (#11671). */

export const CASH_DRAG_ACCESS = [
  'instant',
  'limited',
  'notice',
  'fixed',
] as const;
export type CashDragAccess = (typeof CASH_DRAG_ACCESS)[number];

export type CashDragCategory = 'headline' | 'pension_transfer' | 'excluded';

export interface CashDragCandidate {
  id: string;
  provider: string;
  product: string;
  rate_pct: number;
  rate_basis: 'aer' | 'gross';
  rate_type: 'variable' | 'fixed';
  bonus_end_date: string | null;
  access_note: string;
  source_url: string;
  as_of: string;
  example: boolean;
  stale: boolean;
  category: CashDragCategory;
  reason: string | null;
  amount_gbp: number;
  over_maximum_gbp: number;
  difference_gbp: number | null;
}

export interface CashDragPlatformRate {
  id: string;
  provider: string;
  label: string;
  rate_pct: number | null;
  source_url: string;
  as_of: string;
  stale: boolean;
  example: boolean;
  /** Paid only on a pension in drawdown. */
  drawdown_only: boolean;
}

export interface CashDragRule {
  id: string;
  title: string;
  text: string;
  effective_from: string | null;
  source_url: string;
  as_of: string;
}

export type CashDragStatus =
  | 'compared'
  | 'rate_unknown'
  | 'nothing_to_compare'
  | 'not_compared_currency'
  | 'not_compared_wrapper';

export interface CashDragAccount {
  account_id: string;
  account: string;
  wrapper: string;
  currency: string;
  provider: string | null;
  status: CashDragStatus;
  uninvested_since: string | null;
  days_uninvested: number | null;
  current_rate_pct: number | null;
  cash_gbp: number;
  foreign_cash_gbp: number;
  reserve_gbp: number;
  reserved_gbp: number;
  scheduled_gbp: number;
  comparable_gbp: number;
  candidates: CashDragCandidate[];
  best_rate_id: string | null;
  difference_gbp: number | null;
  platform_rates: CashDragPlatformRate[];
  platform_disagrees: boolean | null;
  rules: { in_force: CashDragRule[]; upcoming: CashDragRule[] };
}

export interface CashDragHistoryRun {
  rate_id: string;
  provider: string;
  product: string;
  rate_pct: number;
  from: string;
  to: string;
  days: number;
  source_url: string;
  as_of: string;
  example: boolean;
}

export type CashDragHistoryStatus =
  | 'worked'
  | 'rate_unknown'
  | 'balance_unknown'
  | 'no_listed_rate'
  | 'not_compared_currency'
  | 'not_compared_wrapper';

export interface CashDragHistoryAccount {
  account_id: string;
  account: string;
  wrapper: string;
  currency: string;
  provider: string | null;
  current_rate_pct: number | null;
  reserve_gbp: number;
  status: CashDragHistoryStatus;
  balance_reason: string | null;
  days_balance_known: number;
  days_balance_unknown: number;
  days_compared: number;
  days_without_listed_rate: number | null;
  average_balance_gbp: number | null;
  foregone_gbp: number | null;
  compared_with: CashDragHistoryRun[];
}

export interface CashDragHistory {
  from: string;
  to: string;
  window_days: number;
  totals: {
    foregone_gbp: number | null;
    accounts_counted: number;
    accounts_not_counted: number;
    accounts_partly_covered: number;
  };
  accounts: CashDragHistoryAccount[];
}

export interface CashDragFundYield {
  ticker: string;
  name: string;
  yield_pct: number;
  yield_basis: string;
  source_url: string;
  as_of: string;
  example: boolean;
  age_days: number;
}

export interface CashDragFund {
  account_id: string;
  account: string;
  wrapper: string;
  currency: string;
  provider: string | null;
  ticker: string;
  name: string;
  value_gbp: number | null;
  yield_status: 'known' | 'stale' | 'unknown';
  fund_yield: CashDragFundYield | null;
  status:
    | 'compared'
    | 'yield_unknown'
    | 'value_unknown'
    | 'nothing_to_compare'
    | 'not_compared_currency'
    | 'not_compared_wrapper';
  candidates: CashDragCandidate[];
  best_rate_id: string | null;
  difference_gbp: number | null;
}

export interface CashDragFunds {
  totals: {
    value_gbp: number | null;
    funds: number;
    funds_without_value: number;
    funds_counted: number;
    counted_value_gbp: number;
    difference_gbp: number | null;
  };
  holdings: CashDragFund[];
}

export interface CashDragReport {
  owner: string;
  as_of: string;
  access: CashDragAccess;
  rate_list: {
    error: string | null;
    overridden: boolean;
    max_age_days: number;
    entries: number;
    stale_entries: number;
    has_examples: boolean;
  };
  bank_rate: { rate_pct: number; date: string; source_url: string } | null;
  plan_cash: {
    target: {
      target_pct: number;
      target_gbp: number;
      cash_class_gbp: number;
    } | null;
    error: string | null;
  };
  totals: {
    cash_gbp: number;
    reserved_gbp: number;
    scheduled_gbp: number;
    comparable_gbp: number;
    difference_gbp: number | null;
    counted_gbp: number;
    accounts_counted: number;
    accounts_rate_unknown: number;
    accounts_not_counted: number;
  };
  accounts: CashDragAccount[];
  unvalued_accounts: { account_id: string; account: string }[];
  funds: CashDragFunds;
  history: CashDragHistory;
}

export const ratePct = (value: number) => `${value.toFixed(2)}%`;

export interface CashDragIndication {
  account_id: string;
  account: string;
  provider: string;
  label: string;
  rate_pct: number;
  current_rate_pct: number;
  amount_gbp: number;
  source_url: string;
  as_of: string;
}

/**
 * Uncounted indication (#11915): for an account left out of the counted figure,
 * the best fresh rate its own provider publishes for the same wrapper, against
 * the recorded rate. It is arithmetic on figures already on the page, never
 * added to the counted difference and never a product the money could move to.
 * `platform_rates` is already limited by the backend to the account's own provider
 * and wrapper (`_platform_rates` in backend/cash_drag/report.py), so no provider
 * filter is repeated here. Drawdown-only rates are left out: no account record
 * says whether a pension is in drawdown (#11957).
 */
export function uncountedIndications(
  accounts: CashDragAccount[]
): CashDragIndication[] {
  const found: CashDragIndication[] = [];
  for (const account of accounts) {
    const current = account.current_rate_pct;
    if (
      account.status !== 'compared' ||
      account.difference_gbp !== null ||
      current === null ||
      account.comparable_gbp <= 0
    )
      continue;
    const usable = account.platform_rates.filter(
      (item) =>
        item.rate_pct !== null &&
        !item.stale &&
        !item.example &&
        !item.drawdown_only &&
        item.rate_pct > current
    );
    if (!usable.length) continue;
    const best = usable.reduce((a, b) =>
      (b.rate_pct as number) > (a.rate_pct as number) ? b : a
    );
    const rate = best.rate_pct as number;
    found.push({
      account_id: account.account_id,
      account: account.account,
      provider: account.provider ?? best.provider,
      label: best.label,
      rate_pct: rate,
      current_rate_pct: current,
      amount_gbp: ((rate - current) / 100) * account.comparable_gbp,
      source_url: best.source_url,
      as_of: best.as_of,
    });
  }
  return found;
}
