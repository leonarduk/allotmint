import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  getPropertyHistory,
  getPropertySummary,
  type PropertyHistoryPoint,
  type PropertySummary,
} from '../api';
import { useIncludeProperty } from '../hooks/useIncludeProperty';
import { money } from '../lib/money';
import { StepSparkline } from './StepSparkline';

/** A recorded figure older than this is called out, not hidden. */
const STALE_AFTER_DAYS = 180;

const isStale = (date: string | null, now = Date.now()): boolean => {
  if (!date) return false;
  const then = Date.parse(date);
  return Number.isFinite(then) && (now - then) / 86_400_000 > STALE_AFTER_DAYS;
};

type Props = {
  /** The owners whose total worth is on screen. */
  owners: string[];
  /** Total value of their investments, as the page already shows it. */
  investmentsGbp: number;
};

const NEGATIVE = 'text-red-400';

/**
 * Optional "Include property" figure for the group page (#11788): house value
 * less mortgage, each weighted by the owners' share, added to the investments
 * total with its breakdown. Off by default and remembered per browser. It is
 * information only and never feeds the investment figures above it; with no
 * property recorded for these owners it renders nothing.
 */
export function PropertyEquitySummary({ owners, investmentsGbp }: Props) {
  const { t } = useTranslation();
  const [include, setInclude] = useIncludeProperty();
  const [summary, setSummary] = useState<{
    key: string;
    data: PropertySummary;
  } | null>(null);
  const key = [...owners].sort().join('+');

  useEffect(() => {
    if (!key) return undefined;
    let current = true;
    getPropertySummary(key.split('+')).then(
      (data) => {
        if (current) setSummary({ key, data });
      },
      () => {
        // The figure is an optional extra: a failure leaves the page as it was.
        if (current) setSummary(null);
      }
    );
    return () => {
      current = false;
    };
  }, [key]);

  // Worth over time is fetched only while the toggle is on (#11812).
  const [history, setHistory] = useState<{
    key: string;
    series: PropertyHistoryPoint[];
  } | null>(null);
  useEffect(() => {
    if (!key || !include) return undefined;
    let current = true;
    getPropertyHistory(key.split('+')).then(
      (result) => {
        if (current) setHistory({ key, series: result.series ?? [] });
      },
      () => {
        // Optional extra: a failure just leaves the chart out.
        if (current) setHistory(null);
      }
    );
    return () => {
      current = false;
    };
  }, [key, include]);

  const data = summary?.key === key ? summary.data : null;
  const series = history?.key === key ? history.series : [];
  if (!data || !Array.isArray(data.properties) || data.properties.length === 0)
    return null;

  const total = investmentsGbp + data.net_gbp;
  return (
    <section
      aria-label={t('group.property.heading')}
      className="my-4 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-4"
    >
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={include}
          onChange={(e) => setInclude(e.target.checked)}
        />
        {t('group.property.include')}
      </label>
      {include && (
        <div className="mt-3 space-y-2 text-sm">
          <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            <dt>{t('group.property.investments')}</dt>
            <dd className="text-right">{money(investmentsGbp)}</dd>
            <dt>{t('group.property.value')}</dt>
            <dd className="text-right">{money(data.value_gbp)}</dd>
            <dt>{t('group.property.mortgage')}</dt>
            <dd className="text-right">{money(-data.mortgage_gbp)}</dd>
            <dt>{t('group.property.net')}</dt>
            <dd className={`text-right ${data.net_gbp < 0 ? NEGATIVE : ''}`}>
              {money(data.net_gbp)}
            </dd>
            <dt className="font-semibold">{t('group.property.total')}</dt>
            <dd
              className="text-right font-semibold"
              data-testid="total-worth-with-property"
            >
              {money(total)}
            </dd>
          </dl>
          {data.net_gbp < 0 && (
            <p role="status" className={NEGATIVE}>
              {t('group.property.negativeEquity')}
            </p>
          )}
          <ul className="space-y-1 text-[var(--surface-muted-color)]">
            {data.properties.map((line) => (
              <li key={line.id ?? line.name}>
                {t('group.property.line', {
                  name: line.name,
                  share: line.ownership_pct,
                  value: money(line.value_gbp),
                  valueDate: line.value_date,
                  mortgage: money(line.mortgage_gbp),
                  net: money(line.net_gbp),
                })}
                {line.mortgage_date &&
                  ` ${t('group.property.mortgageAsOf', { date: line.mortgage_date })}`}
                {(isStale(line.value_date) || isStale(line.mortgage_date)) && (
                  <span className="ml-1 text-amber-400">
                    {t('group.property.stale')}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {series.length >= 2 && (
            <div data-testid="property-worth-history">
              <h3 className="font-medium">
                {t('group.property.historyHeading')}
              </h3>
              <StepSparkline
                label={t('group.property.historyLabel')}
                points={series.map((p) => ({ date: p.date, value: p.net_gbp }))}
                until={new Date().toISOString().slice(0, 10)}
                width={320}
                height={64}
                className="text-[var(--surface-card-color)]"
              />
              <ul className="mt-1 space-y-0.5 text-[var(--surface-muted-color)]">
                {[...series].reverse().map((p) => (
                  <li key={p.date}>
                    {t('group.property.historyLine', {
                      date: p.date,
                      net: money(p.net_gbp),
                      value: money(p.value_gbp),
                      mortgage: money(p.mortgage_gbp),
                    })}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-[var(--surface-muted-color)]">
                {t('group.property.historyNote')}
              </p>
            </div>
          )}
          <p className="text-xs text-[var(--surface-muted-color)]">
            {t('group.property.note')}
          </p>
        </div>
      )}
    </section>
  );
}
