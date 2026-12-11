import { describe, expect, it } from 'vitest';

import { planGaps, type PlanGapInputs } from '@/hooks/usePlanGaps';
import type { PensionForecastSettings } from '@/api';
import {
  isSetupGap,
  SETUP_STEPS,
  setupGaps,
  setupPlace,
  setupStepPath,
  stepGaps,
  type SetupPerson,
} from '@/utils/setupGaps';

const RECORDED: PensionForecastSettings = {
  retirement_age: 60,
  monthly_spending: 2000,
  state_pension_annual: 11000,
};

const person = (over: Partial<SetupPerson> = {}): SetupPerson => ({
  owner: 'alex',
  name: 'Alex',
  settings: RECORDED,
  accounts: 2,
  dob: '1980-01-01',
  ...over,
});

const who = { owner: 'alex', name: 'Alex' };

describe('setup gaps (#12078)', () => {
  it('finds nothing missing when every input is recorded', () => {
    expect(setupGaps([person()])).toEqual([]);
    expect(setupGaps([])).toEqual([]);
  });

  it('names each missing input, in the order the setup asks for it', () => {
    expect(
      setupGaps([person({ settings: {}, accounts: 0, dob: null })])
    ).toEqual([
      { kind: 'noAccounts', ...who },
      { kind: 'noDob', ...who },
      { kind: 'noRetirementAge', ...who },
      { kind: 'noBudget', owner: 'alex' },
      { kind: 'noStatePension', ...who },
    ]);
  });

  it('never reports as missing what could not be looked up', () => {
    expect(
      setupGaps([person({ accounts: undefined, dob: undefined })])
    ).toEqual([]);
  });

  it('counts a household budget recorded on either partner', () => {
    const own = { retirement_age: 60, state_pension_annual: 11000 };
    const partner = person({
      owner: 'sam',
      name: 'Sam',
      settings: { ...own, current_expenses_monthly: 1800 },
    });
    expect(setupGaps([person({ settings: own }), partner])).toEqual([]);
    expect(
      setupGaps([
        person({ settings: own }),
        person({ owner: 'sam', name: 'Sam', settings: own }),
      ])
    ).toEqual([{ kind: 'noBudget', owner: 'alex' }]);
  });

  it("lists each partner's own missing inputs within the same step", () => {
    const sam = { owner: 'sam', name: 'Sam' };
    expect(
      setupGaps([
        person({ dob: null }),
        person({ ...sam, dob: null, settings: { monthly_spending: 1 } }),
      ])
    ).toEqual([
      { kind: 'noDob', ...who },
      { kind: 'noDob', ...sam },
      { kind: 'noRetirementAge', ...sam },
      { kind: 'noStatePension', ...sam },
    ]);
  });

  it("picks out a step's gaps for the person being set up", () => {
    const gaps = [
      { kind: 'noDob', owner: 'alex', name: 'Alex' },
      { kind: 'noDob', owner: 'sam', name: 'Sam' },
      { kind: 'noBudget', owner: 'alex' },
      { kind: 'readinessMissing' },
    ];
    expect(stepGaps(gaps, 'ages', 'alex')).toEqual([gaps[0]]);
    expect(stepGaps(gaps, 'budget', 'alex')).toEqual([gaps[2]]);
    expect(stepGaps(gaps, 'pensions', 'alex')).toEqual([]);
    expect(isSetupGap(gaps[3])).toBe(false);
  });

  it('links each gap to the step that asks for it', () => {
    expect(setupStepPath({ kind: 'noDob', ...who })).toBe(
      '/pension/setup?owner=alex&step=ages'
    );
    expect(setupStepPath({ kind: 'noBudget', owner: 'alex' })).toBe(
      '/pension/setup?owner=alex&step=budget'
    );
  });

  it('reads the step from the address, defaulting to the first', () => {
    for (const step of SETUP_STEPS) expect(setupPlace(step)).toBe(step);
    expect(setupPlace('done')).toBe('done');
    expect(setupPlace(null)).toBe('you');
    expect(setupPlace('toString')).toBe('you');
  });
});

describe('the plan status and the setup share one check (#12078)', () => {
  const inputs = (
    settings: PensionForecastSettings,
    partnerSettings: PensionForecastSettings | undefined,
    profiles: PlanGapInputs['profiles'],
    accounts: (number | undefined)[]
  ): PlanGapInputs => ({
    owner: 'alex',
    settings,
    partnerSettings,
    people: [
      { owner: 'alex', name: 'Alex', accounts: accounts[0] },
      ...(partnerSettings
        ? [{ owner: 'sam', name: 'Sam', accounts: accounts[1] }]
        : []),
    ],
    forecasts: [{ unread_pension_records: ['x.json'] }],
    profiles,
    allowances: [null, null],
    portfolios: [null, null],
    readiness: null,
  });

  const cases: [string, PlanGapInputs][] = [
    ['nothing recorded', inputs({}, undefined, [null], [0])],
    ['everything recorded', inputs(RECORDED, undefined, [undefined], [3])],
    [
      'a partner missing some',
      inputs(RECORDED, { retirement_age: 62 }, [undefined, null], [1, 0]),
    ],
    [
      'a budget only on the partner',
      inputs(
        { retirement_age: 60 },
        { current_expenses_monthly: 900 },
        [undefined, undefined],
        [1, 1]
      ),
    ],
  ];

  it.each(cases)(
    "lists exactly the setup's gaps, first, for %s",
    (_name, plan) => {
      const expected = setupGaps(
        plan.people.map((p, index) => ({
          ...p,
          settings: (index === 0 ? plan.settings : plan.partnerSettings) ?? {},
          dob:
            plan.profiles[index] === undefined
              ? undefined
              : (plan.profiles[index]?.dob ?? null),
        }))
      );
      const gaps = planGaps(plan);
      expect(gaps.filter(isSetupGap)).toEqual(expected);
      expect(gaps.slice(0, expected.length)).toEqual(expected);
      // The plan's own checks still follow the setup's.
      expect(gaps.slice(expected.length).map((g) => g.kind)).toEqual([
        'unreadRecords',
        'readinessMissing',
      ]);
    }
  );
});
