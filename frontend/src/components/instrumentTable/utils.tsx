import type { ReactNode } from 'react';
import { percent } from '@/lib/money';
import { isCashInstrument } from '@/lib/instruments';
import { isCostBasisUnreliable } from '@/lib/costBasis';
import i18n from '@/i18n';
import statusStyles from '@/styles/status.module.css';
import type { InstrumentGroupDefinition, InstrumentSummary } from '@/types';
import type { GroupedRows, GroupingMode, GroupTotals, RowWithCost } from './types';

const UNGROUPED_KEY = '__ungrouped__';

const GROUP_SUMMARY_SORT_MAP: Partial<Record<keyof RowWithCost, keyof GroupTotals>> = {
  ticker: 'labelValue',
  name: 'labelValue',
  currency: 'labelValue',
  instrument_type: 'labelValue',
  units: 'units',
  cost: 'cost',
  market_value_gbp: 'marketValue',
  gain_gbp: 'gain',
  change_7d_pct: 'change7dPct',
  change_30d_pct: 'change30dPct',
  change_90d_pct: 'change90dPct',
  change_1y_pct: 'change1yPct',
  gain_pct: 'gainPct',
};

export function collectExchanges(rows: InstrumentSummary[]): string[] {
  const values = new Set<string>();
  for (const row of rows) {
    // Cash carries its currency (e.g. "GBP") as `exchange`; it is not a venue.
    if (isCashInstrument(row)) continue;
    const exchange = row.exchange?.trim();
    if (exchange) {
      values.add(exchange);
    }
  }
  return Array.from(values).sort((a, b) => a.localeCompare(b));
}

export function filterRowsByExchange(
  rows: InstrumentSummary[],
  exchanges: string[],
  selectedExchanges: string[],
): InstrumentSummary[] {
  if (!rows.length) return [];
  if (!exchanges.length) return rows;
  if (!selectedExchanges.length) return [];
  const selectedSet = new Set(selectedExchanges);
  return rows.filter((row) => {
    if (isCashInstrument(row)) return true;
    const exchange = row.exchange?.trim();
    if (!exchange) return true;
    return selectedSet.has(exchange);
  });
}

export function createRowsWithCost(rows: InstrumentSummary[]): RowWithCost[] {
  return rows.map((row) => {
    const cost = row.market_value_gbp - row.gain_gbp;
    const gain_pct =
      row.gain_pct !== undefined && row.gain_pct !== null
        ? row.gain_pct
        : cost
          ? (row.gain_gbp / cost) * 100
          : 0;
    return { ...row, cost, gain_pct };
  });
}

export function buildCategoryLookup(groupDefinitions: InstrumentGroupDefinition[]) {
  const byGroup = new Map<string, { key: string; label: string }>();
  const categories = new Map<string, string>();

  for (const definition of groupDefinitions) {
    const rawCategory = typeof definition.category === 'string' ? definition.category.trim() : '';
    if (!rawCategory) continue;

    const categoryKey = rawCategory.toLocaleLowerCase();
    const categoryLabel =
      typeof definition.category_name === 'string' && definition.category_name.trim()
        ? definition.category_name.trim()
        : formatCategoryLabel(rawCategory);
    if (!categories.has(categoryKey)) {
      categories.set(categoryKey, categoryLabel);
    }

    const aliasValues: string[] = [];
    if (typeof definition.id === 'string') aliasValues.push(definition.id);
    if (typeof definition.name === 'string') aliasValues.push(definition.name);
    if (Array.isArray(definition.aliases)) {
      for (const alias of definition.aliases) {
        if (typeof alias === 'string') aliasValues.push(alias);
      }
    }

    for (const alias of aliasValues) {
      const trimmed = alias.trim();
      if (!trimmed) continue;
      const key = trimmed.toLocaleLowerCase();
      if (!byGroup.has(key)) {
        byGroup.set(key, { key: categoryKey, label: categoryLabel });
      }
    }
  }

  return { byGroup, categories };
}

type GroupingOptions = {
  ungroupedLabel: string;
  getGroupKey: (row: RowWithCost) => string | null | undefined;
  getGroupLabel?: (input: { key: string; raw: string; row: RowWithCost }) => string | null | undefined;
};

