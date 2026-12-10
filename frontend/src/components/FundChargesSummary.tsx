import { useTranslation } from 'react-i18next';
import { Receipt } from 'lucide-react';
import { percent } from '../lib/money';
import type { FundChargeTotals } from '../lib/fundCharges';
import type { AllInCostPart } from '../types';
import { useReportingCurrency } from '../hooks/useReportingCurrency';
import { AccountLink } from './AccountLink';

type Props = {
  charges: FundChargeTotals;
  /** All-in annual cost for the shown scope (#10482); omitted while loading or unavailable. */
  allInCost?: AllInCostPart | null;
  /** Per-account rows of the same all-in cost, listed when there is more than one. */
  allInAccounts?: AllInCostPart[];
  /** Period the fees paid cover (#11690); shown beside the figure. */
  window?: { start: string; end: string };
  /** Owner/account the figures cover; empty means every owner. */
  scope?: string;
  /** The owner shown, for rows that name an account but no owner. */
  owner?: string;
};

const labelStyle = { fontSize: '0.9rem', color: 'var(--summary-card-label)' };
const valueStyle = { fontSize: '1.2rem', fontWeight: 'bold' } as const;
const noteStyle = { fontSize: '0.8rem', color: 'var(--summary-card-label)' };

/**
 * All fees paid: trade fees (dealing plus the stamp duty and FX charges split
 * out of them, #10493) and account charges. Each trade fee is counted once.
 */
function feesPaid(part: AllInCostPart): number {
  return (
    part.dealing_fees_gbp +
    (part.stamp_duty_gbp ?? 0) +
    (part.fx_charges_gbp ?? 0) +
    part.account_charges_gbp
  );
}

/**
 * True when no part of the cost is known: every holding lacks a charge and no
 * fees were paid. ``known_cost_gbp`` is then 0 only because nothing was
 * counted, so it is shown as unknown rather than as GBP 0 (#10482).
 */
function nothingKnown(part: AllInCostPart): boolean {
  return part.fund_charges_gbp === null && feesPaid(part) === 0;
}

function CostFigure({ part }: { part: AllInCostPart }) {
  const { t } = useTranslation();
  const reporting = useReportingCurrency();
  if (nothingKnown(part)) return <>{t('fundCharges.unknown')}</>;
  const caveats: string[] = [];
  if (part.fund_charges_gbp === null) {
    caveats.push(t('fundCharges.feesPaidOnly'));
    // Even the fees are short when some trades recorded none (#11947).
    if (part.trades_without_fee_data > 0)
      caveats.push(t('fundCharges.partial'));
  } else if (!part.complete) {
    caveats.push(t('fundCharges.partial'));
  }
  return (
    <>
      {reporting.format(part.known_cost_gbp)}
      {part.known_cost_pct !== null && ` (${percent(part.known_cost_pct)})`}
      {caveats.length > 0 && ` - ${caveats.join(', ')}`}
    </>
  );
}

