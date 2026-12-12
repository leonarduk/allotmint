import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  getRetirementReadinessHistory,
  getPensionSettings,
  getRetirementReadinessLatest,
  type PensionForecastSettings,
  runRetirementReadiness,
  type RetirementReadinessReport,
  type RetirementReadinessTrendPoint,
} from '../api';
import ChartText from './ChartText';
import { readinessTrendSummary } from '../lib/chartSummaries';
import {
  chartTickStyle,
  chartTooltipProps,
  moneyAxisProps,
} from '../lib/chartTheme';
import RetirementReadinessHeadline from './RetirementReadinessHeadline';
import RetirementReadinessInputs from './RetirementReadinessInputs';
import {
  includedParts,
  joinList,
  SCOPE_PART_DEFAULTS,
  type ScopePart,
  staleInputs,
} from './retirementReadinessSummary';
import { revealAnchor } from '../utils/openDetails';

// Retirement readiness monitor (#10484): the stored report's historical
// drawdown figures, their trend across runs, and a "Run now" button. It only
// shows the backend's deterministic figures -- it computes nothing itself.

function errorStatus(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function RetirementReadinessCard({
  owner,
  ownerName = owner,
}: {
  owner: string;
  /** Shown where the report's notes name the account holder by id. */
  ownerName?: string;
}) {
  const { t } = useTranslation();
  const [report, setReport] = useState<RetirementReadinessReport | null>(null);
  const [trend, setTrend] = useState<RetirementReadinessTrendPoint[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [saved, setSaved] = useState<PensionForecastSettings | null>(null);

  const money = useMemo(
    () =>
      new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: 'GBP',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    []
  );

  const load = useCallback(async () => {
    if (!owner) return;
    setError(null);
    try {
      const [latest, history] = await Promise.all([
        getRetirementReadinessLatest(owner),
        getRetirementReadinessHistory(owner),
      ]);
      setReport(latest);
      setTrend(history.trend);
      // The page's current saved inputs, to flag a run that predates them. A
      // failure here only hides that flag; the stored run still shows.
      setSaved(await getPensionSettings(owner).catch(() => null));
    } catch (err) {
      setReport(null);
      setTrend([]);
      // 404 = no report stored yet; the card offers "Run now" instead.
      if (errorStatus(err) !== 404) setError(errorMessage(err));
    }
  }, [owner]);

  useEffect(() => {
    void load();
  }, [load]);

  // A link to this card arrives before the card is drawn.
  useEffect(() => {
    if (window.location.hash === '#retirement-readiness-heading') {
      revealAnchor(window.location.hash);
    }
  }, []);

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    try {
      await runRetirementReadiness(owner);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  const simulation = report?.results.simulation;
  // The first and last window actually replayed: a plan mix with a short
  // series (gold, say) starts well after the data set does.
  const startYears = simulation?.windows.start_years ?? [];
  const stale = report ? staleInputs(report.inputs, saved) : [];
  const parts = report ? includedParts(report.inputs) : null;
  const fullRow = simulation?.sustainable_income.reduce<
    (typeof simulation.sustainable_income)[number] | null
  >(
    (best, row) => (!best || row.survival_pct > best.survival_pct ? row : best),
    null
  );
  const partList = (items: ScopePart[]) =>
    joinList(
      items.map((part) =>
        t(`retirementReadiness.part.${part}`, SCOPE_PART_DEFAULTS[part])
      ),
      t('retirementReadiness.listAnd', 'and')
    );
  const staleLabels: Record<string, string> = {
    retirement_age: t(
      'retirementReadiness.stale.retirement_age',
      'retirement age'
    ),
    death_age: t('retirementReadiness.stale.death_age', 'plan until age'),
    state_pension_annual: t(
      'retirementReadiness.stale.state_pension_annual',
      'State Pension'
    ),
  };
  // Page edits made after the run count as changes too (#11887), but only
  // where the run's own comparison has not already named the input.
  const changedLabels = report
    ? [
        ...report.assumption_changes.map((c) => c.label),
        ...stale
          .filter(
            (item) =>
              !report.assumption_changes.some((c) => c.input === item.key)
          )
          .map((item) => staleLabels[item.key])
          .filter((label): label is string => Boolean(label)),
      ]
    : [];
  const chartData = trend.filter(
    (point) => point.sustainable_income_gbp != null
  );

  return (
    <section
      aria-labelledby="retirement-readiness-heading"
      className="space-y-4 rounded-3xl border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-6 shadow-sm"
      data-testid="retirement-readiness-card"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2
            id="retirement-readiness-heading"
            className="text-2xl font-semibold text-[var(--surface-card-color)]"
          >
            {t(
              'retirementReadiness.heading',
              'Retirement readiness: historical drawdown test'
            )}
          </h2>
          <p className="text-sm text-[var(--surface-muted-color)]">
            {simulation && startYears.length > 0
              ? t(
                  'retirementReadiness.descriptionWindows',
                  "The projected pot replayed through every complete {{years}}-year window of historical returns starting {{first}} to {{last}}, in today's money.",
                  {
                    years: simulation.horizon_years,
                    first: startYears[0],
                    last: startYears[startYears.length - 1],
                  }
                )
              : t(
                  'retirementReadiness.description',
                  "The projected pot replayed through historical sequences of returns, in today's money."
                )}
          </p>
        </div>
        <button
          type="button"
          onClick={handleRun}
          disabled={running || !owner}
          className="rounded-full bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
        >
          {running
            ? t('retirementReadiness.running', 'Running…')
            : t('retirementReadiness.runNow', 'Run now')}
        </button>
      </header>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {!report && !error && (
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t(
            'retirementReadiness.empty',
            'No readiness report yet. Run it to replay the historical windows.'
          )}{' '}
          <span data-testid="retirement-readiness-empty-explain">
            {t(
              'retirementReadiness.emptyExplain',
              "Running replays your projected pot through past market periods in today's money and saves the result as this card's report. It does not change your plan or settings."
            )}
          </span>
        </p>
      )}
      {report && simulation && (
        <>
          <p className="text-xs text-[var(--surface-muted-color)]">
            {t('retirementReadiness.runDate', 'Last run {{date}}', {
              date: report.run_date,
            })}
          </p>
          {stale.length > 0 && (
            <p
              role="status"
              className="text-sm text-amber-800"
              data-testid="retirement-readiness-stale"
            >
              {t(
                'retirementReadiness.stale.message',
                'This run is out of date. The page now has {{changes}}. Run now to test the current values.',
                {
                  changes: stale
                    .map((item) => {
                      const isMoney = item.key === 'state_pension_annual';
                      return t(
                        'retirementReadiness.stale.change',
                        '{{label}} {{value}} (run used {{run}})',
                        {
                          label: staleLabels[item.key],
                          value: isMoney
                            ? money.format(item.saved)
                            : item.saved,
                          run: isMoney ? money.format(item.run) : item.run,
                        }
                      );
                    })
                    .join(', '),
                }
              )}
            </p>
          )}
          <RetirementReadinessInputs
            inputs={report.inputs}
            money={money}
            staleKeys={stale.map((item) => item.key)}
          />
          {parts && (
            <p
              className="text-sm text-[var(--surface-card-color)]"
              data-testid="retirement-readiness-scope"
            >
              {t(
                'retirementReadiness.scope',
                'This test counts {{included}}. It leaves out {{excluded}}, so it is not comparable with the forecast above.',
                {
                  included: partList(parts.included),
                  excluded: partList(parts.excluded),
                }
              )}
            </p>
          )}
          {fullRow && fullRow.income_gbp != null && (
            <RetirementReadinessHeadline
              inputs={report.inputs}
              income={money.format(fullRow.income_gbp)}
              survivalPct={fullRow.survival_pct}
              windowCount={simulation.windows.count}
              horizonYears={simulation.horizon_years}
              outOfDate={stale.length > 0}
            />
          )}
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-[var(--surface-muted-color)]">
                <th className="py-1 pr-4 font-medium">
                  {t('retirementReadiness.survival', 'Windows survived')}
                </th>
                <th className="py-1 text-right font-medium">
                  {t(
                    'retirementReadiness.income',
                    'Highest real income a year'
                  )}
                </th>
              </tr>
            </thead>
            <tbody>
              {simulation.sustainable_income.map((level) => (
                <tr key={level.survival_pct}>
                  <td className="py-1 pr-4">{level.survival_pct}%</td>
                  <td className="py-1 text-right font-semibold">
                    {money.format(level.income_gbp)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="space-y-1 text-sm text-[var(--surface-muted-color)]">
            {(['worst', 'median', 'best'] as const).map((name) => {
              const row = simulation[name];
              if (!row) return null;
              return (
                <li key={name}>
                  {t(`retirementReadiness.window.${name}`, `${name} window`)}:{' '}
                  {row.start_year}–{row.end_year},{' '}
                  {money.format(row.sustainable_income_gbp)}
                </li>
              );
            })}
            <li>
              {t(
                'retirementReadiness.windowsCount',
                '{{count}} windows of {{years}} years',
                {
                  count: simulation.windows.count,
                  years: simulation.horizon_years,
                }
              )}
            </li>
          </ul>
          {report.attribution && (
            <p
              className="text-sm text-[var(--surface-muted-color)]"
              data-testid="retirement-readiness-attribution"
            >
              {t('retirementReadiness.change', 'Since {{date}}: {{change}}', {
                date: report.attribution.previous_run_date,
                change: money.format(report.attribution.change_gbp),
              })}{' '}
              ({t('retirementReadiness.contributions', 'contributions')}{' '}
              {money.format(report.attribution.parts_gbp.contributions)},{' '}
              {t('retirementReadiness.markets', 'markets')}{' '}
              {money.format(report.attribution.parts_gbp.markets)},{' '}
              {t('retirementReadiness.assumptions', 'assumptions')}{' '}
              {money.format(report.attribution.parts_gbp.assumptions)}
              {report.attribution.parts_gbp.data_revision !== 0 && (
                <>
                  , {t('retirementReadiness.dataRevision', 'data revisions')}{' '}
                  {money.format(report.attribution.parts_gbp.data_revision)}
                </>
              )}
              )
            </p>
          )}
          {chartData.length > 1 && (
            <ReadinessTrend points={chartData} money={money} />
          )}
          {[...report.market.flags, ...changedLabels].length > 0 && (
            <ul
              className="list-disc space-y-1 pl-5 text-sm text-amber-800"
              aria-label={t('retirementReadiness.flagsLabel', 'Flags')}
            >
              {report.market.flags.map((flag) => (
                <li key={flag}>{flag}</li>
              ))}
              {changedLabels.map((label) => (
                <li key={label}>
                  {t(
                    'retirementReadiness.changed',
                    'Changed since the last run: {{label}}',
                    { label }
                  )}
                </li>
              ))}
            </ul>
          )}
          {/* The template narrative repeats the figures and caveats shown here; only a model summary adds anything. */}
          {report.narrative.source === 'llm' && (
            <p
              className="whitespace-pre-line text-sm text-[var(--surface-muted-color)]"
              data-testid="retirement-readiness-narrative"
            >
              {report.narrative.text}
            </p>
          )}
          {report.results.data_notes.length > 0 && (
            <details className="text-xs text-[var(--surface-muted-color)]">
              <summary className="cursor-pointer font-medium">
                {t('retirementReadiness.dataNotes')}
              </summary>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {report.results.data_notes.map((note) => (
                  // The stored report names the holder by id (#12186).
                  <li key={note}>
                    {note.replaceAll(`${owner}'s`, `${ownerName}'s`)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <ul
            className="space-y-1 text-xs text-[var(--surface-muted-color)]"
            aria-label={t('retirementReadiness.caveatsLabel', 'Caveats')}
          >
            {report.caveats.map((caveat) => (
              <li key={caveat}>{caveat}</li>
            ))}
          </ul>
          {/* Where to take the adviser caveat, in the card below (#12133). */}
          <p className="flex flex-wrap gap-x-4 text-xs">
            <a href="#official-fcaRegister" className="underline">
              {t('officialServices.adviserLink')}
            </a>
            <a href="#official-pensionWise" className="underline">
              {t('officialServices.guidanceLink')}
            </a>
          </p>
        </>
      )}
    </section>
  );
}

function ReadinessTrend({
  points,
  money,
}: {
  points: RetirementReadinessTrendPoint[];
  money: Intl.NumberFormat;
}) {
  const { t } = useTranslation();
  const formatMoney = (value: number) => money.format(value);
  const date = t('charts.runDate');
  const income = t('retirementReadiness.income', 'Highest real income a year');
  return (
    <div className="space-y-2">
      <div className="h-56" data-testid="retirement-readiness-trend">
        <ResponsiveContainer
          width="100%"
          height="100%"
          minWidth={1}
          minHeight={1}
        >
          <LineChart
            data={points}
            aria-label={t('charts.trendLabel')}
            aria-describedby="retirement-readiness-trend-summary"
          >
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="run_date" tick={chartTickStyle} />
            <YAxis {...moneyAxisProps} />
            <Tooltip
              {...chartTooltipProps}
              formatter={(value) => formatMoney(Number(value))}
            />
            <Line
              type="monotone"
              dataKey="sustainable_income_gbp"
              name={income}
              stroke="#2563eb"
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ChartText
        id="retirement-readiness-trend-summary"
        summary={readinessTrendSummary(t, points, formatMoney)}
        table={{
          columns: [date, income],
          rows: points.map((point) => [
            point.run_date,
            formatMoney(point.sustainable_income_gbp ?? 0),
          ]),
        }}
      />
    </div>
  );
}
