import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import {
  formatCloseDate,
  formatQuoteTime,
  latestPriceTimes,
  type LatestPriceTimes,
} from '../lib/priceTimestamps';
import type { Account } from '../types';

const DEFAULT_STYLE: CSSProperties = {
  color: 'var(--surface-muted-color)',
  fontSize: '0.85rem',
  margin: '0 0 0.5rem',
};

type NoteProps = Partial<LatestPriceTimes> & {
  /** ISO time of the live quotes behind a "today" change shown on the page. */
  liveTime?: string | null;
  /** Replaces the default muted style, for use on a coloured panel. */
  className?: string;
};

function storedKey(quoteTime: unknown, closeDate: unknown): string | null {
  if (quoteTime && closeDate) return 'group.ownerTable.priceTimeQuoteAndClose';
  if (quoteTime) return 'group.ownerTable.priceTimeQuote';
  if (closeDate) return 'group.ownerTable.priceTimeClose';
  return null;
}

/**
 * A page's one statement of price time (#12074): when the stored prices every
 * total uses are from and, where a page shows a live "today" change, when that
 * is from. Renders nothing when neither is known.
 */
export function PriceTimeNote({
  quoteTime,
  closeDate,
  liveTime,
  className,
}: NoteProps) {
  const { t } = useTranslation();
  const key = storedKey(quoteTime, closeDate);
  if (!key && !liveTime) return null;
  const sentences = [
    key &&
      t(key, {
        time: quoteTime ? formatQuoteTime(quoteTime) : '',
        date: closeDate ? formatCloseDate(closeDate) : '',
      }),
    liveTime &&
      t('group.ownerTable.priceTimeLive', { time: formatQuoteTime(liveTime) }),
  ];
  return (
    <p
      data-testid="price-timestamps"
      className={className}
      style={className ? undefined : DEFAULT_STYLE}
    >
      {sentences.filter(Boolean).join(' ')}
    </p>
  );
}

/** {@link PriceTimeNote} for the newest stored prices behind `accounts`. */
export function PriceTimestamps({
  accounts,
  ...rest
}: Pick<NoteProps, 'liveTime' | 'className'> & { accounts: Account[] }) {
  return <PriceTimeNote {...latestPriceTimes(accounts)} {...rest} />;
}

export default PriceTimestamps;
