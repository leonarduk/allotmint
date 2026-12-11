import { useTranslation } from 'react-i18next';
import { savingsRunwayMonths } from '../utils/nonPensionSavings';
import type { PersonSnapshot, SnapshotLine } from '../utils/householdSnapshot';
import { AccountLink } from './AccountLink';
import { PriceTimestamps } from './PriceTimestamps';
import type { Account } from '../types';
import { joinNodes, withNode } from '../utils/accountSentences';
import type { ReactNode } from 'react';

export type SnapshotPerson = {
  id: string;
  name: string;
  /** Null while loading, or when the portfolio could not be read. */
  snapshot: PersonSnapshot | null;
  failed: boolean;
  /** The pot shown for this person (a forecast's figure wins over the portfolio's). */
  pensionTotal: number | null;
};

type Props = {
  people: SnapshotPerson[];
  /** Everyone's accounts, for the date of the prices behind the figures. */
  accounts: Account[];
  monthlyBudget: number | undefined;
  /** What the budget comes to in the first retired year, as lines start and end. */
  retirementSpending?: { monthly: number; year: number };
  formatMoney: (value: number) => string;
  /** Reads the portfolios again after one could not be loaded. */
  onRetry?: () => void;
};

export default function HouseholdSavingsSnapshot({
  people,
  accounts,
  monthlyBudget,
  retirementSpending,
  formatMoney,
  onRetry,
}: Props) {
  const { t } = useTranslation();
  const complete = people.every((person) => person.snapshot);
  const savings = people.reduce(
    (s, p) => s + (p.snapshot?.savingsTotal ?? 0),
    0
  );
  const pensions = people.reduce((s, p) => s + (p.pensionTotal ?? 0), 0);
  const failed = people.filter((person) => person.failed);
  const unvalued = people.flatMap((person) =>
    (person.snapshot?.unvalued ?? []).map(({ account, label }) => ({
      key: `${person.id}:${account}`,
      node: (
        <AccountLink owner={person.id} account={account}>
          {`${person.name}: ${label}`}
        </AccountLink>
      ),
    }))
  );

  const grandTotal = t('pensionForecast.snapshot.grandTotal');

  return (
    <div className="mt-4 space-y-4">
      {failed.length > 0 && (
        <p
          role="alert"
          className="rounded-2xl border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm text-yellow-900"
        >
          {t('pensionForecast.snapshot.loadFailed', {
            names: failed.map((person) => person.name).join(', '),
          })}{' '}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="font-semibold underline"
            >
              {t('common.retry')}
            </button>
          )}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {people.map((person) => (
          <PersonBreakdown
            key={person.id}
            person={person}
            formatMoney={formatMoney}
          />
        ))}
      </div>
      {unvalued.length > 0 && (
        <p className="text-xs text-yellow-200">
          {withNode(
            (accounts) => t('pensionForecast.snapshot.partial', { accounts }),
            joinNodes(unvalued)
          )}
        </p>
      )}
      {complete && (
        <>
          <dl className="rounded-2xl bg-white/10 p-4">
            <Row
              label={
                unvalued.length > 0
                  ? t('pensionForecast.snapshot.partialLabel', {
                      label: grandTotal,
                    })
                  : grandTotal
              }
              value={formatMoney(savings + pensions)}
              strong
            />
          </dl>
          <PriceTimestamps
            accounts={accounts}
            className="text-xs text-blue-100"
          />
          <Runway
            savings={savings}
            pensions={pensions}
            monthlyBudget={monthlyBudget}
            retirementSpending={retirementSpending}
            formatMoney={formatMoney}
            partial={unvalued.length > 0}
          />
        </>
      )}
    </div>
  );
}

function PersonBreakdown({
  person,
  formatMoney,
}: {
  person: SnapshotPerson;
  formatMoney: (value: number) => string;
}) {
  const { t } = useTranslation();
  const { snapshot } = person;
  return (
    <section aria-label={person.name} className="rounded-2xl bg-white/10 p-4">
      <h3 className="text-sm font-semibold">{person.name}</h3>
      {snapshot ? (
        <div className="mt-2 space-y-3">
          <Group
            title={t('pensionForecast.snapshot.pensionPot')}
            total={person.pensionTotal ?? 0}
            lines={snapshot.pensionLines}
            owner={person.id}
            formatMoney={formatMoney}
          />
          <Group
            title={t('pensionForecast.header.nonPensionSavings')}
            total={snapshot.savingsTotal}
            lines={snapshot.savingsLines}
            owner={person.id}
            formatMoney={formatMoney}
          />
        </div>
      ) : (
        <p className="mt-2 text-xs text-blue-100">
          {t(
            person.failed
              ? 'pensionForecast.snapshot.unavailable'
              : 'pensionForecast.snapshot.loading'
          )}
        </p>
      )}
    </section>
  );
}

