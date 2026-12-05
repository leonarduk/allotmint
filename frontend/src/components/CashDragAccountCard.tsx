import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { setCashDragReserve } from '../api';
import {
  ratePct,
  type CashDragAccount,
  type CashDragCandidate,
  type CashDragRule,
} from '../lib/cashDrag';
import { money } from '../lib/money';
import { accountPagePath } from '../pageManifest';
import tableStyles from '../styles/table.module.css';

const MUTED = 'text-sm text-[var(--surface-muted-color)]';

function SourceLink({ url, asOf }: { url: string; asOf: string }) {
  const { t } = useTranslation();
  return (
    <>
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="underline"
      >
        {t('cashDrag.source')}
      </a>{' '}
      ({t('cashDrag.asOf', { date: asOf })})
    </>
  );
}

function CandidateRow({
  row,
  unknown,
}: {
  row: CashDragCandidate;
  unknown: string;
}) {
  const { t } = useTranslation();
  const notes = [
    row.category === 'headline'
      ? t('cashDrag.counted')
      : t(`cashDrag.reason.${row.reason}`),
    row.bonus_end_date &&
      t('cashDrag.bonusUntil', { date: row.bonus_end_date }),
    row.over_maximum_gbp > 0 &&
      t('cashDrag.overMaximum', { amount: money(row.over_maximum_gbp) }),
    row.access_note,
  ].filter(Boolean);
  return (
    <tr data-testid={`cash-drag-rate-${row.id}`}>
      <td className={tableStyles.cell}>
        {row.provider}: {row.product}
        {row.example && <strong> ({t('cashDrag.example')})</strong>}
      </td>
      <td className={tableStyles.cell}>
        {ratePct(row.rate_pct)} {t(`cashDrag.basis.${row.rate_basis}`)},{' '}
        {t(`cashDrag.rateType.${row.rate_type}`)}
      </td>
      <td className={tableStyles.cell}>{money(row.amount_gbp)}</td>
      <td className={tableStyles.cell}>
        {row.difference_gbp === null ? unknown : money(row.difference_gbp)}
      </td>
      <td className={tableStyles.cell}>{notes.join('. ')}</td>
      <td className={tableStyles.cell}>
        <SourceLink url={row.source_url} asOf={row.as_of} />
      </td>
    </tr>
  );
}

