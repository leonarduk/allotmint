import { useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { getOwners } from '../api';
import { useAuth } from '../AuthContext';
import { RouteContext } from '../RouteContext';
import {
  SetupFinish,
  type StepOutcomes,
} from '../components/planSetup/SetupFinish';
import type {
  StepNav,
  StepOutcome,
} from '../components/planSetup/SetupStepFrame';
import { SetupStepView } from '../components/planSetup/SetupStepView';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { useSetupRecord } from '../hooks/useSetupRecord';
import type { OwnerSummary } from '../types';
import { sanitizeOwners } from '../utils/owners';
import {
  SETUP_STEPS,
  setupPlace,
  type SetupPlace as Place,
  type SetupStepId,
} from '../utils/setupGaps';

type OwnerList = {
  /** Null until the list arrives; empty if it could not load. */
  owners: OwnerSummary[] | null;
  /** Why the list could not load; null when it did. */
  error: string | null;
};

function useOwnerList(): OwnerList {
  const [list, setList] = useState<OwnerList>({ owners: null, error: null });
  useEffect(() => {
    let current = true;
    getOwners().then(
      (owners) =>
        current && setList({ owners: sanitizeOwners(owners), error: null }),
      (ex: unknown) => {
        console.warn('Plan setup: household users could not load', ex);
        const error = ex instanceof Error ? ex.message : String(ex);
        if (current) setList({ owners: [], error });
      }
    );
    return () => {
      current = false;
    };
  }, []);
  return list;
}

/**
 * Nobody is recorded, so no step has anyone to record facts about: say so,
 * and where people are added, instead of steps that cannot be completed.
 */
function NoOneToSetUp({ error }: { error: string | null }) {
  const { t } = useTranslation();
  if (error) {
    return <p role="alert">{t('planSetup.loadFailed', { error })}</p>;
  }
  return (
    <section
      data-testid="setup-no-users"
      className="space-y-2 rounded-2xl border border-[var(--surface-card-border)] p-4 text-sm"
    >
      <p>{t('planSetup.you.noUsers')}</p>
      <p>{t('planSetup.you.needsUser')}</p>
      <p>
        {t('planSetup.you.addUsers')}{' '}
        <Link to="/accounts" className="font-semibold underline">
          {t('planSetup.links.accounts')}
        </Link>
      </p>
    </section>
  );
}

function Progress({
  place,
  outcomes,
  onGoTo,
}: {
  place: Place;
  outcomes: StepOutcomes;
  onGoTo: (step: Place) => void;
}) {
  const { t } = useTranslation();
  const places: Place[] = [...SETUP_STEPS, 'done'];
  return (
    <nav aria-label={t('planSetup.progressLabel')}>
      <ol className="flex flex-wrap gap-2 text-xs">
        {places.map((step, index) => (
          <li key={step}>
            <button
              type="button"
              onClick={() => onGoTo(step)}
              aria-current={place === step ? 'step' : undefined}
              className={`rounded-full border border-[var(--surface-card-border)] px-3 py-1 ${place === step ? 'bg-blue-600 text-white' : ''}`}
            >
              {index + 1}.{' '}
              {t(
                step === 'done'
                  ? 'planSetup.finish.short'
                  : `planSetup.steps.${step}.title`
              )}
              {step !== 'done' &&
                outcomes[step] &&
                ` (${t(`planSetup.outcome.${outcomes[step]}`)})`}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/**
 * Where the setup is and how to move: the step comes from `?step=` and the
 * person from `?owner=`. How each step was left is kept per person for this
 * visit only; what is missing always comes from the saved data.
 */
function useSetupPlace(you: string, reload: () => void) {
  const [params, setParams] = useSearchParams();
  const place = setupPlace(params.get('step'));
  // A Map, as the person comes from the address and is never a property name.
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, StepOutcomes>>(
    () => new Map()
  );
  const go = (next: Place, owner = you) => setParams({ owner, step: next });
  const leave = (step: SetupStepId, owner: string, outcome: StepOutcome) => {
    setOutcomes((all) =>
      new Map(all).set(owner, { ...all.get(owner), [step]: outcome })
    );
    if (outcome === 'done') reload();
    go(SETUP_STEPS[SETUP_STEPS.indexOf(step) + 1] ?? 'done', owner);
  };
  const index =
    place === 'done' ? SETUP_STEPS.length : SETUP_STEPS.indexOf(place);
  const nav = (step: SetupStepId): StepNav => ({
    number: index + 1,
    total: SETUP_STEPS.length,
    onDone: (outcome) => leave(step, you, outcome),
    onBack: index > 0 ? () => go(SETUP_STEPS[index - 1]) : undefined,
  });
  return { place, outcomes: outcomes.get(you) ?? {}, go, leave, nav };
}

/**
 * Guided setup (#12078): the inputs the retirement answer depends on, one
 * step at a time, ending on the plan status. Every step can be skipped and
 * saves nothing until confirmed. Information only: it asks for facts.
 */
export default function PlanSetup() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const { owners, error: ownersError } = useOwnerList();
  const selectedOwner = useContext(RouteContext)?.selectedOwner;
  const you = useDefaultOwner(
    owners ?? [],
    params.get('owner') ?? selectedOwner
  );
  const { record, error, reload } = useSetupRecord(you, owners);
  const { demoReadOnly } = useAuth();
  const { place, outcomes: mine, go, leave, nav } = useSetupPlace(you, reload);
  return (
    <div className="container mx-auto max-w-3xl space-y-6 p-4">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold md:text-3xl">
          {t('planSetup.title')}
        </h1>
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t('planSetup.intro')}
        </p>
      </header>
      {owners === null ? (
        <p>{t('planSetup.loading')}</p>
      ) : owners.length === 0 ? (
        <NoOneToSetUp error={ownersError} />
      ) : (
        <>
          <Progress place={place} outcomes={mine} onGoTo={(step) => go(step)} />
          {place === 'done' && you ? (
            <SetupFinish
              you={you}
              owners={owners}
              outcomes={mine}
              onGoTo={(step) => go(step)}
            />
          ) : (
            <SetupStepView
              step={place === 'done' ? 'you' : place}
              you={you}
              owners={owners}
              record={record}
              loadError={error}
              readOnly={demoReadOnly}
              nav={nav(place === 'done' ? 'you' : place)}
              onChoose={(owner) => leave('you', owner, 'done')}
            />
          )}
        </>
      )}
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('planSetup.infoOnly')}
      </p>
    </div>
  );
}
