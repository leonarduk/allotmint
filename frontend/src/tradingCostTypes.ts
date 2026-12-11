/** Response of `GET /trading-costs/{owner}` (#11670). A `null` amount is unknown, never 0. */
export interface TradingCostTotals {
  trades: number;
  trades_with_fees: number;
  trades_without_fees: number;
  trades_without_breakdown: number;
  trades_without_consideration: number;
  trades_with_unfit_breakdown: number;
  trades_with_stamp_duty_recorded: number;
  trades_with_fx_charge_recorded: number;
  dealing_gbp: number | null;
  stamp_duty_gbp: number | null;
  fx_charge_gbp: number | null;
  total_gbp: number | null;
  consideration_gbp: number | null;
  cost_pct: number | null;
}

export interface TradingCostTrade {
  /** Set on rows of a household report, which spans owners. */
  owner?: string;
  date: string | null;
  account: string;
  account_label: string;
  type: string;
  ticker: string | null;
  name: string | null;
  consideration_gbp: number | null;
  dealing_gbp: number | null;
  stamp_duty_gbp: number | null;
  fx_charge_gbp: number | null;
  total_gbp: number | null;
  cost_pct: number | null;
  breakdown_ignored: boolean;
  own_tariff: {
    tariff_id: string | null;
    expected_gbp: number | null;
    difference_gbp: number | null;
    reason: string | null;
  };
}

export interface TariffReplay {
  trades_total: number;
  trades_priced: number;
  total_gbp: number | null;
  compared_trades: number;
  compared_replay_gbp: number | null;
  compared_recorded_gbp: number | null;
  difference_gbp: number | null;
  unpriced: Record<string, number>;
  tariff_ids: string[];
}

export interface TariffSource {
  id: string;
  plan: string | null;
  account_types: string[];
  effective_from: string;
  effective_to: string | null;
  effective_from_basis: string | null;
  source_url: string;
  supporting_sources: string[];
  as_of: string;
  verified_by: string;
  stale: boolean;
}

export interface TradingCostPlatform {
  platform_id: string;
  platform: string;
  dated: TariffReplay;
  current: TariffReplay;
  tariffs: TariffSource[];
  platform_fee: {
    annual_gbp: number | null;
    reason: string | null;
    unknown_holdings: string[];
    tariff_ids: string[];
  };
}

export interface TradingCostReport {
  owner: string;
  today: string;
  totals: TradingCostTotals;
  bookkeeping_rows_excluded: number;
  by_year: (TradingCostTotals & { year: string })[];
  by_account: (TradingCostTotals & {
    owner?: string;
    /** The account id, where `account` is made unique across owners. */
    account_id?: string;
    account: string;
    account_label: string;
  })[];
  account_charges_by_year: { year: string; account_charges_gbp: number }[];
  /** Net account charges dated in the 365 days to `today` (#11690). */
  account_charges_last_12_months_gbp?: number;
  trades: TradingCostTrade[];
  excluded_accounts: {
    owner?: string;
    account: string;
    account_label: string;
    currency: string;
    reason: string;
  }[];
  spread: { status: 'not_measured' };
  platforms: TradingCostPlatform[];
  tariff_origin: string;
  stale_after_days: number;
  not_covered: string[];
}
