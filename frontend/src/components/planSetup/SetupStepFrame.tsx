import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { SetupStepId } from '../../utils/setupGaps';

/** How a step was left: its inputs saved (or reviewed), or skipped. */
export type StepOutcome = 'done' | 'skipped';

/** Where a step sits in the setup, and how to leave it. */
export type StepNav = {
  number: number;
  total: number;
  onDone: (outcome: StepOutcome) => void;
  onBack?: () => void;
};

export const SETUP_INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';

export const SETUP_LABEL_CLASS =
  'block text-sm font-medium text-[var(--surface-muted-color)]';

const BUTTON_CLASS =
  'rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium disabled:opacity-50';

type Props = {
  step: SetupStepId;
  nav: StepNav;
  /** What is recorded now, before anything in this step is saved. */
  recorded: ReactNode;
  /** The step's inputs; none for a step that only shows what is recorded. */
  children?: ReactNode;
  /** Saves the step's inputs. Nothing is saved until it runs. */
  onConfirm?: () => Promise<void>;
  /** Why the inputs cannot be saved as they are; null when they can. */
  invalid?: string | null;
  readOnly: boolean;
};

/** Saves on submit; leaving the step only once the save went through. */
function useStepSubmit(
  nav: StepNav,
  onConfirm: Props['onConfirm'],
  blocked: boolean
) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onConfirm) return nav.onDone('done');
    if (blocked) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm();
      nav.onDone('done');
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : String(ex));
    } finally {
      // After a save the step has usually closed; React ignores this then.
      setSaving(false);
    }
  };
  return { saving, error, submit };
}

function StepHeading({ step, nav }: { step: SetupStepId; nav: StepNav }) {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Each new step takes focus, so a screen reader starts reading it.
  useEffect(() => headingRef.current?.focus(), [step]);
  return (
    <>
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--surface-muted-color)]">
        {t('planSetup.stepOf', { number: nav.number, total: nav.total })}
      </p>
      <h2
        id="setup-step-heading"
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold"
      >
        {t(`planSetup.steps.${step}.title`)}
      </h2>
      <p className="text-sm">{t(`planSetup.steps.${step}.intro`)}</p>
    </>
  );
}

function Recorded({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <section
      aria-labelledby="setup-recorded-heading"
      data-testid="setup-recorded"
      className="space-y-1 rounded-xl bg-[var(--summary-card-bg)] p-3 text-sm"
    >
      <h3 id="setup-recorded-heading" className="font-semibold">
        {t('planSetup.recordedHeading')}
      </h3>
      {children}
    </section>
  );
}

function StepButtons({
  nav,
  saves,
  saving,
  disabled,
}: {
  nav: StepNav;
  saves: boolean;
  saving: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const submitLabel = saving
    ? t('planSetup.saving')
    : saves
      ? t('planSetup.saveAndContinue')
      : t('planSetup.continue');
  return (
    <div className="flex flex-wrap gap-2">
      {nav.onBack && (
        <button type="button" className={BUTTON_CLASS} onClick={nav.onBack}>
          {t('planSetup.back')}
        </button>
      )}
      <button
        type="submit"
        className={`${BUTTON_CLASS} bg-blue-600 text-white`}
        disabled={disabled}
      >
        {submitLabel}
      </button>
      <button
        type="button"
        className={BUTTON_CLASS}
        onClick={() => nav.onDone('skipped')}
      >
        {t('planSetup.skip')}
      </button>
    </div>
  );
}

/**
 * One step of the guided setup (#12078): what is recorded, the inputs, and
 * Save and continue, Skip or Back. Skipping saves nothing.
 */
export function SetupStepFrame(props: Props) {
  const { step, nav, recorded, children, onConfirm, invalid, readOnly } = props;
  const { t } = useTranslation();
  const saves = Boolean(onConfirm);
  const canSave = saves && !readOnly;
  const blocked = saves && (!canSave || Boolean(invalid));
  const { saving, error, submit } = useStepSubmit(nav, onConfirm, blocked);
  return (
    <form
      onSubmit={submit}
      aria-labelledby="setup-step-heading"
      data-testid={`setup-step-${step}`}
      className="space-y-4 rounded-2xl border border-[var(--surface-card-border)] p-4"
    >
      <StepHeading step={step} nav={nav} />
      <Recorded>{recorded}</Recorded>
      {children}
      {readOnly && saves && (
        <p className="text-sm">{t('planSetup.readOnly')}</p>
      )}
      {invalid && canSave && <p className="text-sm text-red-700">{invalid}</p>}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {t('planSetup.saveFailed', { error })}
        </p>
      )}
      <StepButtons
        nav={nav}
        saves={saves}
        saving={saving}
        disabled={saving || blocked}
      />
    </form>
  );
}
