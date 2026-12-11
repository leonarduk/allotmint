import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { PlanGap } from '../../hooks/usePlanGaps';
import { useSavedPlanStatus } from '../../hooks/useSavedPlanStatus';
import type { OwnerSummary } from '../../types';
import { SETUP_STEPS, stepGaps, type SetupStepId } from '../../utils/setupGaps';
import { PlanStatusView } from '../PlanStatusCard';
import type { StepOutcome } from './SetupStepFrame';

export type StepOutcomes = Partial<Record<SetupStepId, StepOutcome>>;

/**
 * Each step, how it was left, and whether its input is still missing. The
 * missing ones come from the plan status's own gap list, so the two agree.
 */
function StepSummary({
  you,
  gaps,
  outcomes,
  onGoTo,
}: {
  you: string;
  gaps: PlanGap[] | null;
  outcomes: StepOutcomes;
  onGoTo: (step: SetupStepId) => void;
}) {
  const { t } = useTranslation();
  return (
    <ol className="space-y-2" data-testid="setup-summary">
      {SETUP_STEPS.map((step, index) => {
        const missing = gaps ? stepGaps(gaps, step, you).length > 0 : false;
        const outcome = outcomes[step] ?? 'notVisited';
        return (
          <li
            key={step}
            data-step={step}
            data-missing={missing}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
          >
            <span className="font-medium">
              {index + 1}. {t(`planSetup.steps.${step}.title`)}
            </span>
            <span>{t(`planSetup.outcome.${outcome}`)}</span>
            {missing && (
              <span className="font-semibold">
                {t('planSetup.finish.stillMissing')}
              </span>
            )}
            {(missing || outcome !== 'done') && (
              <button
                type="button"
                className="underline"
                onClick={() => onGoTo(step)}
              >
                {t('planSetup.finish.openStep', {
                  step: t(`planSetup.steps.${step}.title`),
                })}
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The end of the guided setup (#12078): the plan status (#12071) for the person
 * set up, with whatever is still missing listed, and how each step was left.
 */
export function SetupFinish({
  you,
  owners,
  outcomes,
  onGoTo,
}: {
  you: string;
  owners: OwnerSummary[];
  outcomes: StepOutcomes;
  onGoTo: (step: SetupStepId) => void;
}) {
  const { t } = useTranslation();
  const { state, gaps } = useSavedPlanStatus(you, owners);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  return (
    <section
      aria-labelledby="setup-finish-heading"
      data-testid="setup-finish"
      className="space-y-4"
    >
      <h2
        id="setup-finish-heading"
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold"
      >
        {t('planSetup.finish.title')}
      </h2>
      <p className="text-sm">{t('planSetup.finish.intro')}</p>
      <StepSummary you={you} gaps={gaps} outcomes={outcomes} onGoTo={onGoTo} />
      {/* The card links on to Pension Forecast itself. */}
      <PlanStatusView state={state} gaps={gaps} where="setup" />
    </section>
  );
}
