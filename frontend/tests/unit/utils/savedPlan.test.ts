import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { planGaps, type PlanGapInputs } from '@/hooks/usePlanGaps';
import type { CashflowPerson } from '@/utils/pensionCashflow';
import {
  CAREER_PATH_GROWTH_PCT,
  careerPathId,
  ownForecastRequest,
  partnerForecastRequest,
  planBasis,
  planHasCashflow,
} from '@/utils/savedPlan';

// The same fixture the backend and the page's own parity test assert (#11563).
const parity = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../tests/data/pension_page_parity.json'),
    'utf-8'
  )
);

describe('saved plan requests (#12071)', () => {
  it.each(parity.page_queries as any[])(
    'asks for the same forecast as the page: $name',
    (item) => {
      const { monthlySpending } = planBasis(item.settings);
      const sent = ownForecastRequest('alex', item.settings, monthlySpending, {
        retirementAge: item.settings.retirement_age ?? item.state_pension_age,
      });
      const query = item.query;
      expect(sent).toMatchObject({
        owner: 'alex',
        deathAge: query.death_age,
        retirementAge: query.retirement_age,
        statePensionAnnual: query.state_pension_annual,
        contributionMonthly: query.contribution_monthly,
        investmentGrowthPct: query.investment_growth_pct,
        desiredIncomeAnnual: query.desired_income_annual,
      });
      expect(
        (sent.dbPensions ?? []).map(({ name: _name, ...scheme }) => scheme)
      ).toEqual(query.db_pensions);
    }
  );

  it('gives the partner their own inputs at the plan growth rate', () => {
    expect(
      partnerForecastRequest(
        'sam',
        { retirement_age: 60, monthly_savings: 100 },
        67,
        CAREER_PATH_GROWTH_PCT.accelerated
      )
    ).toMatchObject({
      owner: 'sam',
      retirementAge: 60,
      investmentGrowthPct: 7,
    });
    expect(partnerForecastRequest('sam', {}, 66, 5).retirementAge).toBe(66);
  });

  it('defaults an unknown growth setting to balanced', () => {
    expect(careerPathId(undefined)).toBe('balanced');
    expect(careerPathId('steady')).toBe('steady');
    expect(careerPathId('toString')).toBe('balanced');
  });

  it('only builds a cashflow when there is something to run down', () => {
    const person = (pot: number) =>
      ({ forecast: { projected_pot_gbp: pot } }) as unknown as CashflowPerson;
    const budget = planBasis({}).budget;
    expect(planHasCashflow({}, budget, { total: 0 }, [person(0)])).toBe(false);
    expect(planHasCashflow({}, budget, { total: 1 }, [person(0)])).toBe(true);
    expect(planHasCashflow({}, budget, { total: 0 }, [person(5)])).toBe(true);
    expect(
      planHasCashflow({}, budget, { total: 0 }, [person(0), person(0)])
    ).toBe(true);
    expect(planHasCashflow({}, budget, { error: 'x' }, [person(0)])).toBe(true);
  });
});

// Every setup input recorded, so only the check under test can add a gap.
const base: PlanGapInputs = {
  owner: 'alex',
  settings: {
    retirement_age: 57,
    monthly_spending: 2000,
    state_pension_annual: 11000,
  },
  people: [{ owner: 'alex', name: 'Alex' }],
  forecasts: [{}],
  profiles: [undefined],
  allowances: [null],
  portfolios: [null],
  readiness: undefined,
};

const allowances = (planned: number, recorded: number | null) =>
  ({
    planned_pension: {
      source: 'forecast',
      planned_to_date_gbp: planned,
      planned_tax_year_gbp: planned * 2,
      recorded_gbp: recorded,
      carry_forward: 'not_checked',
    },
  }) as unknown as PlanGapInputs['allowances'][number];

