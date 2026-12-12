import { useTranslation } from 'react-i18next';
import { money, percent } from '../lib/money';
import tableStyles from '../styles/table.module.css';
import type {
  TariffReplay,
  TariffSource,
  TradingCostPlatform,
  TradingCostReport,
  TradingCostTotals,
} from '../tradingCostTypes';
import { AccountLink } from './AccountLink';
import ExportCsvButton from './ExportCsvButton';
import { withNode } from '../utils/accountSentences';

type Props = { report: TradingCostReport };

/** GBP, with a missing figure spelled out so it can never read as zero. */
function useAmount() {
  const { t } = useTranslation();
  return (value: number | null) =>
    value === null ? t('tradingCosts.unknown') : money(value, 'GBP');
}

function useCostPct() {
  const { t } = useTranslation();
  return (value: number | null) =>
    value === null ? t('tradingCosts.unknown') : percent(value, 2);
}

function Table({
  headings,
  children,
}: {
  headings: string[];
  children: React.ReactNode;
}) {
  return (
    <div className={tableStyles.scrollContainer}>
      <table className={tableStyles.table}>
        <thead>
          <tr>
            {headings.map((heading) => (
              <th
                key={heading}
                scope="col"
                style={{ textAlign: 'left', padding: '0.25rem 0.5rem' }}
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Row({ cells }: { cells: React.ReactNode[] }) {
  return (
    <tr>
      {cells.map((cell, index) => (
        <td
          key={index}
          style={{ padding: '0.25rem 0.5rem', verticalAlign: 'top' }}
        >
          {cell}
        </td>
      ))}
    </tr>
  );
}

export function CoverageSection({ report }: Props) {
  const { t } = useTranslation();
  const { totals } = report;
  const counts: [string, number][] = [
    ['trades', totals.trades],
    ['withoutFees', totals.trades_without_fees],
    ['withoutBreakdown', totals.trades_without_breakdown],
    ['withoutConsideration', totals.trades_without_consideration],
    ['unfitBreakdown', totals.trades_with_unfit_breakdown],
    ['bookkeeping', report.bookkeeping_rows_excluded],
  ];
  return (
    <section aria-labelledby="trading-costs-coverage">
      <h3 id="trading-costs-coverage">{t('tradingCosts.coverage.title')}</h3>
      <p>{t('tradingCosts.coverage.scope')}</p>
      <ul>
        {counts.map(([key, count]) => (
          <li key={key}>
            {t(`tradingCosts.coverage.${key}`)}: {count}
          </li>
        ))}
        {report.excluded_accounts.map((account) => (
          <li key={account.account}>
            {withNode(
              (name) =>
                t('tradingCosts.coverage.excludedAccount', {
                  account: name,
                  currency: account.currency,
                }),
              <AccountLink
                owner={account.owner ?? report.owner}
                account={account.account}
              >
                {account.account_label}
              </AccountLink>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TotalsSection({ report }: Props) {
  const { t } = useTranslation();
  const amount = useAmount();
  const costPct = useCostPct();
  const headings = [
    'period',
    'trades',
    'withoutFees',
    'dealing',
    'stampDuty',
    'fx',
    'total',
    'costPct',
  ].map((key) => t(`tradingCosts.columns.${key}`));
  const figures = (row: TradingCostTotals) => [
    row.trades,
    row.trades_without_fees,
    amount(row.dealing_gbp),
    amount(row.stamp_duty_gbp),
    amount(row.fx_charge_gbp),
    amount(row.total_gbp),
    costPct(row.cost_pct),
  ];
  const cells = (label: React.ReactNode, row: TradingCostTotals) => [
    label,
    ...figures(row),
  ];
  const csvRows = [
    ...report.by_year.map((row) => [row.year, ...figures(row)]),
    ...report.by_account.map((row) => [row.account_label, ...figures(row)]),
    [t('tradingCosts.totals.all'), ...figures(report.totals)],
  ];
  return (
    <section aria-labelledby="trading-costs-totals">
      <h3 id="trading-costs-totals">{t('tradingCosts.totals.title')}</h3>
      <p>{t('tradingCosts.totals.note')}</p>
      <p>
        <strong>{t('tradingCosts.spread')}</strong>
      </p>
      <ExportCsvButton
        filename="trading-costs-totals"
        label={t('tradingCosts.totals.title')}
        headers={headings}
        rows={csvRows}
      />
      <Table headings={headings}>
        {report.by_year.map((row) => (
          <Row key={row.year} cells={cells(row.year, row)} />
        ))}
        {report.by_account.map((row) => (
          <Row
            key={row.account}
            cells={cells(
              <AccountLink
                owner={row.owner ?? report.owner}
                account={row.account_id ?? row.account}
              >
                {row.account_label}
              </AccountLink>,
              row
            )}
          />
        ))}
        <Row cells={cells(t('tradingCosts.totals.all'), report.totals)} />
      </Table>
      {report.account_charges_by_year.length > 0 && (
        <p>
          {t('tradingCosts.totals.accountCharges')}{' '}
          {report.account_charges_by_year
            .map((row) => `${row.year}: ${amount(row.account_charges_gbp)}`)
            .join('; ')}
        </p>
      )}
    </section>
  );
}

/** The pages the figures beside it came from, with the date each was read. */
function UsedSources({
  ids,
  sources,
}: {
  ids: string[];
  sources: TariffSource[];
}) {
  const { t } = useTranslation();
  return (
    <>
      {sources
        .filter((source) => ids.includes(source.id))
        .map((source) => (
          <div key={source.id}>
            <a href={source.source_url} target="_blank" rel="noreferrer">
              {t('tradingCosts.platforms.sourceFrom', {
                accounts: source.account_types.join('/'),
                from: source.effective_from,
              })}
            </a>{' '}
            {t('tradingCosts.platforms.asOf', { date: source.as_of })}
            {source.stale && (
              <strong> {t('tradingCosts.platforms.stale')}</strong>
            )}
          </div>
        ))}
    </>
  );
}

function ReplayCell({
  replay,
  sources,
}: {
  replay: TariffReplay;
  sources: TariffSource[];
}) {
  const { t } = useTranslation();
  const amount = useAmount();
  return (
    <>
      <div>
        {amount(replay.total_gbp)}{' '}
        {t('tradingCosts.platforms.priced', {
          priced: replay.trades_priced,
          total: replay.trades_total,
        })}
      </div>
      <div>
        {replay.compared_trades > 0
          ? t('tradingCosts.platforms.compared', {
              count: replay.compared_trades,
              replay: amount(replay.compared_replay_gbp),
              recorded: amount(replay.compared_recorded_gbp),
              difference: amount(replay.difference_gbp),
            })
          : t('tradingCosts.platforms.nothingCompared')}
      </div>
      {Object.entries(replay.unpriced).map(([reason, count]) => (
        <div key={reason}>
          {t(`tradingCosts.reasons.${reason}`)}: {count}
        </div>
      ))}
      <UsedSources ids={replay.tariff_ids} sources={sources} />
    </>
  );
}

function SourceItem({ source }: { source: TariffSource }) {
  const { t } = useTranslation();
  return (
    <li>
      <a href={source.source_url} target="_blank" rel="noreferrer">
        {t('tradingCosts.platforms.source')}
      </a>
      {source.supporting_sources.map((url, index) => (
        <span key={url}>
          {' · '}
          <a href={url} target="_blank" rel="noreferrer">
            {t('tradingCosts.platforms.supportingSource', {
              number: index + 1,
            })}
          </a>
        </span>
      ))}
      {' — '}
      {t('tradingCosts.platforms.sourceDetail', {
        accounts: [source.account_types.join('/'), source.plan]
          .filter(Boolean)
          .join(' '),
        from: source.effective_from,
        to: source.effective_to ?? t('tradingCosts.platforms.open'),
        asOf: source.as_of,
        verifiedBy: source.verified_by,
      })}
      {source.stale && <strong> {t('tradingCosts.platforms.stale')}</strong>}
      {source.effective_from_basis && <div>{source.effective_from_basis}</div>}
    </li>
  );
}

function PlatformFeeCell({ platform }: { platform: TradingCostPlatform }) {
  const fee = platform.platform_fee;
  const { t } = useTranslation();
  const amount = useAmount();
  return (
    <>
      <div>{amount(fee.annual_gbp)}</div>
      {fee.reason && <div>{t(`tradingCosts.reasons.${fee.reason}`)}</div>}
      {fee.unknown_holdings.length > 0 && (
        <div>{fee.unknown_holdings.join(', ')}</div>
      )}
      <UsedSources ids={fee.tariff_ids} sources={platform.tariffs} />
    </>
  );
}

export function PlatformSection({ report }: Props) {
  const { t } = useTranslation();
  const headings = ['platform', 'dated', 'current', 'platformFee'].map((key) =>
    t(`tradingCosts.platforms.${key}`)
  );
  return (
    <section aria-labelledby="trading-costs-platforms">
      <h3 id="trading-costs-platforms">{t('tradingCosts.platforms.title')}</h3>
      <p>{t('tradingCosts.platforms.note')}</p>
      <Table headings={headings}>
        {report.platforms.map((p) => (
          <Row
            key={p.platform_id}
            cells={[
              p.platform,
              <ReplayCell replay={p.dated} sources={p.tariffs} />,
              <ReplayCell replay={p.current} sources={p.tariffs} />,
              <PlatformFeeCell platform={p} />,
            ]}
          />
        ))}
      </Table>
      <h4>{t('tradingCosts.platforms.sources')}</h4>
      {report.platforms.map((p) => (
        <details key={p.platform_id}>
          <summary>
            {p.platform}
            {' — '}
            {t('tradingCosts.platforms.asOf', {
              date:
                p.tariffs.map((s) => s.as_of).sort()[0] ??
                t('tradingCosts.unknown'),
            })}
          </summary>
          <ul>
            {p.tariffs.map((source) => (
              <SourceItem key={source.id} source={source} />
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}

export function TradesSection({ report }: Props) {
  const { t } = useTranslation();
  const amount = useAmount();
  const costPct = useCostPct();
  const headings = [
    'date',
    'account',
    'type',
    'instrument',
    'consideration',
    'dealing',
    'stampDuty',
    'fx',
    'total',
    'costPct',
    'ownTariff',
  ].map((key) => t(`tradingCosts.columns.${key}`));
  const unknown = t('tradingCosts.unknown');
  const ownTariff = (trade: TradingCostReport['trades'][number]) =>
    trade.own_tariff.reason
      ? t(`tradingCosts.reasons.${trade.own_tariff.reason}`)
      : t('tradingCosts.trades.ownTariff', {
          expected: amount(trade.own_tariff.expected_gbp),
          difference: amount(trade.own_tariff.difference_gbp),
        });
  const csvRows = report.trades.map((trade) => [
    trade.date ?? unknown,
    trade.account_label,
    trade.type,
    trade.ticker ?? trade.name ?? unknown,
    amount(trade.consideration_gbp),
    amount(trade.dealing_gbp),
    amount(trade.stamp_duty_gbp),
    amount(trade.fx_charge_gbp),
    amount(trade.total_gbp),
    costPct(trade.cost_pct),
    ownTariff(trade),
  ]);
  return (
    <section aria-labelledby="trading-costs-trades">
      <h3 id="trading-costs-trades">{t('tradingCosts.trades.title')}</h3>
      {report.trades.length === 0 ? (
        <p>{t('tradingCosts.trades.none')}</p>
      ) : (
        <>
          <ExportCsvButton
            filename="trading-costs-trades"
            label={t('tradingCosts.trades.title')}
            headers={headings}
            rows={csvRows}
          />
          <Table headings={headings}>
            {report.trades.map((trade, index) => (
              <Row
                key={index}
                cells={[
                  trade.date ?? t('tradingCosts.unknown'),
                  <AccountLink
                    key="account"
                    owner={trade.owner ?? report.owner}
                    account={trade.account}
                  >
                    {trade.account_label}
                  </AccountLink>,
                  trade.type,
                  trade.ticker ?? trade.name ?? t('tradingCosts.unknown'),
                  amount(trade.consideration_gbp),
                  amount(trade.dealing_gbp),
                  amount(trade.stamp_duty_gbp),
                  amount(trade.fx_charge_gbp),
                  amount(trade.total_gbp),
                  costPct(trade.cost_pct),
                  ownTariff(trade),
                ]}
              />
            ))}
          </Table>
        </>
      )}
    </section>
  );
}

export function NotCoveredSection({ report }: Props) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="trading-costs-not-covered">
      <h3 id="trading-costs-not-covered">
        {t('tradingCosts.notCovered.title')}
      </h3>
      <ul>
        {report.not_covered.map((key) => (
          <li key={key}>{t(`tradingCosts.notCovered.${key}`)}</li>
        ))}
      </ul>
    </section>
  );
}
