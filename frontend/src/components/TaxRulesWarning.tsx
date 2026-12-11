import { useTranslation } from 'react-i18next';
import { TAX_RULES_TAX_YEAR } from '../utils/taxRules.generated';
import { taxYearAfterRules } from '../utils/taxRulesStatus';

/** Says so when today is in a later tax year than the rules the figures use. */
export default function TaxRulesWarning() {
  const { t } = useTranslation();
  const currentYear = taxYearAfterRules();
  if (currentYear === null) return null;
  return (
    <p
      role="note"
      data-testid="tax-rules-warning"
      className="rounded border border-amber-500 p-3 text-sm text-amber-700 dark:text-amber-300"
    >
      {t('taxRules.outOfDate', { rulesYear: TAX_RULES_TAX_YEAR, currentYear })}
    </p>
  );
}
