import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bar,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { getMortgageProjection, type MortgageProjection } from '../api';
import {
  incomeMilestones,
  isShortfall,
  retirementDate,
  retirementYearIncome,
  savingsCovered,
  settledAmount,
  lumpSumDependency,
  type CashflowEntry,
  type CashflowPerson,
  type CashflowRow,
  type CashflowStatus,
} from '../utils/pensionCashflow';
import { chartPoints, type ChartPoint } from '../utils/pensionCashflowChart';
import {
  downloadCashflowCsv,
  downloadYearCsv,
  priceBasisLabel,
} from '../lib/pensionCashflowCsv';
import { savingsVerdictText } from '../lib/savingsVerdictText';
import { planRows } from '../utils/savedPlan';
import AnnuitySummary from './AnnuitySummary';
import GlossaryTerm from './GlossaryTerm';
import ChartText from './ChartText';
import {
  cashflowSummary,
  wealthSummary,
  withdrawalSummary,
} from '../lib/chartSummaries';
import {
  chartTickStyle,
  chartTooltipProps,
  moneyAxisProps,
} from '../lib/chartTheme';
import PensionIncomeBreakdownTable from './PensionIncomeBreakdownTable';
import SurvivorWhatIf from './SurvivorWhatIf';
import EstateNote from './EstateNote';
import { estateEstimate } from '../utils/inheritanceTax';
import SeverityNote, { type NoteLevel } from './SeverityNote';
import type { IsaSavings } from '../utils/isaSavings';
import { DEFAULT_DRAWDOWN, type Drawdown } from '../utils/drawdown';
import { savingsGrowthText } from '../utils/savingsGrowth';
import { TAX_RULES_TAX_YEAR } from '../utils/taxRules.generated';
import { drawdownRules } from '../utils/drawdownRules';
import {
  monthlyExpenses,
  mortgageLinesAfter,
  type Budget,
} from '../utils/expenses';

const PERSON_COLOURS = ['#2563eb', '#10b981'];
const CELL = 'whitespace-nowrap px-3 py-2 text-right';
const TABLE_ID = 'pension-cashflow-table';

type FormatMoney = (value: number) => string;

/**
 * The household's recorded mortgage balance by year, or none. A failed request
 * leaves the chart as it was: the line is an addition, never a requirement.
 */
function useMortgageProjection(owners: string[], throughYear: number) {
  const key = JSON.stringify(owners);
  const [loaded, setLoaded] = useState<{
    key: string;
    projection: MortgageProjection;
  } | null>(null);
  useEffect(() => {
    let current = true;
    getMortgageProjection(JSON.parse(key) as string[], throughYear).then(
      (projection) => {
        if (current) setLoaded({ key, projection });
      },
      () => {
        if (current) setLoaded(null);
      }
    );
    return () => {
      current = false;
    };
  }, [key, throughYear]);
  return loaded?.key === key && loaded.projection.series.length > 0
    ? loaded.projection
    : null;
}

type Props = {
  people: CashflowPerson[];
  targetAnnual: number;
  /** What the household spends now; a line item can end part-way through. */
  budget?: Budget;
  /** What the savings balance starts from. */
  isas: IsaSavings;
  /** How tax-free cash and savings are taken; the defaults when omitted. */
  drawdown?: Drawdown;
  /** Yearly growth of savings; omitted, they are held flat in today's money. */
  savingsGrowthPct?: number;
  /** For the projected figures. */
  formatMoney: FormatMoney;
  /** For today's balances and spending, when projections are rounded. */
  formatExact?: FormatMoney;
  /** Shown straight after the savings verdict. */
  besideVerdict?: ReactNode;
};

