import { useTranslation } from 'react-i18next';
import {
  ratePct,
  type CashDragFund,
  type CashDragFunds,
} from '../lib/cashDrag';
import { money } from '../lib/money';
import tableStyles from '../styles/table.module.css';
import { SourceLink } from './CashDragSource';
import { AccountLink } from './AccountLink';

const MUTED = 'text-sm text-[var(--surface-muted-color)]';

function YieldCell({ fund }: { fund: CashDragFund }) {
  const { t } = useTranslation();
  const found = fund.fund_yield;
  if (!found || fund.yield_status !== 'known') {
    return (
      <>
        {t(
          `cashDrag.funds.yieldStatus.${found ? fund.yield_status : 'unknown'}`
        )}
        {found && (
          <>
            {' '}
            ({ratePct(found.yield_pct)},{' '}
            <SourceLink url={found.source_url} asOf={found.as_of} />)
          </>
        )}
      </>
    );
  }
  return (
    <>
      {t('cashDrag.funds.yieldLine', {
        rate: ratePct(found.yield_pct),
        basis: found.yield_basis,
      })}
      {found.example && ` (${t('cashDrag.example')})`}{' '}
      <SourceLink url={found.source_url} asOf={found.as_of} />
    </>
  );
}

function Note({ fund }: { fund: CashDragFund }) {
  const { t } = useTranslation();
  if (fund.status !== 'compared') {
    return (
      <>
        {t(`cashDrag.funds.status.${fund.status}`, { currency: fund.currency })}
      </>
    );
  }
  const best = fund.candidates.find((row) => row.id === fund.best_rate_id);
  if (best && fund.fund_yield && fund.value_gbp !== null) {
    return (
      <>
        {t('cashDrag.funds.earnsMore', {
          candidate: ratePct(best.rate_pct),
          current: ratePct(fund.fund_yield.yield_pct),
          amount: money(fund.value_gbp),
          difference: money(fund.difference_gbp),
          product: `${best.provider}: ${best.product}`,
        })}
      </>
    );
  }
  return <>{t('cashDrag.funds.noneHigher')}</>;
}

export default function CashDragFundsSection({
  owner,
  funds,
}: {
  owner: string;
  funds: CashDragFunds;
}) {
  const { t } = useTranslation();
  const { totals } = funds;
  const columns = ['fund', 'account', 'value', 'yield', 'difference'];
  return (
    <section aria-label={t('cashDrag.funds.title')} className="mt-6">
      <h3 className="text-lg font-semibold">{t('cashDrag.funds.title')}</h3>
      <p className={MUTED}>{t('cashDrag.funds.intro')}</p>
      {funds.holdings.length === 0 ? (
        <p>{t('cashDrag.funds.none')}</p>
      ) : (
        <>
          <p data-testid="cash-drag-funds-totals">
            {t('cashDrag.funds.totals', {
              value:
                totals.value_gbp === null
                  ? t('cashDrag.unknown')
                  : money(totals.value_gbp),
              count: totals.funds,
              counted: totals.funds_counted,
              amount: money(totals.counted_value_gbp),
              difference:
                totals.difference_gbp === null
                  ? t('cashDrag.unknown')
                  : money(totals.difference_gbp),
            })}
          </p>
          <div className="overflow-x-auto">
            <table className={tableStyles.table}>
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th key={column} className={tableStyles.cell}>
                      {t(`cashDrag.funds.${column}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {funds.holdings.map((fund) => (
                  <tr
                    key={`${fund.account_id}:${fund.ticker}`}
                    data-testid={`cash-drag-fund-${fund.account_id}-${fund.ticker}`}
                  >
                    <td className={tableStyles.cell}>
                      {fund.name} ({fund.ticker})
                    </td>
                    <td className={tableStyles.cell}>
                      <AccountLink owner={owner} account={fund.account_id}>
                        {fund.account}
                      </AccountLink>
                    </td>
                    <td className={tableStyles.cell}>
                      {fund.value_gbp === null
                        ? t('cashDrag.unknown')
                        : money(fund.value_gbp)}
                    </td>
                    <td className={tableStyles.cell}>
                      <YieldCell fund={fund} />
                    </td>
                    <td className={tableStyles.cell}>
                      {fund.difference_gbp === null
                        ? t('cashDrag.unknown')
                        : money(fund.difference_gbp)}
                      <div className={MUTED}>
                        <Note fund={fund} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
