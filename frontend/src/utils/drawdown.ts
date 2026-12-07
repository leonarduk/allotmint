import type { PensionDrawdownSettings } from '../api';

/** UK basic personal (tax-free) allowance, 2026/27 (gov.uk). */
export const PERSONAL_ALLOWANCE_GBP = 12_570;
/** The most tax-free cash a person can usually take in total (gov.uk, 2026/27). */
export const LUMP_SUM_ALLOWANCE_GBP = 268_275;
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
 * allowance first, then savings, then more pension.
 */
export type Drawdown = {
  taxFreeCash: 'with_withdrawals' | 'staged';
  taxFreeYears: number;
  order: 'savings_first' | 'allowance_first';
  personalAllowance: number;
  lumpSumAllowance: number;
};

export const DEFAULT_DRAWDOWN: Drawdown = {
  taxFreeCash: 'with_withdrawals',
  taxFreeYears: 1,
  order: 'savings_first',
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
    personalAllowance:
      saved?.personal_allowance ?? DEFAULT_DRAWDOWN.personalAllowance,
    lumpSumAllowance:
      saved?.lump_sum_allowance ?? DEFAULT_DRAWDOWN.lumpSumAllowance,
  };
}
