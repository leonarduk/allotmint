// Shared look of the Recharts charts on Pension Forecast (#12128). Colours come
// from the theme tokens in index.css, so both themes stay readable (#10457).

const TEXT = 'var(--surface-card-color)';

/**
 * Spread onto `<Tooltip>`. Recharts defaults to a white box and colours each
 * line of text by its series, so both box and text are set from the tokens.
 */
export const chartTooltipProps = {
  contentStyle: {
    backgroundColor: 'var(--surface-card-bg)',
    border: '1px solid var(--surface-card-border)',
    color: TEXT,
  },
  labelStyle: { color: TEXT, fontWeight: 600 },
  itemStyle: { color: TEXT },
  cursor: { fill: 'rgba(128, 128, 128, 0.15)' },
};

export const chartTickStyle = {
  fill: 'var(--surface-muted-color)',
  fontSize: 12,
};

/** A short axis label in pounds, such as £450K or £1.35M. */
export function formatMoneyTick(value: number, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'GBP',
    notation: 'compact',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);
}

/** Spread onto a money `<YAxis>`. */
export const moneyAxisProps = {
  width: 'auto' as const,
  tick: chartTickStyle,
  tickFormatter: (value: number) => formatMoneyTick(value),
};