export default function CombinedPensionCashflow({
  people,
  targetAnnual,
  budget,
  isas,
  drawdown = DEFAULT_DRAWDOWN,
  savingsGrowthPct,
  formatMoney,
  formatExact = formatMoney,
  besideVerdict,
}: Props) {
  const { t } = useTranslation();
  const today = new Date();
  // The same rows the plan status reads its verdict from (#12071).
  const { rows, without } = planRows(
    { people, targetAnnual, budget, isas, drawdown, savingsGrowthPct },
    today
  );
  // Without a budget the working years have no spending to compare with, which
  // used to look like a complete plan with a flat savings balance (#11569).
  const missingBudget =
    budget !== undefined && monthlyExpenses(budget) === undefined;
  const mortgage = useMortgageProjection(
    people.map((person) => person.owner),
    rows.length > 0 ? rows[rows.length - 1].year : today.getFullYear()
  );
  return (
    <div className="space-y-4">
      <PeopleSummary people={people} rows={rows} formatMoney={formatMoney} />
      <SavingsVerdict
        rows={rows}
        people={people}
        without={without}
        savingsGrowthPct={savingsGrowthPct}
        formatMoney={formatMoney}
      />
      {besideVerdict}
      <details className="space-y-2">
        <summary className="cursor-pointer text-sm font-medium text-[var(--surface-card-color)]">
          {t('pensionForecast.combine.periodsSummary', {
            count: incomeMilestones(rows).length,
          })}
        </summary>
        <div className="mt-2 space-y-2">
          {incomeMilestones(rows).map((row) => (
            <Verdict
              key={row.year}
              row={row}
              people={people}
              formatMoney={formatMoney}
            />
          ))}
        </div>
      </details>
      {people.length > 1 && (
        <SurvivorWhatIf
          people={people}
          targetAnnual={targetAnnual}
          budget={budget}
          isas={isas}
          drawdown={drawdown}
          savingsGrowthPct={savingsGrowthPct}
          formatMoney={formatMoney}
        />
      )}
      {people.length > 1 &&
        people.map((person, index) => {
          const income = retirementYearIncome(rows, index);
          return income ? (
            <div key={person.owner} className="space-y-1">
              <PensionIncomeBreakdownTable
                heading={t('pensionForecast.combine.breakdownHeading', {
                  name: person.name,
                  year: income.year,
                  age: person.forecast.retirement_age,
                })}
                breakdown={income.breakdown}
                total={income.total}
                retirementAge={person.forecast.retirement_age}
                statePensionAge={person.forecast.state_pension_age ?? null}
                formatMoney={formatMoney}
              />
              <p className="text-xs text-[var(--surface-muted-color)]">
                {t('pensionForecast.combine.breakdownNote', {
                  year: income.year,
                  spending:
                    income.spending === null
                      ? '—'
                      : formatMoney(income.spending),
                  savings: formatMoney(income.savingsUsed),
                })}
              </p>
            </div>
          ) : null;
        })}
      <p className="text-sm text-[var(--surface-card-color)]">
        {t(
          drawdown.taxFreeCash === 'staged'
            ? 'pensionForecast.combine.basisStaged'
            : 'pensionForecast.combine.basis',
          { inflation: people[0].forecast.inflation_pct ?? 0 }
        )}
      </p>
      {missingBudget && (
        <SeverityNote level="check">
          {t('pensionForecast.combine.missingBudget')}
        </SeverityNote>
      )}
      <Warnings rows={rows} people={people} />
      {'total' in isas ? (
        <p className="text-sm text-[var(--surface-card-color)]">
          {t('pensionForecast.combine.isaStart', {
            amount: formatExact(isas.total),
          })}
        </p>
      ) : (
        <SeverityNote level="check">
          {t('pensionForecast.combine.isaFailed', { error: isas.error })}
        </SeverityNote>
      )}
      <CashflowChart
        rows={rows}
        people={people}
        drawdown={drawdown}
        formatMoney={formatMoney}
      />
      <WithdrawalChart rows={rows} formatMoney={formatMoney} />
      <WealthChart
        rows={rows}
        people={people}
        formatMoney={formatMoney}
        mortgage={mortgage}
        budget={budget}
        inflationPct={people[0].forecast.inflation_pct ?? 0}
      />
      <CashflowTable rows={rows} people={people} formatMoney={formatMoney} />
      <EstateNote rows={rows} people={people} formatMoney={formatMoney} />
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.combine.assumptions', {
          // Budget lines start and end, so no single figure is where
          // retirement spending starts (#11955).
          spendingNote: t(
            budget?.expense_items?.length
              ? 'pensionForecast.combine.spendingByLines'
              : 'pensionForecast.combine.spendingByTarget',
            { target: formatExact(notesAnnual(budget, targetAnnual)) }
          ),
          inflation: people[0].forecast.inflation_pct ?? 0,
          taxYear: TAX_RULES_TAX_YEAR,
          ...drawdownRules(t, drawdown, formatExact),
          savingsRule: t(
            savingsGrowthPct === undefined
              ? 'pensionForecast.savingsGrowth.ruleFlat'
              : 'pensionForecast.savingsGrowth.ruleRate',
            { rate: savingsGrowthPct }
          ),
        })}
      </p>
    </div>
  );
}

/**
 * The yearly spending the notes quote: budget lines to the penny, as the
 * runway shows them (#12013), otherwise the retirement target.
 */
function notesAnnual(budget: Budget | undefined, targetAnnual: number) {
  const monthly = budget?.expense_items?.length
    ? monthlyExpenses(budget)
    : undefined;
  return monthly === undefined ? targetAnnual : monthly * 12;
}

