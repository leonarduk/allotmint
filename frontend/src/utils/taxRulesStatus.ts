import { periodLabel } from '../lib/dividends';
import { TAX_RULES_LAST_DAY } from './taxRules.generated';

/**
 * The tax year `today` falls in when it is later than the rules table's, else
 * null. `today` is read as the viewer's own calendar day.
 */
export function taxYearAfterRules(today = new Date()): string | null {
  const day = new Date(
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  );
  return day.toISOString().slice(0, 10) > TAX_RULES_LAST_DAY
    ? periodLabel(day, 'taxYear')
    : null;
}
