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
import {
  buildCashflow,
  incomeMilestones,
  retirementDate,
  type CashflowPerson,
  type CashflowRow,
} from '../utils/pensionCashflow';

const PERSON_COLOURS = ['#2563eb', '#10b981'];
const CELL = 'whitespace-nowrap px-3 py-2 text-right';

type FormatMoney = (value: number) => string;

type Props = {
  people: CashflowPerson[];
  targetAnnual: number;
  formatMoney: FormatMoney;
};

export default function CombinedPensionCashflow({
  people,
  targetAnnual,
  formatMoney,
}: Props) {
  const { t } = useTranslation();
  const rows = buildCashflow(people, targetAnnual, new Date().getFullYear());
  return (
    <div className="space-y-4">
      <PeopleSummary people={people} formatMoney={formatMoney} />
      {incomeMilestones(rows).map((row) => (
        <Verdict key={row.year} row={row} formatMoney={formatMoney} />
      ))}
      <CashflowChart
        rows={rows}
        people={people}
        targetAnnual={targetAnnual}
        formatMoney={formatMoney}
      />
      <CashflowTable rows={rows} people={people} formatMoney={formatMoney} />
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.combine.assumptions', {
          target: formatMoney(targetAnnual),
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
        </li>
      ))}
      <li className="font-semibold">
        {t('pensionForecast.combine.combinedPot', { pot: formatMoney(pot) })}
      </li>
    </ul>
  );
}

function Verdict({
  row,
  formatMoney,
}: {
  row: CashflowRow;
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const gap = row.gap ?? 0;
  return (
    <p
      role="status"
      className={`rounded-2xl border px-4 py-3 text-sm ${
        gap >= 0
          ? 'border-green-300 bg-green-50 text-green-900'
          : 'border-yellow-300 bg-yellow-50 text-yellow-900'
      }`}
    >
      {t(`pensionForecast.combine.${gap >= 0 ? 'surplus' : 'shortfall'}`, {
        year: row.year,
        total: formatMoney(row.total),
        gap: formatMoney(Math.abs(gap)),
      })}
    </p>
  );
}

function CashflowChart({
  rows,
  people,
  targetAnnual,
  formatMoney,
}: Props & { rows: CashflowRow[] }) {
  const { t } = useTranslation();
  const data = rows.map((row) => ({
    year: row.year,
    target: targetAnnual,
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
          <Line
            dataKey="target"
            name={t('pensionForecast.combine.target')}
            stroke="#f59e0b"
            dot={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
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
    { key: 'total', label: t('pensionForecast.combine.total') },
    { key: 'gap', label: t('pensionForecast.combine.gap') },
  ];
  return (
    <div className="max-h-96 overflow-auto rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
      <table className="min-w-full text-sm text-[var(--surface-card-color)]">
        <caption className="mb-2 text-left text-lg font-semibold">
          {t('pensionForecast.combine.cashflowHeading')}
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
                <td key={people[i].owner} className={CELL}>
                  {entry.status === 'ended' ? '—' : formatMoney(entry.income)}
                  <span className="block text-xs text-[var(--surface-muted-color)]">
                    {t(`pensionForecast.combine.status.${entry.status}`, {
                      age: entry.age,
                    })}
                  </span>
                </td>
              ))}
              <td className={`${CELL} font-semibold`}>
                {formatMoney(row.total)}
              </td>
              <td className={CELL}>
                {row.gap == null ? '—' : formatMoney(row.gap)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
