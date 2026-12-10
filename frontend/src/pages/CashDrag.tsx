import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { getCashDrag, getOwners } from '../api';
import CashDragAccountCard from '../components/CashDragAccountCard';
import CashDragFundsSection from '../components/CashDragFunds';
import CashDragHistorySection from '../components/CashDragHistory';
import {
  CASH_DRAG_ACCESS,
  ratePct,
  type CashDragAccess,
  type CashDragReport,
  uncountedIndications,
} from '../lib/cashDrag';
import { money } from '../lib/money';
import type { OwnerSummary } from '../types';
import { ViewingOwner } from '../components/ViewingOwner';
import { OwnerSelector } from '../components/OwnerSelector';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { sanitizeOwners } from '../utils/owners';
import { AccountLink } from '../components/AccountLink';
import { joinNodes, withNode } from '../utils/accountSentences';

function Indications({ report }: { report: CashDragReport }) {
  const { t } = useTranslation();
  const items = uncountedIndications(report.accounts);
  if (!items.length) return null;
  const sum = items.reduce((acc, item) => acc + item.amount_gbp, 0);
  return (
    <div className="text-sm" data-testid="cash-drag-indication">
      <p>
        {t('cashDrag.indicationHeading', { amount: money(sum) })}{' '}
        {t('cashDrag.indicationNote')}
      </p>
      <ul>
        {items.map((item) => (
          <li key={item.account_id}>
            {withNode(
              (account) =>
                t('cashDrag.indicationLine', {
                  account,
                  provider: item.provider,
                  label: item.label,
                  rate: ratePct(item.rate_pct),
                  current: ratePct(item.current_rate_pct),
                  amount: money(item.amount_gbp),
                  date: item.as_of,
                }),
              <AccountLink owner={report.owner} account={item.account_id}>
                {item.account}
              </AccountLink>
            )}{' '}
            <a
              href={item.source_url}
              target="_blank"
              rel="noreferrer noopener"
              className="underline"
            >
              {t('cashDrag.source')}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Totals({ report }: { report: CashDragReport }) {
  const { t } = useTranslation();
  const { totals } = report;
  const total = totals.accounts_counted + totals.accounts_not_counted;
  const partial = totals.accounts_not_counted > 0 && total > 0;
  // A sum over only some accounts must not read as the whole figure (#11867).
  let difference = t('cashDrag.unknown');
  if (partial) {
    difference = t('cashDrag.notComputed', {
      left: totals.accounts_not_counted,
      total,
      amount: money(totals.comparable_gbp - totals.counted_gbp),
      of: money(totals.comparable_gbp),
    });
  } else if (totals.difference_gbp !== null) {
    difference = money(totals.difference_gbp);
  }
  const figures: [string, string][] = [
    ['totalCash', money(totals.cash_gbp)],
    ['comparable', money(totals.comparable_gbp)],
    ['totalDifference', difference],
  ];
  return (
    <>
      <dl className="flex flex-wrap gap-8">
        {figures.map(([key, value]) => (
          <div key={key}>
            <dt>{t(`cashDrag.${key}`)}</dt>
            <dd
              data-testid={`cash-drag-${key}`}
              className={
                key === 'totalDifference' && partial ? 'text-lg' : 'text-2xl'
              }
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {partial && totals.difference_gbp !== null && (
        <p className="text-sm" data-testid="cash-drag-counted-difference">
          {t('cashDrag.countedDifference', {
            count: totals.accounts_counted,
            amount: money(totals.difference_gbp),
          })}
        </p>
      )}
      <Indications report={report} />
      <p className="text-sm">
        {t('cashDrag.totalCounted', {
          count: totals.accounts_counted,
          amount: money(totals.counted_gbp),
          left: totals.accounts_not_counted,
          unrated: totals.accounts_rate_unknown,
        })}
      </p>
    </>
  );
}

function Context({ report }: { report: CashDragReport }) {
  const { t } = useTranslation();
  const { rate_list: list, bank_rate: bank, plan_cash: plan } = report;
  return (
    <div className="my-3 text-sm">
      {list.error && <p role="alert">{t('cashDrag.rateDataError')}</p>}
      {list.has_examples && (
        <p role="note" className="font-semibold">
          {t('cashDrag.hasExamples')}
        </p>
      )}
      {list.stale_entries > 0 && (
        <p>
          {t('cashDrag.staleEntries', {
            days: list.max_age_days,
            count: list.stale_entries,
          })}
        </p>
      )}
      <p data-testid="cash-drag-bank-rate">
        {bank ? (
          <>
            {t('cashDrag.bankRate', {
              rate: ratePct(bank.rate_pct),
              date: bank.date,
            })}{' '}
            <a
              href={bank.source_url}
              target="_blank"
              rel="noreferrer noopener"
              className="underline"
            >
              {t('cashDrag.source')}
            </a>
          </>
        ) : (
          t('cashDrag.bankRateMissing')
        )}
      </p>
      {plan.target && (
        <p>
          {t('cashDrag.planCash', {
            pct: ratePct(plan.target.target_pct),
            target: money(plan.target.target_gbp),
            actual: money(plan.target.cash_class_gbp),
          })}
        </p>
      )}
      {plan.error && <p>{t('cashDrag.planInvalid')}</p>}
      <p>{t('cashDrag.limits')}</p>
    </div>
  );
}

function Report({ owner, access }: { owner: string; access: CashDragAccess }) {
  const { t } = useTranslation();
  // Bumped after a reserve is saved. The old report stays on screen while the
  // new one loads, so the reader keeps their place.
  const [version, setVersion] = useState(0);
  const [report, setReport] = useState<CashDragReport | null>(null);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let cancelled = false;
    getCashDrag(owner, access)
      .then((next) => {
        if (cancelled) return;
        setReport(next);
        setFailure('');
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setFailure(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [owner, access, version]);
  if (failure)
    return <p role="alert">{t('cashDrag.loadError', { message: failure })}</p>;
  if (!report) return <p>{t('common.loading')}</p>;
  return (
    <>
      <Totals report={report} />
      <Context report={report} />
      {report.accounts.length === 0 && <p>{t('cashDrag.noAccounts')}</p>}
      {report.unvalued_accounts.length > 0 && (
        <p>
          {withNode(
            (accounts) => t('cashDrag.unvalued', { accounts }),
            joinNodes(
              report.unvalued_accounts.map((a) => ({
                key: a.account_id,
                node: (
                  <AccountLink owner={report.owner} account={a.account_id}>
                    {a.account}
                  </AccountLink>
                ),
              }))
            )
          )}
        </p>
      )}
      {report.accounts.map((account) => (
        <CashDragAccountCard
          key={account.account_id}
          owner={report.owner}
          account={account}
          onReserveSaved={() => setVersion((current) => current + 1)}
        />
      ))}
      <CashDragHistorySection
        owner={report.owner}
        history={report.history}
      />
      <CashDragFundsSection owner={report.owner} funds={report.funds} />
    </>
  );
}

export default function CashDrag() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [owners, setOwners] = useState<OwnerSummary[] | null>(null);
  const [ownersError, setOwnersError] = useState('');
  const [access, setAccess] = useState<CashDragAccess>('instant');

  useEffect(() => {
    getOwners()
      .then((found) => setOwners(sanitizeOwners(found)))
      .catch((err: unknown) =>
        setOwnersError(err instanceof Error ? err.message : String(err))
      );
  }, []);

  const owner = useDefaultOwner(owners ?? [], params.get('owner'));

  return (
    <div>
      <p>{t('cashDrag.description')}</p>
      <p className="font-medium">{t('cashDrag.disclaimer')}</p>
      <div className="my-3 flex flex-wrap gap-4">
        <OwnerSelector
          owners={owners ?? []}
          selected={owner}
          onSelect={(next) => setParams({ owner: next })}
        />
        <label>
          {t('cashDrag.access')}{' '}
          <select
            value={access}
            onChange={(e) => setAccess(e.target.value as CashDragAccess)}
          >
            {CASH_DRAG_ACCESS.map((option) => (
              <option key={option} value={option}>
                {t(`cashDrag.accessType.${option}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ViewingOwner owners={owners ?? []} owner={owner} />
      {ownersError && (
        <p role="alert">{t('cashDrag.loadError', { message: ownersError })}</p>
      )}
      {owners?.length === 0 && <p>{t('cashDrag.noOwners')}</p>}
      {!owners && !ownersError && <p>{t('common.loading')}</p>}
      {/* Keyed so switching owner or access never shows the previous report. */}
      {owner && (
        <Report key={`${owner}:${access}`} owner={owner} access={access} />
      )}
    </div>
  );
}
