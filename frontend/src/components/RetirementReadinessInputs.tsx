import { useTranslation } from 'react-i18next';
import type {
  RetirementInputSource,
  RetirementReadinessInputs as Inputs,
} from '../api';

// What the stored readiness run simulated (#11566), so its figures are never
// read as a test of different values in the form above.

const SOURCE_LABELS: Record<RetirementInputSource, string> = {
  run: 'set for this run',
  saved: 'saved on this page',
  previous_run: 'from an earlier run',
  default: 'default',
  schedule: 'from the contribution schedule',
  all_in_cost: 'from recorded costs',
};

const SAVED_STALE_LABEL = 'used in this run; the page has changed since';

const STALE_KEY: Record<string, string> = {
  retirementAge: 'retirement_age',
  deathAge: 'death_age',
  statePension: 'state_pension_annual',
};

type Row = {
  key: string;
  label: string;
  values: string[];
  source?: RetirementInputSource;
  // Replaces the source's own wording.
  sourceText?: string;
};

type Props = {
  inputs: Inputs;
  money: Intl.NumberFormat;
  // Settings whose value on the page now differs from this run's (#11887).
  staleKeys?: string[];
};

function useWording({ inputs, money }: Props) {
  const { t } = useTranslation();
  const text = (key: string, fallback: string, values: object = {}) =>
    t(`retirementReadiness.inputs.${key}`, fallback, { ...values }) as string;
  // A pension payable before retirement only counts from retirement.
  const yearly = (amount: number, age?: number) =>
    age === undefined
      ? text('yearly', '{{amount}} a year', { amount: money.format(amount) })
      : text('yearlyFrom', '{{amount}} a year from age {{age}}', {
          amount: money.format(amount),
          age: Math.max(age, inputs.retirement_age),
        });
  const percent = (value: number) =>
    text('percent', '{{value}}% a year', { value });
  return { text, yearly, percent };
}

type Wording = ReturnType<typeof useWording>;

function ageRows(inputs: Inputs, { text }: Wording): Row[] {
  return [
    {
      key: 'retirementAge',
      label: text('retirementAge', 'Retirement age'),
      values: [String(inputs.retirement_age)],
      source: inputs.sources?.retirement_age,
    },
    {
      key: 'deathAge',
      label: text('deathAge', 'Plan until age'),
      values: [String(inputs.death_age)],
      source: inputs.sources?.death_age,
    },
  ];
}

function moneyInRows(inputs: Inputs, { text, yearly }: Wording): Row[] {
  const rows: Row[] = [];
  if (inputs.contribution_annual !== undefined) {
    rows.push({
      key: 'contributions',
      label: text('contributions', 'Contributions until retirement'),
      values: [yearly(inputs.contribution_annual)],
      source: inputs.sources?.contribution_annual,
    });
  }
  if (inputs.state_pension_annual !== undefined) {
    rows.push({
      key: 'statePension',
      label: text('statePension', 'State Pension'),
      values: [
        inputs.state_pension_annual
          ? yearly(inputs.state_pension_annual, inputs.state_pension_age)
          : text('notIncluded', 'Not included'),
      ],
      source: inputs.sources?.state_pension_annual,
    });
  }
  const pensions = inputs.db_pensions ?? [];
  rows.push({
    key: 'definedBenefit',
    label: text('definedBenefit', 'Defined benefit pensions'),
    values: pensions.length
      ? pensions.map(
          (p) => `${p.name}: ${yearly(p.annual_income_gbp, p.from_age)}`
        )
      : [text('noneIncluded', 'None included')],
    source: pensions.length ? inputs.sources?.db_pensions : undefined,
  });
  return rows;
}

// A recorded-cost fee leaves out any fund charge that isn't known (#12012).
function feeCoverageText({ sources, fee_coverage }: Inputs, { text }: Wording) {
  if (sources?.fee_pct !== 'all_in_cost' || !fee_coverage?.unknown_count)
    return;
  const { unknown_count: unknown, holding_count: total } = fee_coverage;
  return unknown >= total
    ? text(
        'feeNoFundCharges',
        'dealing and account charges only; fund charges unknown for all pension holdings'
      )
    : text(
        'feeSomeFundCharges',
        'from recorded costs; fund charges unknown for {{unknown}} of {{total}} pension holdings',
        { unknown, total }
      );
}

function rateRows(inputs: Inputs, wording: Wording): Row[] {
  const { text, percent } = wording;
  const rows: Row[] = [];
  if (inputs.investment_growth_pct !== undefined) {
    rows.push({
      key: 'growth',
      label: text('growth', 'Growth before retirement'),
      values: [percent(inputs.investment_growth_pct)],
      source: inputs.sources?.investment_growth_pct,
    });
  }
  if (inputs.fee_pct !== undefined) {
    rows.push({
      key: 'fees',
      label: text('fees', 'Fees in retirement'),
      values: [
        inputs.fee_pct === null
          ? text('notModelled', 'Not modelled')
          : percent(inputs.fee_pct),
      ],
      source: inputs.fee_pct === null ? undefined : inputs.sources?.fee_pct,
      sourceText: feeCoverageText(inputs, wording),
    });
  }
  return rows;
}

function InputRow({ row, stale }: { row: Row; stale: boolean }) {
  const { t } = useTranslation();
  // A saved value that has since changed on the page must not read as current.
  const sourceKey = stale && row.source === 'saved' ? 'savedStale' : row.source;
  return (
    <div className="contents">
      <dt className="text-[var(--surface-muted-color)]">{row.label}</dt>
      <dd data-testid={`retirement-readiness-input-${row.key}`}>
        {row.values.map((value, index) => (
          <span key={index} className="block">
            {value}
          </span>
        ))}
        {row.source && (
          <span className="block text-xs text-[var(--surface-muted-color)]">
            {row.sourceText ??
              t(
                `retirementReadiness.inputs.source.${sourceKey}`,
                sourceKey === 'savedStale'
                  ? SAVED_STALE_LABEL
                  : SOURCE_LABELS[row.source]
              )}
          </span>
        )}
      </dd>
    </div>
  );
}

export default function RetirementReadinessInputs(props: Props) {
  const { t } = useTranslation();
  const wording = useWording(props);
  const rows = [ageRows, moneyInRows, rateRows].flatMap((build) =>
    build(props.inputs, wording)
  );
  return (
    <div className="space-y-2" data-testid="retirement-readiness-inputs">
      <h3 className="text-sm font-semibold text-[var(--surface-card-color)]">
        {t('retirementReadiness.inputs.heading', 'Inputs this run used')}
      </h3>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
        {rows.map((row) => (
          <InputRow
            key={row.key}
            row={row}
            stale={(props.staleKeys ?? []).includes(STALE_KEY[row.key] ?? '')}
          />
        ))}
      </dl>
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t(
          'retirementReadiness.inputs.scope',
          'Spending, salary, lump sums and ISAs are not part of this test. Changes saved in the form apply from the next run.'
        )}
      </p>
    </div>
  );
}
