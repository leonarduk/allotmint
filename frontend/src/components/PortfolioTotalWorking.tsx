import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { ReportingCurrency } from '../hooks/useReportingCurrency';
import type { Account, Holding } from '../types';
import { accountLabel } from '../utils/accountTypes';
import { AccountLink } from './AccountLink';
import { WorkingSources, WorkingSteps, WorkingTable } from './HowWorkedOut';
import type { PortfolioTotals } from './PortfolioSummary';

/** Below this, a difference between an account and its holdings is rounding. */
const ROUNDING = 0.005;
const NO_VALUE = '—';

const accountName = (account: Account) =>
  [account.owner, accountLabel(account)].filter(Boolean).join(' · ');

function priceDate(holding: Holding, stale: (date: string) => string) {
  const date = holding.last_price_date;
  if (!date) return NO_VALUE;
  return holding.is_stale ? stale(date) : date;
}

/** The holdings behind one account's value, with each price's date. */
function AccountHoldings({
  account,
  reporting,
}: {
  account: Account;
  reporting: ReportingCurrency;
}) {
  const { t } = useTranslation();
  const value = account.value_estimate_gbp ?? 0;
  const rest =
    value -
    (account.holdings ?? []).reduce(
      (sum, h) => sum + (h.market_value_gbp ?? 0),
      0
    );
  const rows = (account.holdings ?? []).map((holding, index) => ({
    key: `${holding.ticker}-${index}`,
    cells: [
      <Link
        to={`/research/${encodeURIComponent(holding.ticker)}`}
        className="underline"
        style={{ color: 'inherit' }}
      >
        {holding.name || holding.ticker}
      </Link>,
      holding.units.toLocaleString(),
      priceDate(holding, (date) =>
        t('howWorkedOut.portfolio.stale', { date })
      ),
      holding.market_value_gbp == null
        ? t('howWorkedOut.portfolio.notPriced')
        : reporting.format(holding.market_value_gbp),
    ],
  }));
  if (Math.abs(rest) >= ROUNDING) {
    rows.push({
      key: 'rest',
      cells: [
        t('howWorkedOut.portfolio.notItemised'),
        NO_VALUE,
        NO_VALUE,
        reporting.format(rest),
      ],
    });
  }
  return (
    <details>
      <summary className="cursor-pointer">
        {t('howWorkedOut.portfolio.holdingsIn', {
          account: accountName(account),
          value: reporting.format(value),
        })}
      </summary>
      <WorkingTable
        caption={accountName(account)}
        columns={[
          t('howWorkedOut.portfolio.holding'),
          t('howWorkedOut.portfolio.units'),
          t('howWorkedOut.portfolio.priceDate'),
          t('howWorkedOut.portfolio.value'),
        ]}
        rows={rows}
      />
    </details>
  );
}

/**
 * The working behind the Dashboard's total value (#12098): the accounts
 * `computePortfolioTotals` added up, and the priced holdings inside each.
 */
export default function PortfolioTotalWorking({
  totals,
  reporting,
}: {
  totals: PortfolioTotals;
  reporting: ReportingCurrency;
}) {
  const { t } = useTranslation();
  const { accounts } = totals;
  const steps = [
    t('howWorkedOut.portfolio.stepPrice'),
    t('howWorkedOut.portfolio.stepAccount'),
    t('howWorkedOut.portfolio.stepTotal'),
    ...(reporting.status === 'converted'
      ? [
          t('howWorkedOut.portfolio.stepConverted', {
            currency: reporting.currency,
          }),
        ]
      : []),
  ];
  const owners = [...new Set(accounts.map((a) => a.owner).filter(Boolean))];
  return (
    <>
      <WorkingSteps steps={steps} />
      <WorkingTable
        caption={t('howWorkedOut.portfolio.accounts')}
        columns={[
          t('howWorkedOut.portfolio.account'),
          t('howWorkedOut.portfolio.updated'),
          t('howWorkedOut.portfolio.value'),
        ]}
        rows={accounts.map((account, index) => ({
          key: `${account.owner}-${account.account_type}-${index}`,
          cells: [
            <AccountLink owner={account.owner} account={account.account_type}>
              {accountName(account)}
            </AccountLink>,
            account.last_updated ?? NO_VALUE,
            reporting.format(account.value_estimate_gbp ?? 0),
          ],
        }))}
        footer={[
          t('portfolioSummary.totalValue'),
          '',
          reporting.format(totals.totalValue),
        ]}
      />
      {accounts.map((account, index) => (
        <AccountHoldings
          key={`${account.owner}-${account.account_type}-${index}`}
          account={account}
          reporting={reporting}
        />
      ))}
      <WorkingSources
        links={owners.map((owner) => ({
          to: `/accounts?${new URLSearchParams({ owner: owner as string })}`,
          label: t('howWorkedOut.editAccounts', { name: owner }),
        }))}
      />
    </>
  );
}
