import type { TFunction } from 'i18next';
import type { Drawdown } from './drawdown';

/** The tax-free cash and withdrawal order rules in force, for the notes. */
export function drawdownRules(
  t: TFunction,
  drawdown: Drawdown,
  formatMoney: (value: number) => string
) {
  const lumpSum = formatMoney(drawdown.lumpSumAllowance);
  const taxFreeRule =
    drawdown.taxFreeCash === 'staged'
      ? t('pensionForecast.drawdown.assumptionStaged', {
          lumpSum,
          years: drawdown.taxFreeYears,
        })
      : t('pensionForecast.drawdown.assumptionWithWithdrawals', { lumpSum });
  const orderKeys = {
    savings_first: 'assumptionSavingsFirst',
    allowance_first: 'assumptionAllowanceFirst',
    basic_rate_first:
      drawdown.bandSurplus === 'save'
        ? 'assumptionBasicRateSave'
        : 'assumptionBasicRateNeeded',
  };
  const orderRule = t(`pensionForecast.drawdown.${orderKeys[drawdown.order]}`, {
    limit: formatMoney(drawdown.basicRateLimit),
    allowance: formatMoney(drawdown.personalAllowance),
  });
  return { taxFreeRule, orderRule };
}
