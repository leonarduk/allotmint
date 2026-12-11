import { useTranslation } from 'react-i18next';
import {
  ratePct,
  type CashDragHistory,
  type CashDragHistoryAccount,
} from '../lib/cashDrag';
import { money } from '../lib/money';
import { SourceLink } from './CashDragSource';
import { AccountLink } from './AccountLink';

const MUTED = 'text-sm text-[var(--surface-muted-color)]';

function Status({ account }: { account: CashDragHistoryAccount }) {
  const { t } = useTranslation();
  if (account.status === 'worked') {
    return (
      <p
        className="font-medium"
        data-testid={`cash-drag-history-${account.account_id}`}
      >
        {t('cashDrag.history.foregoneFigure', {
          amount: money(account.foregone_gbp),
          days: account.days_compared,
        })}
      </p>
    );
  }
  const reason = account.balance_reason
    ? t(`cashDrag.history.reason.${account.balance_reason}`)
    : '';
  return (
    <p data-testid={`cash-drag-history-${account.account_id}`}>
      {t(`cashDrag.history.status.${account.status}`, {
        reason,
        currency: account.currency,
      })}
    </p>
  );
}

function Coverage({ account }: { account: CashDragHistoryAccount }) {
  const { t } = useTranslation();
  if (account.days_without_listed_rate === null) return null;
  return (
    <p className={MUTED}>
      {t('cashDrag.history.coverage', {
        compared: account.days_compared,
        total: account.days_balance_known + account.days_balance_unknown,
        unknown: account.days_balance_unknown,
        noRate: account.days_without_listed_rate,
      })}
      {account.average_balance_gbp !== null &&
        ` ${t('cashDrag.history.average')}: ${money(account.average_balance_gbp)}.`}
    </p>
  );
}

function ComparedWith({ account }: { account: CashDragHistoryAccount }) {
  const { t } = useTranslation();
  if (!account.compared_with.length) return null;
  return (
    <details className="text-sm">
      <summary>{t('cashDrag.history.comparedWith')}</summary>
      <ul className="list-disc pl-5">
        {account.compared_with.map((run) => (
          <li key={`${run.rate_id}:${run.from}:${run.source_url}`}>
            {t('cashDrag.history.run', {
              product: `${run.provider}: ${run.product}`,
              rate: ratePct(run.rate_pct),
              days: run.days,
              from: run.from,
              to: run.to,
            })}
            {run.example && ` (${t('cashDrag.example')})`}.{' '}
            <SourceLink url={run.source_url} asOf={run.as_of} />
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function CashDragHistorySection({
  owner,
  history,
}: {
  owner: string;
  history: CashDragHistory;
}) {
  const { t } = useTranslation();
  const { totals } = history;
  return (
    <section aria-label={t('cashDrag.history.title')} className="mt-6">
      <h3 className="text-lg font-semibold">{t('cashDrag.history.title')}</h3>
      <p className={MUTED}>
        {t('cashDrag.history.window', {
          from: history.from,
          to: history.to,
          days: history.window_days,
        })}
      </p>
      <dl>
        <dt>{t('cashDrag.history.total')}</dt>
        <dd data-testid="cash-drag-history-total" className="text-2xl">
          {totals.foregone_gbp === null
            ? t('cashDrag.unknown')
            : money(totals.foregone_gbp)}
        </dd>
      </dl>
      <p className="text-sm">
        {t('cashDrag.history.totalCounted', {
          counted: totals.accounts_counted,
          left: totals.accounts_not_counted,
          partial: totals.accounts_partly_covered,
        })}
      </p>
      <p className={MUTED}>{t('cashDrag.history.assumptions')}</p>
      {history.accounts.length === 0 && <p>{t('cashDrag.history.none')}</p>}
      {history.accounts.map((account) => (
        <div
          key={account.account_id}
          className="mt-3 rounded border border-[var(--surface-card-border)] p-3"
        >
          <h4 className="font-medium">
            <AccountLink owner={owner} account={account.account_id}>
              {account.account}
            </AccountLink>
          </h4>
          <Status account={account} />
          <Coverage account={account} />
          <ComparedWith account={account} />
        </div>
      ))}
    </section>
  );
}
