import { useTranslation } from 'react-i18next';
import { formatPlanMoney } from '../lib/savingsVerdictText';
import type {
  AllowanceInfo,
  AllowanceMap,
  AllowanceTotals,
} from '../utils/allowanceTotals';
import { WorkingSources, WorkingSteps, WorkingTable } from './HowWorkedOut';

const NO_VALUE = '—';

/** The ledger rows behind one allowance's used figure, or why none are listed. */
function CountedRows({ type, info }: { type: string; info: AllowanceInfo }) {
  const { t } = useTranslation();
  const account = type.toUpperCase();
  if (info.manual_override) {
    return <p>{t('howWorkedOut.allowance.manual', { account })}</p>;
  }
  const rows = info.counted_rows;
  if (!rows) {
    return <p>{t('howWorkedOut.allowance.rowsUnavailable', { account })}</p>;
  }
  if (rows.length === 0) {
    return <p>{t('howWorkedOut.allowance.noRows', { account })}</p>;
  }
  const sum = rows.reduce((total, row) => total + row.amount_gbp, 0);
  return (
    <>
      <WorkingTable
        caption={t('howWorkedOut.allowance.rowsCaption', {
          account,
          count: rows.length,
        })}
        columns={[
          t('howWorkedOut.allowance.date'),
          t('howWorkedOut.allowance.ledgerAccount'),
          t('howWorkedOut.allowance.entry'),
          t('howWorkedOut.allowance.description'),
          t('howWorkedOut.allowance.amount'),
        ]}
        textColumns={4}
        rows={rows.map((row, index) => ({
          key: `${row.date}-${index}`,
          cells: [
            row.date,
            row.account,
            t(`howWorkedOut.allowance.kind.${row.kind}`, {
              defaultValue: row.kind,
            }),
            row.comments || NO_VALUE,
            formatPlanMoney(row.amount_gbp),
          ],
        }))}
        footer={[
          t('howWorkedOut.total'),
          '',
          '',
          '',
          formatPlanMoney(sum),
        ]}
      />
      {sum < 0 && info.used === 0 && (
        <p>{t('howWorkedOut.allowance.clamped')}</p>
      )}
    </>
  );
}

/**
 * The working behind "allowance used" on Tax & Cash (#12098): the response the
 * figure was added up from, and the ledger rows the engine counted in it.
 */
export default function AllowanceWorking({
  owner,
  taxYear,
  allowances,
  totals,
}: {
  owner: string;
  taxYear: string;
  allowances: AllowanceMap;
  /** The figure as shown on the page, from `allowanceTotals`. */
  totals: AllowanceTotals;
}) {
  const { t } = useTranslation();
  const entries = Object.entries(allowances);
  return (
    <>
      <WorkingSteps
        steps={[
          t('howWorkedOut.allowance.stepLedger', { year: taxYear }),
          t('howWorkedOut.allowance.stepIsa'),
          t('howWorkedOut.allowance.stepPension'),
          t('howWorkedOut.allowance.stepTotal'),
        ]}
      />
      <WorkingTable
        caption={t('howWorkedOut.allowance.addedUp')}
        columns={[
          t('taxTools.allowances.col.account'),
          t('taxTools.allowances.col.used'),
          t('taxTools.allowances.col.limit'),
        ]}
        rows={entries.map(([type, info]) => ({
          key: type,
          cells: [
            type.toUpperCase(),
            formatPlanMoney(info.used),
            formatPlanMoney(info.limit),
          ],
        }))}
        footer={[
          t('howWorkedOut.total'),
          formatPlanMoney(totals.used),
          formatPlanMoney(totals.limit),
        ]}
      />
      {entries.some(([, info]) => info.limit_assumed) && (
        <p>{t('howWorkedOut.allowance.limitAssumed')}</p>
      )}
      {entries.map(([type, info]) => (
        <CountedRows key={type} type={type} info={info} />
      ))}
      <WorkingSources
        rulesYear={taxYear}
        links={[
          {
            to: `/accounts?${new URLSearchParams({ owner })}`,
            label: t('howWorkedOut.editAccounts', { name: owner }),
          },
        ]}
      />
    </>
  );
}