function AllInCostBlock({
  part,
  accounts,
  window,
  scope,
  owner,
}: {
  part: AllInCostPart;
  accounts: AllInCostPart[];
  window?: { start: string; end: string };
  scope?: string;
  owner?: string;
}) {
  const { t } = useTranslation();
  const reporting = useReportingCurrency();
  const fees = feesPaid(part);
  const stampDuty = part.stamp_duty_gbp ?? 0;
  const fxCharges = part.fx_charges_gbp ?? 0;
  const missing: string[] = [];
  if (part.unknown_count > 0)
    missing.push(
      t('fundCharges.allInUnknownValue', {
        value: reporting.format(part.unknown_value_gbp),
        holdings: part.unknown_count,
      })
    );
  if (part.trades_without_fee_data > 0)
    missing.push(
      t('fundCharges.allInUnknownTrades', {
        count: part.trades_without_fee_data,
        trades: part.trades_without_fee_data,
      })
    );

  return (
    <div data-testid="fund-charges-all-in">
      <div style={labelStyle}>{t('fundCharges.allInCost')}</div>
      <div style={valueStyle} data-testid="fund-charges-all-in-value">
        <CostFigure part={part} />
      </div>
      <div style={noteStyle}>
        {part.fund_charges_gbp === null
          ? t('fundCharges.allInBreakdownUnknownFunds', {
              fees: reporting.format(fees),
            })
          : t('fundCharges.allInBreakdown', {
              funds: reporting.format(part.fund_charges_gbp),
              fees: reporting.format(fees),
            })}
      </div>
      <div style={noteStyle} data-testid="fund-charges-all-in-scope">
        {t('fundCharges.allInScope', {
          scope: scope || t('fundCharges.allOwners'),
          period: window
            ? t('fundCharges.allInPeriod', {
                from: window.start,
                to: window.end,
              })
            : t('fundCharges.allInPeriodDefault'),
        })}
      </div>
      {(stampDuty > 0 || fxCharges > 0) && (
        <div style={noteStyle} data-testid="fund-charges-all-in-fees-split">
          {t('fundCharges.allInFeesSplit', {
            dealing: reporting.format(part.dealing_fees_gbp),
            stampDuty: reporting.format(stampDuty),
            fx: reporting.format(fxCharges),
            account: reporting.format(part.account_charges_gbp),
          })}
        </div>
      )}
      {missing.length > 0 && (
        <div style={noteStyle} data-testid="fund-charges-all-in-unknown">
          {t('fundCharges.allInNotIncluded', { items: missing.join('; ') })}
        </div>
      )}
      {accounts.length > 1 && (
        <details style={noteStyle}>
          <summary>{t('fundCharges.perAccount')}</summary>
          <ul data-testid="fund-charges-all-in-accounts">
            {accounts.map((row) => (
              <li key={`${row.owner ?? ''}:${row.account ?? ''}`}>
                {row.owner && `${row.owner} `}
                <AccountLink owner={row.owner || owner} account={row.account}>
                  {row.account}
                </AccountLink>
                :{' '}
                <CostFigure part={row} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Weighted fund ongoing charge, estimated annual cost (#7834) and all-in cost (#10482). */
export function FundChargesSummary({
  charges,
  allInCost,
  allInAccounts = [],
  window,
  scope,
  owner,
}: Props) {
  const { t } = useTranslation();
  const reporting = useReportingCurrency();
  const { weightedChargePct, annualCostGbp, holdingCount, unknownCount } =
    charges;
  if (holdingCount === 0) return null;

  const unknown = t('fundCharges.unknown');
  const note =
    unknownCount > 0
      ? t('fundCharges.excludesUnknown', {
          unknown: unknownCount,
          total: holdingCount,
        })
      : undefined;

  return (
    <div
      className="flex-wrap-row"
      data-testid="fund-charges-summary"
      style={{
        gap: '2rem',
        marginBottom: '1rem',
        padding: '0.75rem 1rem',
        backgroundColor: 'var(--summary-card-bg)',
        border: '1px solid var(--summary-card-border)',
        borderRadius: '6px',
        alignItems: 'center',
      }}
    >
      <Receipt size={16} />
      <div>
        <div style={labelStyle}>{t('fundCharges.weightedCharge')}</div>
        <div style={valueStyle} data-testid="fund-charges-weighted">
          {weightedChargePct === null ? unknown : percent(weightedChargePct)}
        </div>
      </div>
      <div>
        <div style={labelStyle}>{t('fundCharges.annualCost')}</div>
        <div style={valueStyle} data-testid="fund-charges-annual">
          {annualCostGbp === null ? unknown : reporting.format(annualCostGbp)}
        </div>
      </div>
      {note && <div style={noteStyle}>{note}</div>}
      {unknownCount > 0 && (
        <div style={noteStyle} data-testid="fund-charges-unknown-reason">
          {t('fundCharges.unknownReason')}
        </div>
      )}
      {allInCost && (
        <AllInCostBlock
          part={allInCost}
          accounts={allInAccounts}
          window={window}
          scope={scope}
          owner={owner}
        />
      )}
    </div>
  );
}

export default FundChargesSummary;