function CandidateTable({
  title,
  rows,
}: {
  title: string;
  rows: CashDragCandidate[];
}) {
  const { t } = useTranslation();
  if (!rows.length) return null;
  const columns = [
    'product',
    'rate',
    'amount',
    'difference',
    'notes',
    'sourceDate',
  ];
  return (
    <div className="mt-3 overflow-x-auto">
      <h4 className="font-medium">{title}</h4>
      <table className={tableStyles.table}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} className={tableStyles.cell}>
                {t(`cashDrag.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <CandidateRow key={row.id} row={row} unknown="—" />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Headline({
  owner,
  account,
}: {
  owner: string;
  account: CashDragAccount;
}) {
  const { t } = useTranslation();
  if (account.status === 'rate_unknown') {
    return (
      <p>
        {t('cashDrag.addRate')}{' '}
        <Link
          to={accountPagePath(owner, account.account_id)}
          className="underline"
        >
          {t('cashDrag.addRateLink')}
        </Link>
      </p>
    );
  }
  if (account.status !== 'compared') {
    return (
      <p>
        {t(`cashDrag.status.${account.status}`, { currency: account.currency })}
      </p>
    );
  }
  const best = account.candidates.find(
    (row) => row.id === account.best_rate_id
  );
  if (best && account.current_rate_pct !== null) {
    return (
      <p className="font-medium">
        {t('cashDrag.earnsMore', {
          candidate: ratePct(best.rate_pct),
          current: ratePct(account.current_rate_pct),
          amount: money(best.amount_gbp),
          difference: money(account.difference_gbp),
          product: `${best.provider}: ${best.product}`,
        })}
      </p>
    );
  }
  return (
    <p>
      {t(
        account.difference_gbp === null
          ? 'cashDrag.noEligible'
          : 'cashDrag.noneHigher'
      )}
    </p>
  );
}

function ReserveForm({
  owner,
  account,
  onSaved,
}: {
  owner: string;
  account: CashDragAccount;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(String(account.reserve_gbp || ''));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await setCashDragReserve(owner, account.account_id, Number(value || 0));
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <form onSubmit={submit} className="my-2 flex flex-wrap items-end gap-2">
      <label className="text-sm">
        {t('cashDrag.reserveLabel', { account: account.account })}{' '}
        <input
          type="number"
          min="0"
          step="0.01"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-32 rounded border p-1"
        />
      </label>
      <button type="submit" disabled={saving}>
        {t('cashDrag.save')}
      </button>
      {error && (
        <span role="alert">
          {t('cashDrag.reserveError', { message: error })}
        </span>
      )}
    </form>
  );
}

function Facts({ account }: { account: CashDragAccount }) {
  const { t } = useTranslation();
  const facts: [string, string][] = [
    ['cash', money(account.cash_gbp)],
    [
      'idle',
      account.days_uninvested === null
        ? t('cashDrag.unknown')
        : t('cashDrag.idleSince', {
            days: account.days_uninvested,
            date: account.uninvested_since,
          }),
    ],
    [
      'currentRate',
      account.current_rate_pct === null
        ? t('cashDrag.unknown')
        : ratePct(account.current_rate_pct),
    ],
  ];
  if (account.foreign_cash_gbp > 0)
    facts.push(['foreign', money(account.foreign_cash_gbp)]);
  if (account.reserved_gbp > 0)
    facts.push(['reserved', money(account.reserved_gbp)]);
  if (account.scheduled_gbp > 0)
    facts.push(['scheduled', money(account.scheduled_gbp)]);
  facts.push(['comparable', money(account.comparable_gbp)]);
  return (
    <dl className="my-2 flex flex-wrap gap-x-8 gap-y-2">
      {facts.map(([key, value]) => (
        <div key={key}>
          <dt className={MUTED}>{t(`cashDrag.${key}`)}</dt>
          <dd data-testid={`cash-drag-${account.account_id}-${key}`}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PlatformRates({ account }: { account: CashDragAccount }) {
  const { t } = useTranslation();
  if (!account.platform_rates.length) return null;
  return (
    <div className="mt-3">
      <h4 className="font-medium">
        {t('cashDrag.platformRates', { provider: account.provider })}
      </h4>
      <ul>
        {account.platform_rates.map((item) => (
          <li key={item.id}>
            {item.label}:{' '}
            {item.rate_pct === null
              ? t('cashDrag.unknown')
              : ratePct(item.rate_pct)}
            {item.example && ` (${t('cashDrag.example')})`}
            {item.stale && ` (${t('cashDrag.reason.stale')})`}.{' '}
            <SourceLink url={item.source_url} asOf={item.as_of} />
          </li>
        ))}
      </ul>
      {account.platform_disagrees && <p>{t('cashDrag.platformDisagrees')}</p>}
      <p className={MUTED}>{t('cashDrag.platformNote')}</p>
    </div>
  );
}

function Rule({ rule, upcoming }: { rule: CashDragRule; upcoming: boolean }) {
  const { t } = useTranslation();
  return (
    <li className="mb-1">
      {upcoming && (
        <strong>
          {t('cashDrag.upcoming', { date: rule.effective_from })}:{' '}
        </strong>
      )}
      <span className="font-medium">{rule.title}.</span> {rule.text}{' '}
      <SourceLink url={rule.source_url} asOf={rule.as_of} />
    </li>
  );
}

function Rules({ account }: { account: CashDragAccount }) {
  const { t } = useTranslation();
  const { in_force: current, upcoming } = account.rules;
  if (!current.length && !upcoming.length) return null;
  return (
    <details className="mt-3" open={upcoming.length > 0}>
      <summary>{t('cashDrag.rules')}</summary>
      <ul className="list-disc pl-5 text-sm">
        {upcoming.map((rule) => (
          <Rule key={rule.id} rule={rule} upcoming />
        ))}
        {current.map((rule) => (
          <Rule key={rule.id} rule={rule} upcoming={false} />
        ))}
      </ul>
    </details>
  );
}

export default function CashDragAccountCard({
  owner,
  account,
  onReserveSaved,
}: {
  owner: string;
  account: CashDragAccount;
  onReserveSaved: () => void;
}) {
  const { t } = useTranslation();
  const elsewhere = account.candidates.filter(
    (row) => row.category === 'pension_transfer'
  );
  const here = account.candidates.filter(
    (row) => row.category !== 'pension_transfer'
  );
  return (
    <section
      aria-label={account.account}
      className="mb-4 rounded border border-[var(--surface-card-border)] p-3"
    >
      <h3 className="text-lg font-semibold">{account.account}</h3>
      <p className={MUTED}>
        {t(`cashDrag.wrapper.${account.wrapper}`)}
        {account.provider && ` · ${account.provider}`}
      </p>
      <Facts account={account} />
      <Headline owner={owner} account={account} />
      <ReserveForm owner={owner} account={account} onSaved={onReserveSaved} />
      <CandidateTable title={t('cashDrag.candidates')} rows={here} />
      <CandidateTable title={t('cashDrag.pensionTransfer')} rows={elsewhere} />
      <PlatformRates account={account} />
      {account.wrapper === 'unwrapped' && (
        <p className={MUTED}>{t('cashDrag.unwrappedTax')}</p>
      )}
      <Rules account={account} />
    </section>
  );
}
