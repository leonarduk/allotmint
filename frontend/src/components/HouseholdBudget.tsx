import { useTranslation } from 'react-i18next';
import { usePensionNumberFields } from '../hooks/usePensionNumberFields';
import { monthlyExpenses, type Budget } from '../utils/expenses';
import BudgetCsvTransfer from './BudgetCsvTransfer';
import ExpenseItems from './ExpenseItems';

type Props = {
  /** Names the people sharing it; half-typed input resets when it changes. */
  householdKey: string;
  settings: Budget;
  update: (patch: Budget) => void;
  /** True until everyone's saved settings have arrived. */
  loading: boolean;
};

/** What the household spends now, as one figure or as line items. */
export default function HouseholdBudget({
  householdKey,
  settings,
  update,
  loading,
}: Props) {
  const { t } = useTranslation();
  const fields = usePensionNumberFields(householdKey, settings, update);
  const itemised = Boolean(settings.expense_items?.length);
  const missingBudget = !loading && monthlyExpenses(settings) === undefined;

  return (
    <fieldset className="space-y-4 rounded-2xl border border-[var(--surface-card-border)] p-4">
      <legend className="px-1 text-sm font-semibold text-[var(--surface-card-color)]">
        {t('pensionForecast.budget.heading')}
      </legend>
      <div className="space-y-2">
        <label
          className="block text-sm font-medium text-[var(--surface-muted-color)]"
          htmlFor="household-expenses"
        >
          {t('pensionForecast.budget.total')}
        </label>
        <input
          id="household-expenses"
          type="number"
          min={0}
          className="w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]"
          // With line items the box shows their total instead.
          readOnly={itemised}
          disabled={loading}
          value={
            itemised
              ? String(monthlyExpenses(settings))
              : fields.text('current_expenses_monthly', undefined)
          }
          onChange={(event) =>
            fields.onInput('current_expenses_monthly', event.target.value)
          }
        />
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.budget.helper')}
        </p>
        {/* A line can stop in a chosen year, so a mortgage does not go on
            paying until the plan ends (#11569). */}
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.budget.endYearHelper')}
        </p>
        {/* Anything left out is money the plan assumes is saved, so the page
            has to say so rather than let the balance look complete (#11569). */}
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.budget.unlistedHelper')}
        </p>
        {missingBudget && (
          <p
            role="alert"
            className="rounded-2xl border border-yellow-300 bg-yellow-50 px-3 py-2 text-sm text-yellow-900"
          >
            {t('pensionForecast.budget.missingWarning')}
          </p>
        )}
      </div>
      {/* Keyed so a half-typed line never carries over to another household. */}
      <ExpenseItems
        key={householdKey}
        settings={settings}
        update={update}
        loading={loading}
      />
      <BudgetCsvTransfer
        budget={settings}
        name={householdKey.split('+').filter(Boolean).join('-')}
        update={update}
        disabled={loading}
      />
    </fieldset>
  );
}
