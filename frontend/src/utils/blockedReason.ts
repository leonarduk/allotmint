import type { TFunction } from 'i18next';

// allotmint-pro's compliance warnings are worded as things that already
// happened. On a blocked signal they describe a trade nobody has made, so
// each one is restated conditionally (#12017). Recorded warnings elsewhere
// keep their wording.
const APPROVAL = /^Sold (\S+) without approval$/;
const HOLD_PERIOD = /^Sold (\S+) after (\d+) days \(min (\d+)\)$/;
const TRADE_LIMIT = /^(\d+) trades in (\d{4}-\d{2}) \(max (\d+)\)$/;
const CHECK_FAILED = 'compliance check failed';

function conditionalWarning(warning: string, t: TFunction): string {
  const approval = APPROVAL.exec(warning);
  if (approval) {
    return t('trading.blockedReason.approval', {
      ticker: approval[1],
      defaultValue: 'selling {{ticker}} would need approval',
    });
  }
  const hold = HOLD_PERIOD.exec(warning);
  if (hold) {
    return t('trading.blockedReason.holdPeriod', {
      ticker: hold[1],
      days: hold[2],
      min: hold[3],
      defaultValue:
        '{{ticker}} would be sold after {{days}} days (minimum {{min}})',
    });
  }
  const limit = TRADE_LIMIT.exec(warning);
  if (limit) {
    return t('trading.blockedReason.tradeLimit', {
      total: limit[1],
      month: limit[2],
      max: limit[3],
      defaultValue:
        'trades in {{month}} would reach {{total}} (maximum {{max}})',
    });
  }
  if (warning === CHECK_FAILED) {
    return t('trading.blockedReason.checkFailed', {
      defaultValue: 'compliance check could not be run',
    });
  }
  return t('trading.blockedReason.other', {
    warning,
    defaultValue: 'would raise: {{warning}}',
  });
}

/** Describe one ``"owner: warning"`` reason from a blocked signal. */
export function describeBlockedReason(
  reason: string,
  ownerNames: Map<string, string>,
  t: TFunction
): string {
  const separator = reason.indexOf(': ');
  if (separator < 0) return conditionalWarning(reason, t);
  const owner = reason.slice(0, separator);
  const warning = reason.slice(separator + 2);
  return `${ownerNames.get(owner) ?? owner}: ${conditionalWarning(warning, t)}`;
}
