import type { PensionDrawdownSettings } from '../api';
import { TAX_RULES } from './taxRules.generated';

/** UK basic personal (tax-free) allowance. */
export const PERSONAL_ALLOWANCE_GBP = TAX_RULES.personalAllowanceGbp.value;
/** Top of the basic-rate band, as total taxable income. */
export const BASIC_RATE_LIMIT_GBP =
  PERSONAL_ALLOWANCE_GBP + TAX_RULES.basicRateBandGbp.value;
/** The most tax-free cash a person can usually take in total. */
export const LUMP_SUM_ALLOWANCE_GBP = TAX_RULES.lumpSumAllowanceGbp.value;
/** The longest run of yearly tax-free cash instalments the page offers. */
export const MAX_TAX_FREE_YEARS = 30;

/**
 * How a household takes its pension, with every field resolved.
 *
 * `with_withdrawals` takes 25% of each pension withdrawal tax-free until the
 * lump sum allowance is used. `staged` instead takes the tax-free cash as equal
 * yearly instalments over `taxFreeYears` (one year is a single lump sum) and
 * every other pension withdrawal is taxable. `savings_first` spends savings
 * before the pension; `allowance_first` draws the pension up to the personal
 * allowance first, then savings, then more pension; `basic_rate_first` does the
 * same up to `basicRateLimit`. `bandSurplus` says whether that order stops at
 * what spending needs or always fills the band and saves the rest.
 */
export type Drawdown = {
  taxFreeCash: 'with_withdrawals' | 'staged';
  taxFreeYears: number;
  order: 'savings_first' | 'allowance_first' | 'basic_rate_first';
  basicRateLimit: number;
  bandSurplus: 'needed' | 'save';
  personalAllowance: number;
  lumpSumAllowance: number;
};

export const DEFAULT_DRAWDOWN: Drawdown = {
  taxFreeCash: 'with_withdrawals',
  taxFreeYears: 1,
  order: 'savings_first',
  basicRateLimit: BASIC_RATE_LIMIT_GBP,
  bandSurplus: 'needed',
  personalAllowance: PERSONAL_ALLOWANCE_GBP,
  lumpSumAllowance: LUMP_SUM_ALLOWANCE_GBP,
};

/** The saved settings with the defaults filled in. */
export function resolveDrawdown(saved?: PensionDrawdownSettings): Drawdown {
  return {
    taxFreeCash: saved?.tax_free_cash ?? DEFAULT_DRAWDOWN.taxFreeCash,
    taxFreeYears: Math.min(
      Math.max(Math.round(saved?.tax_free_years ?? 1), 1),
      MAX_TAX_FREE_YEARS
    ),
    order: saved?.order ?? DEFAULT_DRAWDOWN.order,
    basicRateLimit: saved?.basic_rate_limit ?? DEFAULT_DRAWDOWN.basicRateLimit,
    bandSurplus: saved?.band_surplus ?? DEFAULT_DRAWDOWN.bandSurplus,
    personalAllowance:
      saved?.personal_allowance ?? DEFAULT_DRAWDOWN.personalAllowance,
    lumpSumAllowance:
      saved?.lump_sum_allowance ?? DEFAULT_DRAWDOWN.lumpSumAllowance,
  };
}