function Group({
  title,
  total,
  lines,
  owner,
  formatMoney,
}: {
  owner: string;
  title: string;
  total: number;
  lines: SnapshotLine[];
  formatMoney: (value: number) => string;
}) {
  const { t } = useTranslation();
  return (
    <dl className="text-sm">
      <Row label={title} value={formatMoney(total)} strong />
      {lines.map((line) => (
        <Row
          key={line.key}
          label={
            <AccountLink owner={owner} account={line.account}>
              {line.label}
            </AccountLink>
          }
          value={
            line.value === null
              ? t('pensionForecast.snapshot.noValue')
              : formatMoney(line.value)
          }
        />
      ))}
    </dl>
  );
}

function Row({
  label,
  value,
  strong = false,
}: {
  label: ReactNode;
  value: string;
  strong?: boolean;
}) {
  const style = strong ? 'font-semibold' : 'pl-3 text-xs text-blue-100';
  return (
    <div className={`flex justify-between gap-3 ${style}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function Runway({
  savings,
  pensions,
  monthlyBudget,
  retirementSpending,
  formatMoney,
  partial,
}: {
  savings: number;
  pensions: number;
  monthlyBudget: number | undefined;
  retirementSpending?: { monthly: number; year: number };
  formatMoney: (value: number) => string;
  partial: boolean;
}) {
  const { t } = useTranslation();
  const mark = (label: string) =>
    partial ? t('pensionForecast.snapshot.partialLabel', { label }) : label;
  const duration = (total: number): string | undefined => {
    const months = savingsRunwayMonths(total, monthlyBudget);
    if (months === undefined) return undefined;
    const inMonths = t('pensionForecast.snapshot.months', { count: months });
    if (months < 12) return inMonths;
    const years = t('pensionForecast.snapshot.years', {
      count: Math.floor(months / 12),
    });
    const rest = t('pensionForecast.snapshot.months', { count: months % 12 });
    return `${inMonths} (${years} ${rest})`;
  };
  const fromSavings = duration(savings);
  const withPensions = duration(savings + pensions);
  return (
    <div className="rounded-2xl bg-white/10 p-4">
      <h3 className="text-sm font-semibold">
        {t('pensionForecast.snapshot.runwayHeading')}
      </h3>
      {fromSavings && withPensions ? (
        <>
          <dl className="mt-2 space-y-1 text-sm">
            <Row
              label={mark(t('pensionForecast.snapshot.runwaySavings'))}
              value={fromSavings}
              strong
            />
            <Row
              label={mark(t('pensionForecast.snapshot.runwayWithPensions'))}
              value={withPensions}
              strong
            />
          </dl>
          <p className="mt-2 text-xs text-blue-100">
            {t('pensionForecast.snapshot.runwayBasis', {
              budget: formatMoney(monthlyBudget ?? 0),
            })}
          </p>
          {retirementSpending &&
            Math.round(retirementSpending.monthly) !==
              Math.round(monthlyBudget ?? 0) && (
              <p className="mt-1 text-xs text-blue-100">
                {/* Lines that start later can raise it, and then the runway
                    above is no longer the cautious figure (#12013). */}
                {t(
                  retirementSpending.monthly < (monthlyBudget ?? 0)
                    ? 'pensionForecast.snapshot.runwayRetirementBasis'
                    : 'pensionForecast.snapshot.runwayRetirementHigher',
                  {
                    budget: formatMoney(retirementSpending.monthly),
                    year: retirementSpending.year,
                  }
                )}
              </p>
            )}
        </>
      ) : (
        <p className="mt-2 text-sm text-blue-100">
          {t('pensionForecast.snapshot.budgetNeeded')}
        </p>
      )}
    </div>
  );
}