export function createGroups(
  rows: RowWithCost[],
  sortKey: keyof RowWithCost | null,
  asc: boolean,
  groupingMode: GroupingMode,
  labels: { ungroupedLabel: string; uncategorisedLabel: string; unknownSectorLabel?: string },
  categoryLookup: ReturnType<typeof buildCategoryLookup>,
): ReadonlyArray<GroupedRows> {
  if (!rows.length) return [];

  if (groupingMode === 'flat') {
    return createGroupedRows(rows, sortKey, asc, {
      ungroupedLabel: '',
      getGroupKey: () => 'all',
      getGroupLabel: () => '',
    });
  }

  if (groupingMode === 'sector') {
    // createGroupedRows trims and lowercases keys, so "Financials" and
    // "financials" share one group; blank sectors land in the unknown bucket.
    return createGroupedRows(rows, sortKey, asc, {
      ungroupedLabel: labels.unknownSectorLabel ?? 'Unknown sector',
      getGroupKey: (row) => row.sector ?? null,
      getGroupLabel: ({ raw }) => raw,
    });
  }

  if (groupingMode === 'category') {
    return createGroupedRows(rows, sortKey, asc, {
      ungroupedLabel: labels.uncategorisedLabel,
      getGroupKey: (row) => {
        const base = row.grouping?.trim();
        if (!base) return null;
        const entry = categoryLookup.byGroup.get(base.toLocaleLowerCase());
        return entry?.key ?? null;
      },
      getGroupLabel: ({ key }) => categoryLookup.categories.get(key) ?? formatCategoryLabel(key),
    });
  }

  return createGroupedRows(rows, sortKey, asc, {
    ungroupedLabel: labels.ungroupedLabel,
    getGroupKey: (row) => row.grouping ?? null,
    getGroupLabel: ({ raw }) => raw,
  });
}

function createGroupedRows(
  rows: RowWithCost[],
  sortKey: keyof RowWithCost | null,
  asc: boolean,
  options: GroupingOptions,
): GroupedRows[] {
  const map = new Map<string, { key: string; label: string; rows: RowWithCost[] }>();
  const ordered: { key: string; label: string; rows: RowWithCost[] }[] = [];

  for (const row of rows) {
    const rawKey = options.getGroupKey(row);
    const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
    const key = trimmed ? trimmed.toLocaleLowerCase() : UNGROUPED_KEY;
    let group = map.get(key);
    if (!group) {
      const label =
        key === UNGROUPED_KEY
          ? options.ungroupedLabel
          : options.getGroupLabel?.({ key, raw: trimmed, row }) ?? (trimmed || options.ungroupedLabel);
      group = { key, label, rows: [] };
      map.set(key, group);
      ordered.push(group);
    }
    group.rows.push(row);
  }

  const groups = ordered.map((group) => ({
    key: group.key,
    label: group.label,
    rows: group.rows,
    totals: calculateGroupTotals(group.rows, group.label),
  }));

  // A null sortKey means the column has no group total: keep first-appearance order.
  const totalsKey = sortKey ? GROUP_SUMMARY_SORT_MAP[sortKey] : undefined;
  if (totalsKey) {
    groups.sort((a, b) => {
      const va = a.totals[totalsKey];
      const vb = b.totals[totalsKey];
      if (typeof va === 'string' || typeof vb === 'string') {
        const cmp = String(va ?? '').localeCompare(String(vb ?? ''));
        return asc ? cmp : -cmp;
      }
      // Null totals (e.g. gain/cost for an all-unreliable-cost group, #8531)
      // sort last in either direction rather than masquerading as zero.
      const aMissing = typeof va !== 'number' || !Number.isFinite(va);
      const bMissing = typeof vb !== 'number' || !Number.isFinite(vb);
      if (aMissing || bMissing) {
        if (aMissing && bMissing) return 0;
        return aMissing ? 1 : -1;
      }
      const na = va as number;
      const nb = vb as number;
      if (na === nb) return 0;
      return asc ? na - nb : nb - na;
    });
  }

  return groups;
}

export function formatCategoryLabel(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toLocaleUpperCase() + part.slice(1))
    .join(' ');
}

export function sanitizeGroupKey(key: string): string {
  const sanitized = key.replace(/[^a-zA-Z0-9_-]/g, '-');
  return sanitized || 'group';
}

/**
 * Sum money values as whole pence, so a total equals the sum of the rows as
 * displayed (2dp): sub-penny float noise on rows that each show £0.00 must not
 * add up to a visible nonzero total (#7653).
 */
function sumPence<T>(rows: T[], accessor: (row: T) => number): number {
  const pence = rows.reduce((sum, row) => sum + Math.round(accessor(row) * 100), 0);
  return pence / 100;
}

