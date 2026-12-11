import { useTranslation } from 'react-i18next';

import {
  formatCloseDate,
  formatQuoteTime,
  latestPriceTimes,
} from '../lib/priceTimestamps';
import type { Account } from '../types';

/**
 * Says when the newest prices in the figures are from: the market's quote time,
 * the date of a stored closing price, or both when holdings differ.
 */
export function PriceTimestamps({ accounts }: { accounts: Account[] }) {
  const { t } = useTranslation();
  const { quoteTime, closeDate } = latestPriceTimes(accounts);
  if (!quoteTime && !closeDate) return null;
  const values = {
    time: quoteTime ? formatQuoteTime(quoteTime) : '',
    date: closeDate ? formatCloseDate(closeDate) : '',
  };
  let key = 'group.ownerTable.priceTimeQuoteAndClose';
  if (!closeDate) key = 'group.ownerTable.priceTimeQuote';
  else if (!quoteTime) key = 'group.ownerTable.priceTimeClose';
  return (
    <p
      data-testid="price-timestamps"
      style={{
        color: 'var(--surface-muted-color)',
        fontSize: '0.85rem',
        margin: '0 0 0.5rem',
      }}
    >
      {t(key, values)}
    </p>
  );
}

export default PriceTimestamps;
