import { useTranslation } from 'react-i18next';
import {
  Bar,
  BarChart,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildCashflow,
  incomeMilestones,
  retirementDate,
  type CashflowEntry,
  type CashflowPerson,
  type CashflowRow,
  type CashflowStatus,
} from '../utils/pensionCashflow';
import type { IsaSavings } from '../utils/isaSavings';
import { monthlyExpenses, type Budget } from '../utils/expenses';

const PERSON_COLOURS = ['#2563eb', '#10b981'];
const CELL = 'whitespace-nowrap px-3 py-2 text-right';

type FormatMoney = (value: number) => string;

type Props = {
  people: CashflowPerson[];
  targetAnnual: number;
  /** What the household spends now; a line item can end part-way through. */
  budget?: Budget;
  /** What the savings balance starts from. */
  isas: IsaSavings;
  formatMoney: FormatMoney;
};

export default function CombinedPensionCashflow({
  people,
  targetAnnual,
  budget,
  isas,
  formatMoney,
}: Props) {
  const { t } = useTranslation();
  const today = new Date();
  const rows = buildCashflow(
    people,
    targetAnnual,
    today.getFullYear(),
    budget,
    'total' in isas ? isas.total : 0,
    { today }
  );
  // Without a budget the working years have no spending to compare with, which
  // used to look like a complete plan with a flat savings balance (#11569).
  const missingBudget =
    budget !== undefined && monthlyExpenses(budget) === undefined;
  return (
    <div className="space-y-4">
      <PeopleSummary people={people} formatMoney={formatMoney} />
      {incomeMilestones(rows).map((row) => (
        <Verdict
          key={row.year}
          row={row}
          people={people}
          formatMoney={formatMoney}
        />
      ))}
      <p className="text-sm text-[var(--surface-card-color)]">
        {t('pensionForecast.combine.basis', {
          inflation: people[0].forecast.inflation_pct ?? 0,
        })}
      </p>
      {missingBudget && (
        <p
          role="alert"
          className="rounded-2xl border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm text-yellow-900"
        >
          {t('pensionForecast.combine.missingBudget')}
        </p>
      )}
      <Warnings rows={rows} people={people} />
      {'total' in isas ? (
        <p className="text-sm text-[var(--surface-card-color)]">
          {t('pensionForecast.combine.isaStart', {
            amount: formatMoney(isas.total),
          })}
        </p>
      ) : (
        <p role="alert" className="text-sm text-red-600">
          {t('pensionForecast.combine.isaFailed', { error: isas.error })}
        </p>
      )}
      <CashflowChart rows={rows} people={people} formatMoney={formatMoney} />
      <WealthChart rows={rows} people={people} formatMoney={formatMoney} />
      <CashflowTable rows={rows} people={people} formatMoney={formatMoney} />
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.combine.assumptions', {
          target: formatMoney(targetAnnual),
          inflation: people[0].forecast.inflation_pct ?? 0,
        })}
      </p>
    </div>
  );
}

function PeopleSummary({
  people,
  formatMoney,
}: {
  people: CashflowPerson[];
  formatMoney: FormatMoney;
}) {
  const { t, i18n } = useTranslation();
  const pot = people.reduce(
    (sum, person) => sum + person.forecast.projected_pot_gbp,
    0
  );
  return (
    <ul className="space-y-1 text-sm text-[var(--surface-card-color)]">
      {people.map(({ owner, name, forecast }) => (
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
          {forecast.state_pension_annual != null &&
            forecast.state_pension_age != null && (
              <span className="block text-xs text-[var(--surface-muted-color)]">
                {t('pensionForecast.combine.statePension', {
                  amount: formatMoney(forecast.state_pension_annual),
                  age: forecast.state_pension_age,
                })}
              </span>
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
    </p>
  );
}

/** Years in which a pot or the savings can no longer be relied on. */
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
  const negative = rows.find((row) => (row.balance ?? 0) < 0);
  const unknown = rows.find((row) => row.balance === null);
  const warnings = [
    ...rows.flatMap((row) =>
      row.emptied.map((owner) =>
        t('pensionForecast.combine.potEmpty', {
          name: nameOf(owner),
          year: row.year,
        })
      )
    ),
    negative &&
      t('pensionForecast.combine.balanceNegative', { year: negative.year }),
    unknown &&
      t('pensionForecast.combine.balanceUnknown', { year: unknown.year }),
  ].filter((warning): warning is string => !!warning);
  return warnings.map((warning) => (
    <p
      key={warning}
      role="alert"
      className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
    >
      {warning}
    </p>
  ));
}

function CashflowChart({
  rows,
  people,
  formatMoney,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const data = rows.map((row) => ({
    year: row.year,
    spending: row.spending,
    lumpSum: row.lumpSum,
    ...Object.fromEntries(
      row.people.map((entry, i) => [`person${i}`, Math.round(entry.income)])
    ),
  }));
  return (
    <div className="h-72 rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
      <ResponsiveContainer
        width="100%"
        height="100%"
        minWidth={1}
        minHeight={1}
      >
        <ComposedChart data={data}>
          <XAxis dataKey="year" />
          <YAxis />
          <Tooltip formatter={(value) => formatMoney(Number(value))} />
          <Legend />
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
          <Line
            dataKey="spending"
            name={t('pensionForecast.cash.spending')}
            stroke="#f59e0b"
            dot={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function WealthChart({
  rows,
  people,
  formatMoney,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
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
    savings: row.balance === null ? null : Math.round(row.balance),
  }));
  const unknownSavings = rows.find((row) => row.balance === null);
  const negativeSavings = rows.find((row) => (row.balance ?? 0) < 0);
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
          <BarChart data={data} stackOffset="sign">
            <XAxis dataKey="year" />
            <YAxis />
            <Tooltip formatter={(value) => formatMoney(Number(value))} />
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
          </BarChart>
        </ResponsiveContainer>
      </div>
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
  const columns = [
    ...people.map((person) => ({ key: person.owner, label: person.name })),
    { key: 'lumpSum', label: t('pensionForecast.cash.lumpColumn') },
    { key: 'spending', label: t('pensionForecast.cash.spending') },
    { key: 'net', label: t('pensionForecast.cash.net') },
    { key: 'balance', label: t('pensionForecast.cash.balance') },
  ];
  const optional = (value: number | null) =>
    value === null ? '—' : formatMoney(value);
  return (
    <div className="max-h-96 overflow-auto rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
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
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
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
              <td className={CELL}>{optional(row.spending)}</td>
              <td className={CELL}>{optional(row.net)}</td>
              <td
                className={`${CELL} font-semibold ${(row.balance ?? 0) < 0 ? 'text-red-600' : ''}`}
              >
                {optional(row.balance)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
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
      {entry.potEmpty && (
        <span className="block text-xs text-red-600">
          {t('pensionForecast.combine.potEmptyCell')}
        </span>
      )}
    </td>
  );
}
