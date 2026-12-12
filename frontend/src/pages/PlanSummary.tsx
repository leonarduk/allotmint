import { useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { getOwners } from '../api';
import { useConfig } from '../ConfigContext';
import { OwnerSelector } from '../components/OwnerSelector';
import PlanSummarySheet from '../components/PlanSummarySheet';
import { RouteContext } from '../contexts/route';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { usePlanNote } from '../hooks/usePlanNote';
import { useSavedPlan } from '../hooks/useSavedPlan';
import { useSavedPlanWhatIfs } from '../hooks/useSavedPlanWhatIfs';
import { formatProjectedMoney } from '../lib/savingsVerdictText';
import '../styles/planSummaryPrint.css';
import type { OwnerSummary } from '../types';
import { rememberOwner, sanitizeOwners } from '../utils/owners';
import { whatIfLines } from '../utils/whatIfLines';

/** One identity while the owner list loads, so the plan is not reloaded. */
const NO_OWNERS: OwnerSummary[] = [];

/** The owners the signed-in user may see; null until they arrive. */
function useOwnerList(): OwnerSummary[] | null {
  const [owners, setOwners] = useState<OwnerSummary[] | null>(null);
  useEffect(() => {
    let current = true;
    getOwners()
      .then((list) => current && setOwners(sanitizeOwners(list)))
      .catch((ex: unknown) => {
        console.warn('Plan summary: the owner list could not load', ex);
        if (current) setOwners(NO_OWNERS);
      });
    return () => {
      current = false;
    };
  }, []);
  return owners;
}

/** The chosen owner: from the link, else the app's, else the default. */
function useChosenOwner(owners: OwnerSummary[]) {
  const route = useContext(RouteContext);
  const [searchParams, setSearchParams] = useSearchParams();
  const owner = useDefaultOwner(
    owners,
    searchParams.get('owner') ?? route?.selectedOwner
  );
  const choose = (next: string) => {
    rememberOwner(owners, next);
    setSearchParams({ owner: next }, { replace: true });
    route?.setSelectedOwner(next);
  };
  return [owner, choose] as const;
}

function SavedPlanSummary({
  owner,
  owners,
}: {
  owner: string;
  owners: OwnerSummary[];
}) {
  const { t } = useTranslation();
  const { saved, people, gaps } = useSavedPlan(owner, owners);
  const { source, fetched } = useSavedPlanWhatIfs(saved);
  const { loaded: note } = usePlanNote(owner);
  if (!saved) return <p>{t('planSummary.preparing')}</p>;
  if (saved.kind === 'needsSalary') return <p>{t('planStatus.needsSalary')}</p>;
  if (saved.kind === 'error') {
    return (
      <p role="alert">{t('planStatus.error', { error: saved.message })}</p>
    );
  }
  const whatIfs =
    saved.plan && source && fetched
      ? whatIfLines(t, saved.plan, fetched, source.lowerGrowth, formatProjectedMoney)
      : null;
  // Print once everything on the page has arrived.
  const complete =
    gaps !== null && note !== null && (!saved.plan || whatIfs !== null);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!complete}
          onClick={() => window.print()}
          className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t('planSummary.print')}
        </button>
        <span className="text-xs text-[var(--surface-muted-color)]">
          {t('planSummary.printHint')}
        </span>
      </div>
      {note?.failed && <p role="status">{t('planStatus.note.loadFailed')}</p>}
      <PlanSummarySheet
        saved={saved}
        people={people}
        gaps={gaps}
        whatIfs={whatIfs}
        note={note?.note ?? null}
      />
    </>
  );
}

function PlanSummaryForOwner() {
  const { t } = useTranslation();
  const owners = useOwnerList();
  const [owner, choose] = useChosenOwner(owners ?? NO_OWNERS);
  if (owners === null) return <p>{t('planSummary.preparing')}</p>;
  if (owners.length === 0) return <p>{t('reports.noOwners')}</p>;
  return (
    <>
      <OwnerSelector owners={owners} selected={owner} onSelect={choose} />
      <p className="text-sm text-[var(--surface-muted-color)]">
        {t('planSummary.intro')}{' '}
        <Link to="/pension/forecast" className="font-semibold underline">
          {t('planStatus.links.forecast')}
        </Link>
      </p>
      <SavedPlanSummary owner={owner} owners={owners} />
    </>
  );
}

/**
 * `/reports/plan-summary` (#12100): the saved retirement plan on one page, to
 * print or save as PDF. It shows only owners the user may see: the list is
 * the server's, and every figure comes from calls it checks per owner.
 */
export default function PlanSummary() {
  const { t } = useTranslation();
  const { relativeViewEnabled } = useConfig();
  return (
    <div className="container mx-auto max-w-3xl space-y-4 p-4">
      <h1 className="text-2xl md:text-4xl">{t('planSummary.title')}</h1>
      {relativeViewEnabled ? (
        // Every figure here is a £ amount, as on Pension Forecast (#10022).
        <p role="status">{t('pensionForecast.relativeViewNotice')}</p>
      ) : (
        <PlanSummaryForOwner />
      )}
    </div>
  );
}