function PeopleSummary({
  people,
  rows,
  formatMoney,
}: {
  people: CashflowPerson[];
  rows: CashflowRow[];
  formatMoney: FormatMoney;
}) {
  const { t, i18n } = useTranslation();
  const pot = people.reduce(
    (sum, person) => sum + person.forecast.projected_pot_gbp,
    0
  );
  return (
    <ul className="space-y-1 text-sm text-[var(--surface-card-color)]">
      {people.map(({ owner, name, forecast, dbPensions, annuity }) => (
        <li key={owner}>
          {t('pensionForecast.combine.personSummary', {
            name,
            age: forecast.retirement_age,
            date: retirementDate(
              forecast.dob,
              forecast.retirement_age
            ).toLocaleDateString(i18n.language, {
              month: 'long',
              year: 'numeric',
            }),
            pot: formatMoney(forecast.projected_pot_gbp),
          })}
          {owner === people[0].owner && <GlossaryTerm id="todays-money" />}
          {forecast.state_pension_annual != null &&
            forecast.state_pension_age != null && (
              <span className="block text-xs text-[var(--surface-muted-color)]">
                {t('pensionForecast.combine.statePensionSummary', {
                  amount: formatMoney(forecast.state_pension_annual),
                  age: forecast.state_pension_age,
                })}
              </span>
            )}
          {dbPensions?.map((scheme, index) => (
            <span
              key={`${scheme.name}-${index}`}
              className="block text-xs text-[var(--surface-muted-color)]"
            >
              {t(
                scheme.survivor_pct
                  ? 'pensionForecast.combine.dbPensionSurvivor'
                  : 'pensionForecast.combine.dbPension',
                {
                  scheme: scheme.name,
                  amount: formatMoney(scheme.annual_income_gbp),
                  age: scheme.normal_retirement_age,
                  pct: scheme.survivor_pct,
                }
              )}
            </span>
          ))}
          {annuity && (
            <AnnuitySummary
              owner={owner}
              annuity={annuity}
              dob={forecast.dob}
              rows={rows}
              formatMoney={formatMoney}
            />
          )}
        </li>
      ))}
      {people.length > 1 && (
        <li className="font-semibold">
          {t('pensionForecast.combine.combinedPot', { pot: formatMoney(pot) })}
        </li>
      )}
    </ul>
  );
}

/**
 * One plain statement of whether the savings last, with the same statement
 * leaving out the expected lump sums. Information only (#11869).
 */
