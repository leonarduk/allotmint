import { useTranslation } from 'react-i18next';
import type { SetupRecord } from '../../hooks/useSetupRecord';
import type { OwnerSummary } from '../../types';
import type { SetupStepId } from '../../utils/setupGaps';
import { AccountsStep } from './AccountsStep';
import { AgesStep } from './AgesStep';
import { BudgetStep } from './BudgetStep';
import { PartnerStep } from './PartnerStep';
import { PensionsStep } from './PensionsStep';
import type { StepNav } from './SetupStepFrame';
import { ownerDisplayName as ownerLabel } from '../../utils/owners';
import { YouStep } from './YouStep';

type Props = {
  step: SetupStepId;
  you: string;
  owners: OwnerSummary[];
  /** What is recorded for `you`; null while it loads. */
  record: SetupRecord | null;
  loadError: string | null;
  readOnly: boolean;
  nav: StepNav;
  /** Step 1 chose who is being set up. */
  onChoose: (owner: string) => void;
};

/** The step being shown, once what it needs has loaded. */
export function SetupStepView(props: Props) {
  const { step, you, owners, record, loadError, readOnly, nav } = props;
  const { t } = useTranslation();
  if (step === 'you' || !you) {
    return (
      <YouStep
        key={you}
        owners={owners}
        you={you}
        onChoose={props.onChoose}
        nav={nav}
      />
    );
  }
  if (step === 'accounts')
    return <AccountsStep owners={owners} you={you} nav={nav} />;
  if (loadError) {
    return (
      <p role="alert">{t('planSetup.loadFailed', { error: loadError })}</p>
    );
  }
  if (!record) return <p>{t('planSetup.loading')}</p>;
  // Keyed on the record, so the inputs start from what was just saved.
  const key = `${step}:${JSON.stringify(record)}`;
  switch (step) {
    case 'ages':
      return (
        <AgesStep key={key} record={record} readOnly={readOnly} nav={nav} />
      );
    case 'budget':
      return (
        <BudgetStep
          key={key}
          record={record}
          readOnly={readOnly}
          nav={nav}
          partnerName={record.partner ? ownerLabel(owners, record.partner) : ''}
        />
      );
    case 'pensions':
      return (
        <PensionsStep
          key={key}
          record={record}
          readOnly={readOnly}
          nav={nav}
          name={ownerLabel(owners, record.owner)}
        />
      );
    case 'partner':
      return (
        <PartnerStep
          key={key}
          record={record}
          owners={owners}
          readOnly={readOnly}
          nav={nav}
        />
      );
  }
}