export function calculateGroupTotals(rows: RowWithCost[], label: string): GroupTotals {
  const totalUnits = rows.reduce((sum, row) => sum + (row.units ?? 0), 0);
  const totalMarket = sumPence(rows, (row) => row.market_value_gbp);
  // Rows with an unknown cost basis carry a guessed cost (== market value) and a
  // meaningless £0 gain; leave them out of cost/gain so they don't dilute the totals.
  // Rows with an implausible booked cost (#8472) have no gain at all.
  const costKnown = rows.filter((row) => !isCostBasisUnreliable(row.cost_basis_source));
  const totalGain = sumPence(costKnown, (row) => row.gain_gbp);
  const totalCost = sumPence(costKnown, (row) => row.cost);
  // With no reliable cost at all, gain/cost/gain % are unknown rather than £0 (#8531).
  const hasKnownCost = costKnown.length > 0;
  const gainPct =
    hasKnownCost && Math.abs(totalCost) > 1e-9 ? (totalGain / totalCost) * 100 : null;
  // Distinct tickers, not rows: the "(N)" group label counts rows, so two lots
  // of one ticker show "(2)" with their units still summed (#8531).
  const instrumentCount = new Set(rows.map((row) => row.ticker)).size;

  const weightedAverage = (accessor: (row: RowWithCost) => number | null | undefined): number | null => {
    let numerator = 0;
    let denominator = 0;
    for (const row of rows) {
      const value = accessor(row);
      if (value == null || !Number.isFinite(value)) continue;
      const weight = row.market_value_gbp;
      if (!Number.isFinite(weight) || weight === 0) continue;
      numerator += value * weight;
      denominator += weight;
    }
    return denominator ? numerator / denominator : null;
  };

  return {
    labelValue: label,
    units: totalUnits,
    instrumentCount,
    cost: hasKnownCost ? totalCost : null,
    marketValue: totalMarket,
    gain: hasKnownCost ? totalGain : null,
    gainPct,
    change7dPct: weightedAverage((row) => row.change_7d_pct),
    change30dPct: weightedAverage((row) => row.change_30d_pct),
    change90dPct: weightedAverage((row) => row.change_90d_pct),
    change1yPct: weightedAverage((row) => row.change_1y_pct),
  };
}

type StatusVariant = 'positive' | 'negative' | 'neutral';

const STATUS_CLASS_MAP: Record<StatusVariant, string> = {
  positive: statusStyles.positive,
  negative: statusStyles.negative,
  neutral: statusStyles.neutral,
};

export function cashFirstComparator(a: RowWithCost, b: RowWithCost): number {
  const aCash = isCashInstrument(a);
  const bCash = isCashInstrument(b);
  if (aCash && !bCash) return -1;
  if (!aCash && bCash) return 1;
  return 0;
}

function classifyStatus(value: number | null | undefined): StatusVariant {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) {
    return 'neutral';
  }
  return value > 0 ? 'positive' : 'negative';
}

export function getStatusPresentation(value: number | null | undefined): { className: string; prefix: string } {
  const variant = classifyStatus(value);
  const prefix = variant === 'positive' ? '▲' : variant === 'negative' ? '▼' : '';
  return { className: STATUS_CLASS_MAP[variant], prefix };
}

/** ``value`` (GBP) with an up/down marker, formatted by ``format`` (#9768). */
export function formatSignedMoney(value: number, format: (value: number) => string): ReactNode {
  const { className, prefix } = getStatusPresentation(value);
  return <span className={className}>{`${prefix}${format(value)}`}</span>;
}

export function formatSignedPercent(value: number | null | undefined): ReactNode {
  const { className, prefix } = getStatusPresentation(value);
  return <span className={className}>{`${prefix}${percent(value, 1)}`}</span>;
}

export function mergeGroupOptions(base: Iterable<string>, extras: Iterable<string | null | undefined>): string[] {
  const map = new Map<string, string>();
  for (const value of [...base, ...extras]) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (!map.has(key)) map.set(key, trimmed);
  }
  return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
}

export function splitTickerParts(value: string): { ticker: string; exchange: string } {
  const [sym, exch] = value.split('.', 2);
  const ticker = sym?.trim() ?? '';
  const exchange = (exch?.trim() ?? 'L') || 'L';
  return { ticker, exchange };
}

export function formatUnits(value: number): string {
  return new Intl.NumberFormat(i18n.language).format(value);
}