describe('plan data gaps (#12071)', () => {
  it('ranks the gaps by how much they can move the verdict (#12182)', () => {
    const account = (owner: string, stale: boolean) =>
      ({
        owner,
        account: { account_type: 'isa' },
        stale,
        // The out-of-date one was checked once; the other never (#12183).
        neverReconciled: !stale,
      }) as unknown as NonNullable<PlanGapInputs['accounts']>[number];
    const charged = {
      accounts: [
        {
          account_type: 'isa',
          holdings: [
            {
              ticker: 'FUND.L',
              instrument_type: 'fund',
              market_value_gbp: 1000,
              ongoing_charge_pct: null,
            },
          ],
        },
      ],
    } as unknown as PlanGapInputs['portfolios'][number];
    const kinds = planGaps({
      ...base,
      settings: { ...base.settings, retirement_age: undefined },
      forecasts: [{ unread_pension_records: ['x.json'] }],
      allowances: [allowances(3000, 1000)],
      portfolios: [charged],
      readiness: null,
      accounts: [account('never', false), account('old', true)],
      datesUnchecked: true,
    }).map((gap) =>
      gap.kind === 'staleAccount' ? `${gap.kind}:${gap.row.owner}` : gap.kind
    );

    expect(kinds).toEqual([
      'noRetirementAge',
      'contributionsBelow',
      'unreadRecords',
      'staleAccount:old',
      'datesUnchecked',
      'readinessMissing',
      'neverChecked',
      'unknownCharges',
    ]);
  });

  it('ranks the never-checked line by its most urgent account (#12183)', () => {
    const rows = [false, true].map(
      (stale) =>
        ({
          owner: 'alex',
          account: { account_type: 'isa' },
          stale,
          neverReconciled: true,
        }) as unknown as NonNullable<PlanGapInputs['accounts']>[number]
    );

    expect(planGaps({ ...base, accounts: rows, readiness: null })).toEqual([
      { kind: 'neverChecked', count: 2, stale: true },
      expect.objectContaining({ kind: 'readinessMissing' }),
    ]);
  });

  it('claims nothing when every check failed to load', () => {
    expect(planGaps(base)).toEqual([]);
  });

  it('names each setup input never saved, rather than one catch-all', () => {
    const who = { owner: 'alex', name: 'Alex' };
    expect(
      planGaps({
        ...base,
        settings: {},
        people: [{ ...who, accounts: 0 }],
        profiles: [null],
      })
    ).toEqual([
      { kind: 'noAccounts', ...who },
      { kind: 'noDob', ...who },
      { kind: 'noRetirementAge', ...who },
      { kind: 'noBudget', owner: 'alex' },
      { kind: 'noStatePension', ...who },
    ]);
  });

  it('notes pension records the forecast does not read', () => {
    expect(
      planGaps({ ...base, forecasts: [{ unread_pension_records: ['x.json'] }] })
    ).toEqual([{ kind: 'unreadRecords', owner: 'alex', name: 'Alex' }]);
  });

  it('notes recorded contributions below the plan, not rounding or above', () => {
    expect(planGaps({ ...base, allowances: [allowances(3000, 1000)] })).toEqual(
      [
        {
          kind: 'contributionsBelow',
          owner: 'alex',
          name: 'Alex',
          planned: 3000,
          recorded: 1000,
        },
      ]
    );
    expect(
      planGaps({ ...base, allowances: [allowances(3000, 2999.5)] })
    ).toEqual([]);
    expect(planGaps({ ...base, allowances: [allowances(3000, 4000)] })).toEqual(
      []
    );
    expect(planGaps({ ...base, allowances: [allowances(3000, null)] })).toEqual(
      []
    );
  });

  it('names the open pension account a payment would be recorded in (#12187)', () => {
    const portfolio = {
      accounts: [
        { account_type: 'isa', holdings: [] },
        { account_type: 'old-sipp', closed_date: '2020-01-01', holdings: [] },
        { account_type: 'sipp', holdings: [] },
      ],
    } as unknown as PlanGapInputs['portfolios'][number];
    expect(
      planGaps({
        ...base,
        allowances: [allowances(3000, 1000)],
        portfolios: [portfolio],
      })
    ).toEqual([
      expect.objectContaining({
        kind: 'contributionsBelow',
        account: 'sipp',
      }),
    ]);
  });

  it('counts holdings with no fund charge', () => {
    const holding = (charge: number | null) => ({
      ticker: 'FUND.L',
      instrument_type: 'fund',
      market_value_gbp: 1000,
      ongoing_charge_pct: charge,
    });
    const portfolio = {
      accounts: [
        { account_type: 'isa', holdings: [holding(null), holding(0.2)] },
      ],
    } as unknown as PlanGapInputs['portfolios'][number];
    expect(planGaps({ ...base, portfolios: [portfolio] })).toEqual([
      { kind: 'unknownCharges', unknown: 1, total: 2 },
    ]);
  });

  it('notes a readiness test not run, or run on other inputs', () => {
    expect(planGaps({ ...base, readiness: null })).toEqual([
      { kind: 'readinessMissing', owner: 'alex' },
    ]);
    const report = (retirementAge: number) =>
      ({
        run_date: '2026-09-01',
        inputs: { retirement_age: retirementAge },
      }) as unknown as PlanGapInputs['readiness'];
    expect(planGaps({ ...base, readiness: report(60) })).toEqual([
      { kind: 'readinessStale', owner: 'alex', runDate: '2026-09-01' },
    ]);
    expect(planGaps({ ...base, readiness: report(57) })).toEqual([]);
  });
});