function SavingsVerdict({
  rows,
  people,
  without,
  savingsGrowthPct,
  formatMoney,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
  without: CashflowRow[] | null;
  savingsGrowthPct?: number;
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const main = savingsVerdictText(t, rows, people, formatMoney);
  if (!main) return null;
  const alone = without
    ? savingsVerdictText(t, without, people, formatMoney)
    : null;
  const reliance = without ? lumpSumDependency(people, rows, without) : null;
  return (
    <div
      id="savings-verdict"
      data-testid="savings-verdict"
      className="scroll-mt-4 space-y-1 rounded-2xl border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900"
    >
      <p role="status" className="font-medium">
        {main}
      </p>
      <p data-testid="verdict-retirement-ages">
        {people.length === 1
          ? t('pensionForecast.combine.verdictRetirementAge', {
              age: people[0].forecast.retirement_age,
            })
          : t('pensionForecast.combine.verdictRetirementAges', {
              ages: people
                .map((p) => `${p.name} ${p.forecast.retirement_age}`)
                .join(', '),
            })}
      </p>
      <p>{t('pensionForecast.combine.wholeRetiredYear')}</p>
      <p data-testid="verdict-savings-growth">
        {savingsGrowthText(t, savingsGrowthPct)}
      </p>
      {reliance && (
        <p data-testid="lump-sum-reliance">
          {t(
            reliance.without === 'runOut'
              ? 'pensionForecast.combine.lumpSumRelianceRunOut'
              : 'pensionForecast.combine.lumpSumRelianceThin',
            { count: reliance.count, year: reliance.runOutYear }
          )}{' '}
          <a href="#lump-sum-without" className="underline">
            {t('pensionForecast.combine.lumpSumRelianceSee')}
          </a>
        </p>
      )}
      {alone && (
        <p id="lump-sum-without">
          {t('pensionForecast.combine.withoutLumpSums')} {alone}
        </p>
      )}
    </div>
  );
}

/** Which wording fits a year, and the people it names. */
function verdictFor(row: CashflowRow, people: CashflowPerson[]) {
  const names = (status: CashflowStatus) =>
    people
      .filter((_, i) => row.people[i].status === status)
      .map((person) => person.name)
      .join(', ');
  const who = { working: names('working'), ended: names('ended') };
  if (row.gap === null) return { key: 'unknownGap', who };
  const sign = row.gap >= 0 ? 'surplus' : 'shortfall';
  const kind = row.survivor
    ? 'Survivor'
    : who.working
      ? 'Working'
      : people.length === 1
        ? 'Solo'
        : '';
  return { key: `${sign}${kind}`, who };
}

function verdictColours(gap: number | null) {
  if (gap === null) return 'border-blue-300 bg-blue-50 text-blue-900';
  return gap >= 0
    ? 'border-green-300 bg-green-50 text-green-900'
    : 'border-yellow-300 bg-yellow-50 text-yellow-900';
}

function Verdict({
  row,
  people,
  formatMoney,
}: {
  row: CashflowRow;
  people: CashflowPerson[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const { key, who } = verdictFor(row, people);
  // Income alone decides the verdict, so savings that pay the shortfall are
  // named here rather than making a shortfall year read as a surplus (#11597).
  const covered = savingsCovered(row);
  return (
    <p
      role="status"
      className={`rounded-2xl border px-4 py-3 text-sm ${verdictColours(row.gap)}`}
    >
      {t(`pensionForecast.combine.${key}`, {
        ...who,
        year: row.year,
        total: formatMoney(row.total),
        gap: formatMoney(Math.abs(row.gap ?? 0)),
        spending: formatMoney(row.spending ?? 0),
      })}
      {covered > 0 && (
        <>
          {' '}
          {t('pensionForecast.combine.savingsCover', {
            amount: formatMoney(covered),
          })}
        </>
      )}
    </p>
  );
}

/**
 * Pots drawn to nothing, and years where spending is not covered or cannot be
 * worked out. Only uncovered spending is a problem (#12126): while the plan
 * lasts, an emptied pot is the withdrawals doing what they were set to do.
 */
function Warnings({
  rows,
  people,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
}) {
  const { t } = useTranslation();
  const nameOf = (owner: string) =>
    people.find((person) => person.owner === owner)?.name ?? owner;
  const negative = rows.find((row) => isShortfall(row.balance));
  const unknown = rows.find((row) => row.balance === null);
  // An unknown balance cannot show that the plan lasts.
  const lasts = !negative && !unknown;
  const note = (level: NoteLevel, text: string) => ({ level, text });
  const warnings = [
    // Contributions from earnings refill a pot that can empty again the next
    // year, so a run of such years is warned about once, at its start.
    ...rows.flatMap((row, i) =>
      row.emptied
        .filter((owner) => !rows[i - 1]?.emptied.includes(owner))
        .map((owner) =>
          note(
            lasts ? 'info' : 'check',
            t(`pensionForecast.combine.${lasts ? 'potDrawn' : 'potEmpty'}`, {
              name: nameOf(owner),
              year: row.year,
            })
          )
        )
    ),
    negative &&
      note(
        'problem',
        t('pensionForecast.combine.balanceNegative', { year: negative.year })
      ),
    unknown &&
      note(
        'check',
        t('pensionForecast.combine.balanceUnknown', { year: unknown.year })
      ),
  ].filter((warning) => !!warning);
  return warnings.map(({ level, text }) => (
    <SeverityNote key={text} level={level}>
      {text}
    </SeverityNote>
  ));
}

type AxisTickProps = {
  x?: number;
  y?: number;
  payload?: { value?: number };
};

/** The year, with everyone's age that year underneath it. */
export function YearAgeTick({
  x = 0,
  y = 0,
  payload,
  agesByYear,
}: AxisTickProps & { agesByYear: Map<number, string> }) {
  const year = payload?.value;
  const ages = year === undefined ? '' : (agesByYear.get(year) ?? '');
  return (
    <g transform={`translate(${x},${y})`}>
      <text
        x={0}
        y={0}
        dy={10}
        textAnchor="middle"
        fill="var(--surface-muted-color)"
        fontSize={11}
      >
        {year}
      </text>
      {ages && (
        <text
          x={0}
          y={0}
          dy={23}
          textAnchor="middle"
          fill="var(--surface-muted-color)"
          fontSize={10}
        >
          {ages}
        </text>
      )}
    </g>
  );
}

export function CashflowTooltip({
  active,
  label,
  points,
  formatMoney,
}: {
  active?: boolean;
  label?: string | number;
  points: ChartPoint[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const point = points.find((candidate) => candidate.year === Number(label));
  if (!active || !point) return null;
  const money = 'font-medium text-[var(--surface-card-color)]';
  const what = 'text-[var(--surface-muted-color)]';
  const line = (key: string, name: string, value: number) => (
    <li key={key} className="flex justify-between gap-4">
      <span className={what}>{name}</span>
      <span className={money}>{formatMoney(value)}</span>
    </li>
  );
  return (
    <div className="rounded-xl border border-[var(--surface-border-color)] bg-[var(--surface-card-bg)] px-3 py-2 text-xs shadow-lg">
      <p className="mb-1 font-semibold text-[var(--surface-card-color)]">
        {point.year}
      </p>
      <ul className="space-y-1">
        {point.people.map((person) =>
          line(
            `person-${person.owner}`,
            t('pensionForecast.cash.personAtAge', {
              name: person.name,
              age: person.age,
            }),
            person.income
          )
        )}
        {point.lumpSum > 0 &&
          line('lumpSum', t('pensionForecast.cash.lumpColumn'), point.lumpSum)}
        {point.taxFreeDrawn > 0 &&
          line(
            'taxFreeDrawn',
            t('pensionForecast.cash.pensionTaxFree'),
            point.taxFreeDrawn
          )}
        {point.taxableDrawn > 0 &&
          line(
            'taxableDrawn',
            t('pensionForecast.cash.pensionTaxable'),
            point.taxableDrawn
          )}
        {point.otherIncome !== undefined &&
          line(
            'otherIncome',
            t('pensionForecast.otherIncome.column'),
            point.otherIncome
          )}
        {point.annuityIncome !== undefined &&
          line(
            'annuity',
            t('pensionForecast.annuity.income'),
            point.annuityIncome
          )}
        {point.savingsUsed > 0 &&
          line(
            'savingsUsed',
            t('pensionForecast.cash.savingsUsed'),
            point.savingsUsed
          )}
        {point.spending !== null &&
          line('spending', t('pensionForecast.cash.spending'), point.spending)}
        {point.net !== null &&
          line('net', t('pensionForecast.cash.net'), point.net)}
        {point.balance !== null &&
          line('balance', t('pensionForecast.cash.balance'), point.balance)}
      </ul>
    </div>
  );
}

/** People first, in the order their ages are listed, then the other series. */
function legendRank(dataKey: unknown, people: CashflowPerson[]) {
  const keys = [
    ...people.map((_, i) => `person${i}`),
    'lumpSum',
    'savingsUsed',
    'spending',
  ];
  const rank = keys.indexOf(String(dataKey));
  // A series added later goes after these rather than before the people.
  return rank < 0 ? keys.length : rank;
}

function CashflowChart({
  rows,
  people,
  drawdown,
  formatMoney,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
  drawdown: Drawdown;
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const points = chartPoints(rows, people);
  const agesByYear = new Map(
    points.map((point) => [
      point.year,
      point.people.map((person) => person.age).join(' · '),
    ])
  );
  return (
    <div className="space-y-2">
      <div className="flex justify-end">
        <button
          type="button"
          className="rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)]"
          onClick={() => downloadCashflowCsv(rows, people)}
        >
          {t('pensionForecast.cash.downloadCsv')}
        </button>
      </div>
      <div className="h-72 rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
        <ResponsiveContainer
          width="100%"
          height="100%"
          minWidth={1}
          minHeight={1}
        >
          <ComposedChart
            data={points}
            aria-label={t('charts.cashflowLabel')}
            aria-describedby="pension-cashflow-summary"
          >
            <XAxis
              dataKey="year"
              height={44}
              tick={<YearAgeTick agesByYear={agesByYear} />}
            />
            <YAxis {...moneyAxisProps} />
            <Tooltip
              cursor={chartTooltipProps.cursor}
              content={
                <CashflowTooltip points={points} formatMoney={formatMoney} />
              }
            />
            {/* Recharts sorts the legend by name unless told otherwise, and the
                ages under each year are matched to it (#12014). */}
            <Legend itemSorter={(item) => legendRank(item.dataKey, people)} />
            {people.map((person, i) => (
              <Bar
                key={person.owner}
                dataKey={`person${i}`}
                name={person.name}
                stackId="income"
                fill={PERSON_COLOURS[i % PERSON_COLOURS.length]}
              />
            ))}
            <Bar
              dataKey="lumpSum"
              name={t('pensionForecast.cash.lumpColumn')}
              stackId="income"
              fill="#8b5cf6"
            />
            <Bar
              dataKey="savingsUsed"
              name={t('pensionForecast.cash.savingsUsed')}
              stackId="income"
              fill="#0ea5e9"
            />
            <Line
              dataKey="spending"
              name={t('pensionForecast.cash.spending')}
              stroke="#f59e0b"
              dot={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <ChartText
        id="pension-cashflow-summary"
        summary={cashflowSummary(t, rows, formatMoney)}
        tableHref={`#${TABLE_ID}`}
      />
      {drawdown.order === 'savings_first' && (
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.cash.savingsFirst')}
        </p>
      )}
      {people.length > 1 && (
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.cash.agesUnderYears')}
        </p>
      )}
    </div>
  );
}

/**
 * Where each year's money from pots and savings comes from. It is a chart of
 * its own because the income bars above already include the pension draws.
 */
function WithdrawalChart({
  rows,
  formatMoney,
}: {
  rows: CashflowRow[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  if (!rows.some((row) => row.taxFreeDrawn + row.taxableDrawn > 0)) return null;
  const data = rows.map((row) => ({
    year: row.year,
    taxFree: Math.round(row.taxFreeDrawn),
    taxable: Math.round(row.taxableDrawn),
    savings: Math.round(row.savingsUsed),
  }));
  const series = [
    ['taxFree', t('pensionForecast.cash.pensionTaxFree'), '#10b981'],
    ['taxable', t('pensionForecast.cash.pensionTaxable'), '#f59e0b'],
    ['savings', t('pensionForecast.cash.savingsUsed'), '#0ea5e9'],
  ];
  return (
    <section className="space-y-2" aria-labelledby="pension-withdrawal-heading">
      <h3
        id="pension-withdrawal-heading"
        className="text-lg font-semibold text-[var(--surface-card-color)]"
      >
        {t('pensionForecast.drawdown.chartHeading')}
      </h3>
      <div className="h-72 rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
        <ResponsiveContainer
          width="100%"
          height="100%"
          minWidth={1}
          minHeight={1}
        >
          <ComposedChart
            data={data}
            aria-label={t('pensionForecast.drawdown.chartHeading')}
            aria-describedby="pension-withdrawal-summary"
          >
            <XAxis dataKey="year" tick={chartTickStyle} />
            <YAxis {...moneyAxisProps} />
            <Tooltip
              {...chartTooltipProps}
              formatter={(value) => formatMoney(Number(value))}
            />
            <Legend />
            {series.map(([key, name, fill]) => (
              <Bar
                key={key}
                dataKey={key}
                name={name}
                stackId="drawn"
                fill={fill}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <ChartText
        id="pension-withdrawal-summary"
        summary={withdrawalSummary(t, rows, formatMoney)}
        tableHref={`#${TABLE_ID}`}
      />
    </section>
  );
}

function WealthChart({
  rows,
  people,
  formatMoney,
  mortgage,
  budget,
  inflationPct,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
  formatMoney: FormatMoney;
  mortgage: MortgageProjection | null;
  budget?: Budget;
  inflationPct: number;
}) {
  const { t } = useTranslation();
  // A mortgage is owed in pounds of the day, so like the pots it is brought
  // back to today's money. It is a line of its own, never taken off the bars.
  const owed = new Map(mortgage?.series.map((p) => [p.year, p.balance_gbp]));
  const baseYear = new Date().getFullYear();
  const mortgageFor = (year: number) => {
    const nominal = owed.get(year);
    return nominal === undefined
      ? null
      : Math.round(
          nominal / (1 + inflationPct / 100) ** Math.max(year - baseYear, 0)
        );
  };
  const data = rows.map((row) => ({
    year: row.year,
    ...Object.fromEntries(
      people.map((person) => [
        `pot_${person.owner}`,
        Math.round(
          Math.max(
            row.pensionPots.find((pot) => pot.owner === person.owner)
              ?.balance ?? 0,
            0
          )
        ),
      ])
    ),
    savings:
      row.balance === null ? null : Math.round(settledAmount(row.balance)!),
    ...(mortgage ? { mortgage: mortgageFor(row.year) } : {}),
  }));
  const mortgageStart = mortgage ? data.find((d) => d.mortgage != null) : null;
  // Cleared means the recorded balance is nil, not that deflating a few pence
  // rounded to nothing.
  const mortgageClear = mortgage
    ? data.find((d) => owed.get(d.year) === 0)
    : null;
  const unknownSavings = rows.find((row) => row.balance === null);
  const negativeSavings = rows.find((row) => isShortfall(row.balance));
  return (
    <section className="space-y-2" aria-labelledby="pension-wealth-heading">
      <div>
        <h3
          id="pension-wealth-heading"
          className="text-lg font-semibold text-[var(--surface-card-color)]"
        >
          {t('pensionForecast.wealth.heading')}
        </h3>
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.wealth.helper')}
        </p>
      </div>
      <div className="h-72 rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
        <ResponsiveContainer
          width="100%"
          height="100%"
          minWidth={1}
          minHeight={1}
        >
          <ComposedChart
            data={data}
            stackOffset="sign"
            aria-label={t('pensionForecast.wealth.heading')}
            aria-describedby="pension-wealth-summary"
          >
            <XAxis dataKey="year" tick={chartTickStyle} />
            <YAxis {...moneyAxisProps} />
            <Tooltip
              {...chartTooltipProps}
              formatter={(value) => formatMoney(Number(value))}
            />
            <Legend />
            {people.map((person, i) => (
              <Bar
                key={person.owner}
                dataKey={`pot_${person.owner}`}
                name={t('pensionForecast.wealth.pensionFor', {
                  name: person.name,
                })}
                stackId="wealth"
                fill={PERSON_COLOURS[i % PERSON_COLOURS.length]}
              />
            ))}
            <Bar
              dataKey="savings"
              name={t('pensionForecast.wealth.savings')}
              stackId="wealth"
              fill="#8b5cf6"
            />
            {mortgage && (
              <Line
                type="monotone"
                dataKey="mortgage"
                name={t('pensionForecast.wealth.mortgage')}
                stroke="#dc2626"
                strokeWidth={2}
                strokeDasharray="6 3"
                dot={false}
                connectNulls
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <ChartText
        id="pension-wealth-summary"
        summary={wealthSummary(t, rows, people, formatMoney)}
        tableHref={`#${TABLE_ID}`}
      />
      {mortgage && mortgageStart && (
        <p className="text-xs text-[var(--surface-muted-color)]">
          {mortgageClear
            ? t('pensionForecast.wealth.mortgageAltClears', {
                year: mortgageStart.year,
                amount: formatMoney(mortgageStart.mortgage ?? 0),
                clearYear: mortgageClear.year,
              })
            : t('pensionForecast.wealth.mortgageAltRemains', {
                year: mortgageStart.year,
                amount: formatMoney(mortgageStart.mortgage ?? 0),
                lastYear: data[data.length - 1].year,
                lastAmount: formatMoney(data[data.length - 1].mortgage ?? 0),
              })}{' '}
          {t('pensionForecast.wealth.mortgageNote', {
            asOf: mortgage.oldest_balance_date,
          })}
        </p>
      )}
      {mortgageClear && (
        <MortgageLineWarnings budget={budget} clearYear={mortgageClear.year} />
      )}
      {unknownSavings && (
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.wealth.savingsUnknown', {
            year: unknownSavings.year,
          })}
        </p>
      )}
      {negativeSavings && (
        <p className="text-xs text-red-600">
          {t('pensionForecast.wealth.savingsNegative', {
            year: negativeSavings.year,
          })}
        </p>
      )}
    </section>
  );
}

/** Budget lines still being paid after the recorded mortgage is repaid. */
function MortgageLineWarnings({
  budget,
  clearYear,
}: {
  budget?: Budget;
  clearYear: number;
}) {
  const { t } = useTranslation();
  return mortgageLinesAfter(budget?.expense_items, clearYear).map((item, i) => (
    <SeverityNote key={`${item.label}-${i}`} level="check">
      {t(
        item.end_year == null
          ? 'pensionForecast.wealth.mortgageLineNoEnd'
          : 'pensionForecast.wealth.mortgageLineEndsLate',
        { item: item.label, endYear: item.end_year, clearYear }
      )}
    </SeverityNote>
  ));
}

function CashflowTable({
  rows,
  people,
  formatMoney,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  // Hidden until a pot is drawn, so a plan with no pension shows no empty columns.
  const showWithdrawals = rows.some(
    (row) => row.taxFreeDrawn + row.taxableDrawn > 0
  );
  const showAnnuity = rows.some((row) => row.annuityIncome);
  const showOther = rows.some((row) => row.otherIncome);
  // Whose pots the pots chart stacks, so the table holds its figures too.
  const potOwners = people.filter((person) =>
    rows.some((row) => potLeft(row, person.owner) >= 0.5)
  );
  // One person's pot column is already the total; two or more need it adding.
  const showPot = potOwners.length > 1;
  const columns = [
    ...people.map((person) => ({ key: person.owner, label: person.name })),
    { key: 'lumpSum', label: t('pensionForecast.cash.lumpColumn') },
    ...(showWithdrawals
      ? [
          { key: 'taxFree', label: t('pensionForecast.cash.pensionTaxFree') },
          { key: 'taxable', label: t('pensionForecast.cash.pensionTaxable') },
        ]
      : []),
    ...(showOther
      ? [{ key: 'other', label: t('pensionForecast.otherIncome.column') }]
      : []),
    ...(showAnnuity
      ? [{ key: 'annuity', label: t('pensionForecast.annuity.income') }]
      : []),
    { key: 'savingsUsed', label: t('pensionForecast.cash.savingsUsed') },
    { key: 'spending', label: t('pensionForecast.cash.spending') },
    { key: 'net', label: t('pensionForecast.cash.net') },
    { key: 'balance', label: t('pensionForecast.cash.balance') },
    ...potOwners.map((person) => ({
      key: `pot_${person.owner}`,
      label: t('pensionForecast.wealth.pensionFor', { name: person.name }),
    })),
    ...(showPot
      ? [{ key: 'pensionPot', label: t('pensionForecast.cash.pensionPotLeft') }]
      : []),
    { key: 'estate', label: t('pensionForecast.estate.column') },
    { key: 'inheritanceTax', label: t('pensionForecast.estate.taxColumn') },
  ];
  // Estimates only, from published allowances (#12097).
  const estates = rows.map((row) => estateEstimate(row, people.length));
  const optional = (value: number | null) =>
    value === null ? '—' : formatMoney(value);
  const amount = (value: number) => (value >= 0.5 ? formatMoney(value) : '—');
  return (
    <div
      id={TABLE_ID}
      tabIndex={-1}
      className="max-h-96 scroll-mt-4 overflow-auto rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm"
    >
      <table className="min-w-full text-sm text-[var(--surface-card-color)]">
        <caption className="mb-2 text-left text-lg font-semibold">
          {t(
            `pensionForecast.combine.cashflowHeading${people.length === 1 ? 'Solo' : ''}`
          )}
        </caption>
        <thead>
          <tr>
            <th className="px-3 py-2 text-left">
              {t('pensionForecast.combine.year')}
            </th>
            {columns.map((column) => (
              <th key={column.key} className={CELL}>
                {column.label}
              </th>
            ))}
            <th className={CELL}>
              {t('pensionForecast.cash.downloadYearCsv')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.year} className="even:bg-[var(--surface-muted-bg)]">
              <th scope="row" className="px-3 py-2 text-left font-normal">
                {row.year}
              </th>
              {row.people.map((entry, i) => (
                <PersonCell
                  key={people[i].owner}
                  entry={entry}
                  formatMoney={formatMoney}
                />
              ))}
              <td className={CELL}>
                {row.lumpSum ? formatMoney(row.lumpSum) : '—'}
              </td>
              {showWithdrawals && (
                <>
                  <td className={CELL}>{amount(row.taxFreeDrawn)}</td>
                  <td className={CELL}>{amount(row.taxableDrawn)}</td>
                </>
              )}
              {showOther && (
                <td className={CELL}>{amount(row.otherIncome ?? 0)}</td>
              )}
              {showAnnuity && (
                <td className={CELL}>{amount(row.annuityIncome ?? 0)}</td>
              )}
              <td className={CELL}>{amount(row.savingsUsed)}</td>
              <td className={CELL}>{optional(row.spending)}</td>
              <td className={CELL}>{optional(settledAmount(row.net))}</td>
              <td
                className={`${CELL} font-semibold ${isShortfall(row.balance) ? 'text-red-600' : ''}`}
              >
                {optional(settledAmount(row.balance))}
              </td>
              {potOwners.map((person) => (
                <td key={person.owner} className={CELL}>
                  {amount(potLeft(row, person.owner))}
                </td>
              ))}
              {showPot && (
                <td className={CELL}>{formatMoney(row.pensionPot)}</td>
              )}
              <td className={CELL}>{optional(estates[i]?.estate ?? null)}</td>
              <td className={CELL}>{optional(estates[i]?.tax ?? null)}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right">
                <button
                  type="button"
                  onClick={() => downloadYearCsv(row, priceBasisLabel(people))}
                  aria-label={t('pensionForecast.cash.downloadYearCsvLabel', {
                    year: row.year,
                  })}
                  className="rounded-full border border-[var(--surface-card-border)] px-2 py-1 text-xs font-medium text-[var(--surface-card-color)]"
                >
                  {t('pensionForecast.cash.downloadYearCsv')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function potLeft(row: CashflowRow, owner: string) {
  return row.pensionPots.find((pot) => pot.owner === owner)?.balance ?? 0;
}

function PersonCell({
  entry,
  formatMoney,
}: {
  entry: CashflowEntry;
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const note = 'block text-xs text-[var(--surface-muted-color)]';
  const survivor = (entry.survivorDb ?? 0) + (entry.survivorAnnuity ?? 0);
  return (
    <td className={CELL}>
      {entry.status === 'ended' ? '—' : formatMoney(entry.income)}
      <span className={note}>
        {t(`pensionForecast.combine.status.${entry.status}`, {
          age: entry.age,
        })}
      </span>
      {entry.tax >= 0.5 && (
        <span className={note}>
          {t('pensionForecast.combine.afterTax', {
            tax: formatMoney(entry.tax),
          })}
        </span>
      )}
      {survivor >= 0.5 && (
        <span className={note}>
          {t('pensionForecast.combine.survivorPensionCell', {
            amount: formatMoney(survivor),
          })}
        </span>
      )}
      {entry.potEmpty && (
        <span className={note}>
          {t('pensionForecast.combine.potEmptyCell')}
        </span>
      )}
    </td>
  );
}
