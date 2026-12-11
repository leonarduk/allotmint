import { useTranslation } from 'react-i18next';
import {
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { PensionForecastYear } from '../api';
import { incomeSummary } from '../lib/chartSummaries';
import {
  chartTickStyle,
  chartTooltipProps,
  moneyAxisProps,
} from '../lib/chartTheme';
import ChartText from './ChartText';

type Props = {
  data: PensionForecastYear[];
  formatMoney: (value: number) => string;
};

/** Yearly income by age from the single-person forecast. */
export default function ForecastIncomeChart({ data, formatMoney }: Props) {
  const { t } = useTranslation();
  const state = t('pensionForecast.chart.stateAndDefinedBenefit');
  const pot = t('pensionForecast.chart.potIncome');
  const age = t('charts.age');
  return (
    <div className="space-y-2">
      <div className="h-72 rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
        <ResponsiveContainer
          width="100%"
          height="100%"
          minWidth={1}
          minHeight={1}
        >
          <LineChart
            data={data}
            aria-label={t('charts.incomeLabel')}
            aria-describedby="forecast-income-summary"
          >
            <XAxis dataKey="age" tick={chartTickStyle} />
            <YAxis {...moneyAxisProps} />
            <Tooltip
              {...chartTooltipProps}
              formatter={(value) => formatMoney(Number(value))}
              labelFormatter={(label) => `${age} ${label}`}
            />
            <Legend />
            {/* The pot is drawn down from retirement; without its own line the
                chart looked like the whole income (#11570). */}
            <Line
              type="monotone"
              dataKey="income"
              name={state}
              stroke="#2563eb"
              dot={false}
            />
            <Line
              type="monotone"
              dataKey="pot_income"
              name={pot}
              stroke="#10b981"
              dot={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.chart.helper')}
      </p>
      <ChartText
        id="forecast-income-summary"
        summary={incomeSummary(t, data, formatMoney)}
        table={{
          columns: [age, state, pot],
          rows: data.map((year) => [
            year.age,
            formatMoney(year.income),
            formatMoney(year.pot_income ?? 0),
          ]),
        }}
      />
    </div>
  );
}
