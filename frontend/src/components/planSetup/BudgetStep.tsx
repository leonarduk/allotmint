import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  saveSettingsPatch,
  type SetupRecord,
} from '../../hooks/useSetupRecord';
import { formatPlanMoney } from '../../lib/savingsVerdictText';
import {
  householdBudget,
  monthlyExpenses,
  retirementMonthlySpending,
  type Budget,
} from '../../utils/expenses';
import { DEFAULT_MONTHLY_SPENDING } from '../../utils/pensionDefaults';
import HouseholdBudget from '../HouseholdBudget';
import {
  SETUP_INPUT_CLASS,
  SETUP_LABEL_CLASS,
  SetupStepFrame,
  type StepNav,
} from './SetupStepFrame';
import { isAmountText } from './validation';

function Recorded({
  record,
  partnerName,
}: {
  record: SetupRecord;
  partnerName: string;
}) {
  const { t } = useTranslation();
  const budget = householdBudget(record.settings, record.partnerSettings);
  const now = monthlyExpenses(budget);
  const lines = budget.expense_items?.length ?? 0;
  const saved = record.settings.monthly_spending;
  return (
    <>
      <p>
        {now === undefined
          ? t('planSetup.budget.noSpending')
          : lines > 0
            ? t('planSetup.budget.spendingLines', {
                amount: formatPlanMoney(now),
                count: lines,
              })
            : t('planSetup.budget.spending', { amount: formatPlanMoney(now) })}
      </p>
      {partnerName && (
        <p>{t('planSetup.budget.shared', { name: partnerName })}</p>
      )}
      <p>
        {lines > 0
          ? t('planSetup.budget.retirementFromLines')
          : saved !== undefined
            ? t('planSetup.budget.retirement', {
                amount: formatPlanMoney(saved),
              })
            : t('planSetup.budget.noRetirement', {
                amount: formatPlanMoney(
                  retirementMonthlySpending(budget, undefined)
                ),
              })}
      </p>
    </>
  );
}

const spendingProblem = (
  t: ReturnType<typeof useTranslation>['t'],
  text: string
) => (isAmountText(text) ? null : t('planSetup.budget.badAmount'));

/**
 * Step 4: what the household spends now and in retirement. The budget is the
 * household's, so with a partner it is saved on both, as Pension Forecast does.
 */
export function BudgetStep({
  record,
  partnerName,
  readOnly,
  nav,
}: {
  record: SetupRecord;
  partnerName: string;
  readOnly: boolean;
  nav: StepNav;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Budget>(() =>
    householdBudget(record.settings, record.partnerSettings)
  );
  const [retirementText, setRetirementText] = useState(
    record.settings.monthly_spending?.toString() ?? ''
  );
  const itemised = Boolean(draft.expense_items?.length);
  const confirm = async () => {
    const budget: Budget = {
      current_expenses_monthly: draft.current_expenses_monthly,
      expense_items: draft.expense_items?.length
        ? draft.expense_items
        : undefined,
    };
    const retirement =
      retirementText === '' ? undefined : Number(retirementText);
    await saveSettingsPatch(record.owner, {
      ...budget,
      // Budget lines set retirement spending, so a saved figure is left alone.
      monthly_spending: itemised
        ? record.settings.monthly_spending
        : retirement,
    });
    if (record.partner) await saveSettingsPatch(record.partner, budget);
  };
  return (
    <SetupStepFrame
      step="budget"
      nav={nav}
      recorded={<Recorded record={record} partnerName={partnerName} />}
      readOnly={readOnly}
      invalid={itemised ? null : spendingProblem(t, retirementText)}
      onConfirm={confirm}
    >
      <HouseholdBudget
        householdKey={`setup:${record.owner}+${record.partner}`}
        settings={draft}
        update={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        loading={false}
      />
      {itemised ? (
        <p className="text-sm">{t('planSetup.budget.retirementFromLines')}</p>
      ) : (
        <div className="space-y-1">
          <label
            className={SETUP_LABEL_CLASS}
            htmlFor="setup-retirement-spending"
          >
            {t('planSetup.budget.retirementLabel')}
          </label>
          <input
            id="setup-retirement-spending"
            type="number"
            min={0}
            className={SETUP_INPUT_CLASS}
            value={retirementText}
            onChange={(e) => setRetirementText(e.target.value.trim())}
            aria-describedby="setup-retirement-spending-help"
          />
          <p
            id="setup-retirement-spending-help"
            className="text-xs text-[var(--surface-muted-color)]"
          >
            {t('planSetup.budget.retirementHelp', {
              amount: formatPlanMoney(DEFAULT_MONTHLY_SPENDING),
            })}
          </p>
        </div>
      )}
    </SetupStepFrame>
  );
}
