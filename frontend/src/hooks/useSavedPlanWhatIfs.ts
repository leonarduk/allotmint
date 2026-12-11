import { useEffect, useMemo, useState } from 'react';
import { getPensionForecast } from '../api';
import { DEFAULT_DEATH_AGE } from '../utils/pensionDefaults';
import {
  CAREER_PATH_GROWTH_PCT,
  careerPathId,
  type SavedPlan,
} from '../utils/savedPlan';
import {
  fetchWhatIfs,
  type FetchedWhatIfs,
  type LongerPlan,
  type LowerGrowth,
  type WhatIfSource,
} from '../utils/whatIfLines';

type ReadyPlan = Extract<SavedPlan, { kind: 'ready' }>;

/** The next investment growth choice below the saved one, if there is one. */
function lowerGrowth(saved: ReadyPlan): LowerGrowth | undefined {
  const { plan, requests, settings } = saved;
  const from = CAREER_PATH_GROWTH_PCT[careerPathId(settings.career_path)];
  const lower = Object.values(CAREER_PATH_GROWTH_PCT).filter((p) => p < from);
  if (!plan || lower.length === 0) return undefined;
  const to = Math.max(...lower);
  return {
    from,
    to,
    load: () =>
      Promise.all(
        plan.people.map(async (person, index) => ({
          ...person,
          forecast: await getPensionForecast({
            ...requests[index],
            investmentGrowthPct: to,
          }),
        }))
      ),
  };
}

/** Each person planned to at least a later age, as Pension Forecast asks it. */
function longerPlan(saved: ReadyPlan): LongerPlan | undefined {
  const { plan, requests } = saved;
  if (!plan) return undefined;
  return {
    until: Math.min(...requests.map((request) => request.deathAge)),
    load: (age) =>
      Promise.all(
        plan.people.map(async (person, index) => ({
          ...person,
          forecast: await getPensionForecast({
            ...requests[index],
            deathAge: Math.max(requests[index].deathAge, age),
          }),
        }))
      ),
  };
}

/**
 * The saved plan's what-ifs, asked as Pension Forecast asks them: the plan's
 * own forecast requests with one input changed. Nothing is written.
 */
function whatIfSource(saved: ReadyPlan): WhatIfSource | null {
  const { plan, requests, settings } = saved;
  if (!plan) return null;
  const [own] = plan.people;
  return {
    people: plan.people,
    currentAge: own.forecast.current_age,
    deathAge: settings.death_age ?? DEFAULT_DEATH_AGE,
    forecastAt: (age) =>
      getPensionForecast({ ...requests[0], retirementAge: age }),
    personFrom: (forecast) => ({ ...own, forecast }),
    lowerGrowth: lowerGrowth(saved),
    longerPlan: longerPlan(saved),
  };
}

/**
 * Run the what-ifs for a ready plan. `fetched` is null while they run, and
 * stays null for a plan with no cashflow to compare.
 */
export function useSavedPlanWhatIfs(saved: SavedPlan | null): {
  source: WhatIfSource | null;
  fetched: FetchedWhatIfs | null;
} {
  const source = useMemo(
    () => (saved?.kind === 'ready' ? whatIfSource(saved) : null),
    [saved]
  );
  const [result, setResult] = useState<{
    source: WhatIfSource;
    fetched: FetchedWhatIfs;
  } | null>(null);
  useEffect(() => {
    if (!source) return;
    let current = true;
    void fetchWhatIfs(source).then((fetched) => {
      if (current) setResult({ source, fetched });
    });
    return () => {
      current = false;
    };
  }, [source]);
  return {
    source,
    fetched: result && result.source === source ? result.fetched : null,
  };
}
