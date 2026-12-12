import type { TFunction } from 'i18next';
import type { CsvCell } from './tableCsv';
import type {
  CurrencyAmounts,
  DividendHoldingRow,
  DividendPeriodRow,
} from './dividends';
import { percent } from './money';

/** The page's own formatters, so the CSV carries the text the table shows. */
export interface DividendCsvFormat {
  t: TFunction;
  language: string;
  amounts: (amounts: CurrencyAmounts, paidIn?: CurrencyAmounts) => string;
  money: (gbp: number) => string;
}

export function periodCsvRows(
  rows: DividendPeriodRow[],
  f: DividendCsvFormat
): CsvCell[][] {
  return rows.map((row) => [
    row.period || f.t('dividends.undated'),
    row.payments,
    f.amounts(row.amounts),
  ]);
}

/** A percentage with the same estimate markers the table appends. */
function markedPercent(
  value: { pct: number; estimated: boolean; partYear?: boolean } | null,
  f: DividendCsvFormat
): string {
  if (!value) return f.t('dividends.none');
  const marks = [
    value.estimated && f.t('dividends.estimatedMarker'),
    value.partYear && f.t('dividends.partYearMarker'),
  ].filter(Boolean);
  return [percent(value.pct), ...marks].join(' ');
}

function riskCsvCells(
  risk: DividendHoldingRow['risk12m'],
  f: DividendCsvFormat
): CsvCell[] {
  const marker =
    risk?.basis === 'price'
      ? f.t('dividends.priceOnlyMarker')
      : risk?.basis === 'partial'
        ? f.t('dividends.partialDividendsMarker')
        : '';
  const volatility = risk ? percent(risk.volatilityPct) : f.t('dividends.none');
  const sharpe =
    risk?.sharpe != null
      ? new Intl.NumberFormat(f.language, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(risk.sharpe)
      : f.t('dividends.none');
  return [[volatility, marker].filter(Boolean).join(' '), sharpe];
}

function holdingLabel(row: DividendHoldingRow, f: DividendCsvFormat): string {
  if (!row.ticker) return f.t('dividends.unattributed');
  const named = row.name ? `${row.ticker} — ${row.name}` : row.ticker;
  return row.includesAttributionOnly
    ? `${named} ${f.t('dividends.estimatedMarker', 'est.')}`
    : named;
}

export function holdingCsvHeaders(t: TFunction, withRisk: boolean): string[] {
  return [
    t('dividends.holding'),
    t('dividends.marketValue'),
    t('dividends.payments'),
    t('dividends.lastPaid'),
    t('dividends.trailing12m'),
    t('dividends.allTime'),
    t('dividends.yield12m'),
    t('dividends.totalReturn12m'),
    ...(withRisk
      ? [t('dividends.volatility12m'), t('dividends.sharpe12m')]
      : []),
  ];
}

export function holdingCsvRows(
  rows: DividendHoldingRow[],
  withRisk: boolean,
  f: DividendCsvFormat
): CsvCell[][] {
  return rows.map((row) => {
    const none = f.t('dividends.none');
    const history: CsvCell[] =
      row.payments === 0
        ? [f.t('dividends.noHistory'), '', '', '']
        : [
            row.payments,
            row.lastPaid ?? '',
            f.amounts(row.trailing12m, row.total),
            f.amounts(row.total),
          ];
    return [
      holdingLabel(row, f),
      row.marketValueGbp === null ? none : f.money(row.marketValueGbp),
      ...history,
      markedPercent(row.yield12m, f),
      markedPercent(row.totalReturn12m, f),
      ...(withRisk ? riskCsvCells(row.risk12m, f) : []),
    ];
  });
}
