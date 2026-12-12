import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import type { PensionForecastResponse } from '@/api';

const api = vi.hoisted(() => ({
  getPensionForecast: vi.fn(),
  getPlanVerdictBaseline: vi.fn(),
  recordPlanVerdict: vi.fn(),
  getPortfolio: vi.fn(),
}));
vi.mock('@/api', () => api);

import {
  VERDICT_PARTS,
  verdictChangeText,
  verdictUnchanged,
  wholePoundParts,
} from '@/lib/planVerdictChange';
import { DEFAULT_DRAWDOWN } from '@/utils/drawdown';
import type { Budget } from '@/utils/expenses';
import {
  readStoredInputs,
  splitVerdictChange,
  storedInputs,
  trackPlanVerdict,
  verdictFigures,
  type SplitDeps,
} from '@/utils/planVerdictHistory';
import {
  planVerdict,
  type ForecastRequest,
  type PlanInput,
  type SavedPlan,
} from '@/utils/savedPlan';

/**
 * #12079: the change in the money left at the end of the saved plan, split by re-running
 * last time's inputs with one group swapped at a time. A made-up household
 * (no real figures): one person, born 1975, whose savings run down.
 */
const TODAY = new Date(2026, 11, 11);
const CURRENT_AGE = 51;

/** The backend forecast, simplified: the pot grows yearly to retirement. */
function forecastFor(
  request: ForecastRequest,
  pot: number
): PensionForecastResponse {
  const retire = request.retirementAge ?? 67;
  const growth = (request.investmentGrowthPct ?? 5) / 100;
  const paidIn = (request.contributionMonthly ?? 0) * 12;
  const pot_path: Array<{ year: number; pot_gbp: number }> = [];
  let value = pot;
  for (let i = 0; i < retire - CURRENT_AGE; i += 1) {
    value = value * (1 + growth) + paidIn;
    pot_path.push({ year: 2026 + i, pot_gbp: value });
  }
  return {
    dob: '1975-06-15',
    current_age: CURRENT_AGE,
    retirement_age: retire,
    forecast: Array.from(
      { length: request.deathAge - CURRENT_AGE },
      (_, i) => ({
        age: CURRENT_AGE + i,
        income: CURRENT_AGE + i >= 67 ? (request.statePensionAnnual ?? 0) : 0,
      })
    ),
    projected_pot_gbp: value,
    pot_path,
    pension_pot_gbp: pot,
    investment_growth_pct: request.investmentGrowthPct,
    state_pension_age: 67,
    pension_access_age: 57,
    earliest_retirement_age: null,
    retirement_income_breakdown: { defined_contribution_annual: value / 20 },
  } as PensionForecastResponse;
}

const request = (over: Partial<ForecastRequest> = {}): ForecastRequest => ({
  owner: 'alex',
  deathAge: 90,
  retirementAge: 58,
  statePensionAnnual: 11_000,
  contributionMonthly: 400,
  desiredIncomeAnnual: 19_200,
  investmentGrowthPct: 5,
  ...over,
});

function plan(
  req: ForecastRequest,
  pot: number,
  savings: number,
  budget: Budget
): PlanInput {
  return {
    people: [
      {
        owner: 'alex',
        name: 'Alex',
        forecast: forecastFor(req, pot),
        salaryGross: 50_000,
        contributionAnnual: 4_800,
        pensionMethod: 'net_pay',
      },
    ],
    targetAnnual: req.desiredIncomeAnnual ?? 0,
    budget,
    isas: { total: savings },
    drawdown: DEFAULT_DRAWDOWN,
  };
}

/** Today's holdings, which the backend reads when no pot is given. */
let holdings = 0;
const deps = (): SplitDeps => ({
  forecast: async (req, pot) => forecastFor(req, pot ?? holdings),
  savingsFor: async () => {
    throw new Error('the same owners: not needed');
  },
  today: TODAY,
});

const OLD_REQUEST = request();
const OLD_PLAN = plan(OLD_REQUEST, 100_000, 40_000, {
  current_expenses_monthly: 1_600,
});
// Since then: £5,000 paid into the pension and £2,000 into savings, prices
// moved both on, the budget rose and retirement moved a year later.
const NEW_REQUEST = request({ retirementAge: 59, desiredIncomeAnnual: 20_400 });
const NEW_PLAN = plan(NEW_REQUEST, 112_000, 45_000, {
  current_expenses_monthly: 1_700,
});
const FLOWS = { alex: { pension_gbp: 5_000, savings_gbp: 2_000, skipped: 0 } };
const sum = (values: Record<string, number>) =>
  Object.values(values).reduce((total, value) => total + value, 0);
// As the server stores and returns them.
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const BASELINE = {
  recorded_at: '2026-11-01T09:00:00+00:00',
  as_of: '2026-11-01',
  verdict: verdictFigures(OLD_PLAN, TODAY)!,
  inputs: roundTrip(storedInputs(OLD_PLAN, [OLD_REQUEST])),
  change: null,
};

const ready = (input: PlanInput, req: ForecastRequest): SavedPlan => ({
  kind: 'ready',
  owner: 'alex',
  partner: '',
  settings: {},
  plan: input,
  forecasts: input.people.map((person) => person.forecast),
  requests: [req],
});

beforeEach(() => {
  holdings = 112_000;
  api.recordPlanVerdict.mockResolvedValue({ stored: true, recorded_at: 'now' });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('splitting the verdict change by cause (#12079)', () => {
  it('splits a changed plan into causes that add up to the whole change', async () => {
    const before = verdictFigures(OLD_PLAN, TODAY)!;
    const after = verdictFigures(NEW_PLAN, TODAY)!;
    const raw = await splitVerdictChange(
      {
        endMoney: before.end_money_gbp!,
        inputs: readStoredInputs(BASELINE.inputs)!,
      },
      FLOWS,
      { plan: NEW_PLAN, endMoney: after.end_money_gbp! },
      deps()
    );
    const change = after.end_money_gbp! - before.end_money_gbp!;
    expect(Math.abs(change)).toBeGreaterThan(1_000);
    expect(sum(raw)).toBeCloseTo(change, 6);
    // Re-running last time's inputs on the same day gives last time's verdict.
    expect(raw.time).toBeCloseTo(0, 6);
    expect(raw.ledger).toBeGreaterThan(0);
    expect(raw.markets).toBeGreaterThan(0);
    expect(raw.spending).toBeLessThan(0);
    expect(raw.assumptions).not.toBeCloseTo(0, 0);

    const { total, parts } = wholePoundParts(raw);
    expect(total).toBe(Math.round(change));
    expect(sum(parts)).toBe(total);
  });

  it('keeps the savings growth rate with the assumptions (#12066)', async () => {
    holdings = 100_000;
    const growing = { ...OLD_PLAN, savingsGrowthPct: 3 };
    const faster = { ...OLD_PLAN, savingsGrowthPct: 7 };
    const before = verdictFigures(growing, TODAY)!;
    const after = verdictFigures(faster, TODAY)!;
    const inputs = readStoredInputs(
      roundTrip(storedInputs(growing, [OLD_REQUEST]))
    )!;
    expect(inputs.savingsGrowthPct).toBe(3);

    const raw = await splitVerdictChange(
      { endMoney: before.end_money_gbp!, inputs },
      { alex: { pension_gbp: 0, savings_gbp: 0, skipped: 0 } },
      { plan: faster, endMoney: after.end_money_gbp! },
      deps()
    );
    const change = after.end_money_gbp! - before.end_money_gbp!;
    expect(change).toBeGreaterThan(100);
    // Last time's plan re-runs with last time's rate, so only the new rate
    // moves the verdict, and it is an assumption.
    expect(raw.time).toBeCloseTo(0, 6);
    expect(raw.markets).toBeCloseTo(0, 6);
    expect(raw.assumptions).toBeCloseTo(change, 6);
  });

  it('stores the verdict Pension Forecast shows, with the change and its parts', async () => {
    api.getPlanVerdictBaseline.mockResolvedValue({
      baseline: BASELINE,
      flows: FLOWS,
    });
    const change = await trackPlanVerdict(ready(NEW_PLAN, NEW_REQUEST), deps());

    const { outlook } = planVerdict(NEW_PLAN, TODAY);
    const [owner, stored] = api.recordPlanVerdict.mock.calls[0];
    expect(owner).toBe('alex');
    expect(stored.verdict).toMatchObject({
      run_out_year: outlook!.runOutYear,
      lowest_balance_gbp: outlook!.lowest.balance,
      end_money_gbp:
        outlook!.end.savings + outlook!.end.pots + outlook!.end.locked,
      lowest_year: outlook!.lowest.year,
      starting_savings_gbp: 45_000,
      pension_pots_gbp: 112_000,
    });
    expect(stored.inputs).toEqual(storedInputs(NEW_PLAN, [NEW_REQUEST]));
    expect(stored.inputs.people[0]).not.toHaveProperty('name');
    expect(stored.change).toEqual({
      previous_recorded_at: BASELINE.recorded_at,
      change_gbp: change!.change_gbp,
      parts_gbp: change!.parts_gbp,
    });
    expect(sum(change!.parts_gbp!)).toBe(change!.change_gbp);
    expect(verdictUnchanged(change!)).toBe(false);
  });

  it('says the verdict is unchanged when nothing changed', async () => {
    holdings = 100_000;
    api.getPlanVerdictBaseline.mockResolvedValue({
      baseline: BASELINE,
      flows: { alex: { pension_gbp: 0, savings_gbp: 0, skipped: 0 } },
    });
    const change = await trackPlanVerdict(ready(OLD_PLAN, OLD_REQUEST), deps());
    expect(change!.change_gbp).toBe(0);
    expect(
      Object.values(change!.parts_gbp!).every((value) => value === 0)
    ).toBe(true);
    expect(verdictUnchanged(change!)).toBe(true);
    const [line] = verdictChangeText(i18n.t, change!, 'en-GB');
    expect(line).toMatch(/^Retirement plan unchanged since /);
  });

  it('still shows and stores the change when it cannot be split', async () => {
    // Inputs a newer version stored, which this one cannot re-run.
    api.getPlanVerdictBaseline.mockResolvedValue({
      baseline: { ...BASELINE, inputs: { ...BASELINE.inputs, version: 2 } },
      flows: {},
    });
    const change = await trackPlanVerdict(ready(NEW_PLAN, NEW_REQUEST), deps());
    expect(change!.parts_gbp).toBeNull();
    expect(change!.change_gbp).toBe(
      Math.round(
        verdictFigures(NEW_PLAN, TODAY)!.end_money_gbp! -
          BASELINE.verdict.end_money_gbp!
      )
    );
    expect(api.recordPlanVerdict.mock.calls[0][1].change.parts_gbp).toBeNull();

    // A re-run the backend refuses leaves the change unsplit too.
    api.getPlanVerdictBaseline.mockResolvedValue({
      baseline: BASELINE,
      flows: FLOWS,
    });
    const failing = {
      ...deps(),
      forecast: () => Promise.reject(new Error('400')),
    };
    expect(
      (await trackPlanVerdict(ready(NEW_PLAN, NEW_REQUEST), failing))!.parts_gbp
    ).toBeNull();

    // So does a ledger the backend could not read: payments in it would
    // otherwise be counted as price moves.
    api.getPlanVerdictBaseline.mockResolvedValue({
      baseline: BASELINE,
      flows: { alex: null },
    });
    const unread = await trackPlanVerdict(ready(NEW_PLAN, NEW_REQUEST), deps());
    expect(unread!.parts_gbp).toBeNull();
    expect(unread!.change_gbp).toBe(
      Math.round(
        verdictFigures(NEW_PLAN, TODAY)!.end_money_gbp! -
          BASELINE.verdict.end_money_gbp!
      )
    );
  });

  it('does not count savings it could not read as a price move', async () => {
    api.getPlanVerdictBaseline.mockResolvedValue({
      baseline: BASELINE,
      flows: FLOWS,
    });
    const noSavings: PlanInput = {
      ...NEW_PLAN,
      isas: { error: 'Portfolio unavailable' },
    };
    const change = await trackPlanVerdict(
      ready(noSavings, NEW_REQUEST),
      deps()
    );
    expect(change!.parts_gbp).toBeNull();

    const stored = api.recordPlanVerdict.mock.calls[0][1];
    // The verdict counts them as none, as Pension Forecast does...
    expect(stored.verdict.starting_savings_gbp).toBe(0);
    // ...but they are stored as unread, so the next visit does not split
    // against them either.
    expect(stored.inputs.savingsGbp).toBeNull();
    expect(readStoredInputs(roundTrip(stored.inputs))).toBeNull();
    expect(readStoredInputs(BASELINE.inputs)).not.toBeNull();
  });

  it('re-runs someone who left the plan with their own pot today, leaving the leaving to the last part', async () => {
    // Last time a couple planned together; now Alex plans alone, with the
    // same spending, so only the change of household is left unexplained by
    // the earlier steps.
    const samRequest = request({
      owner: 'sam',
      desiredIncomeAnnual: undefined,
    });
    const budget = { current_expenses_monthly: 1_600 };
    const couple = (alexPot: number, samPot: number, savings: number) => {
      const two = plan(OLD_REQUEST, alexPot, savings, budget);
      two.people.push({
        owner: 'sam',
        name: 'Sam',
        forecast: forecastFor(samRequest, samPot),
        salaryGross: 30_000,
        contributionAnnual: 1_800,
        pensionMethod: 'net_pay',
      });
      return two;
    };
    const before = couple(100_000, 60_000, 40_000);
    const alone = plan(OLD_REQUEST, 112_000, 45_000, budget);
    holdings = 70_000; // Sam's pot today, which the backend reads.
    const forecast = vi.fn(deps().forecast);
    const savingsFor = vi.fn(async () => 55_000);
    const leftBy = (input: PlanInput) =>
      verdictFigures(input, TODAY)!.end_money_gbp!;

    const raw = await splitVerdictChange(
      {
        endMoney: leftBy(before),
        inputs: roundTrip(storedInputs(before, [OLD_REQUEST, samRequest])),
      },
      {
        alex: { pension_gbp: 0, savings_gbp: 0, skipped: 0 },
        sam: { pension_gbp: 0, savings_gbp: 0, skipped: 0 },
      },
      { plan: alone, endMoney: leftBy(alone) },
      { ...deps(), forecast, savingsFor }
    );

    // Sam's pot is not dropped or guessed: no pot is sent, so the backend
    // reads it from holdings. The fake forecast stands in for that read;
    // tests/test_pension_route.py covers the backend side.
    expect(forecast).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 'sam' }),
      undefined
    );
    // Today's savings are both people's, as last time's plan counted them.
    expect(savingsFor).toHaveBeenCalledWith(['alex', 'sam']);
    expect(sum(raw)).toBeCloseTo(leftBy(alone) - leftBy(before), 6);
    expect(raw.spending).toBe(0);
    // Markets compare the couple then and now; Sam leaving is the last part.
    const coupleToday = couple(112_000, 70_000, 55_000);
    expect(raw.assumptions).toBeCloseTo(
      leftBy(alone) - leftBy(coupleToday),
      6
    );
    expect(raw.assumptions).not.toBeCloseTo(0, 0);
  });

  it('stores the first verdict with no change, and survives the store being down', async () => {
    api.getPlanVerdictBaseline.mockRejectedValue(new Error('offline'));
    api.recordPlanVerdict.mockRejectedValue(new Error('offline'));
    await expect(
      trackPlanVerdict(ready(NEW_PLAN, NEW_REQUEST), deps())
    ).resolves.toBeNull();
    expect(api.recordPlanVerdict.mock.calls[0][1].change).toBeNull();
  });

  it('gives a verdict stored without the amount left no change in pounds (#12188)', async () => {
    const { end_money_gbp: _end, ...verdict } = BASELINE.verdict;
    api.getPlanVerdictBaseline.mockResolvedValue({
      baseline: { ...BASELINE, verdict },
      flows: FLOWS,
    });
    const tracked = vi.fn();
    const change = await trackPlanVerdict(
      ready(NEW_PLAN, NEW_REQUEST),
      deps(),
      tracked
    );
    expect(change).toMatchObject({ change_gbp: null, parts_gbp: null });
    expect(api.recordPlanVerdict.mock.calls[0][1].change).toBeNull();
    expect(tracked).toHaveBeenCalledWith(
      expect.objectContaining({
        baseline: expect.objectContaining({ verdict }),
      })
    );
  });

  it('does nothing without a plan to run', async () => {
    const saved: SavedPlan = { kind: 'error', owner: 'alex', message: 'x' };
    await expect(trackPlanVerdict(saved, deps())).resolves.toBeNull();
    await expect(
      trackPlanVerdict({ ...ready(NEW_PLAN, NEW_REQUEST), plan: null }, deps())
    ).resolves.toBeNull();
    expect(api.getPlanVerdictBaseline).not.toHaveBeenCalled();
    expect(api.recordPlanVerdict).not.toHaveBeenCalled();
  });
});

describe('verdict change wording (#12079)', () => {
  const change = {
    since: '2026-11-01',
    previous: {
      run_out_year: 2061,
      end_year: 2065,
      end_money_gbp: 0,
    },
    current: {
      run_out_year: null,
      end_year: 2065,
      end_money_gbp: 3_500.4,
    },
    change_gbp: 3_500,
    parts_gbp: {
      time: 0,
      ledger: 1_000,
      markets: 3_000,
      spending: -500,
      assumptions: 0,
    },
  };

  it('states the old and new verdict and the change by cause, in that order', () => {
    expect(verdictChangeText(i18n.t, change, 'en-GB')).toEqual([
      'Retirement plan: the money lasts to 2065, with £3,500 left at the end of the plan, pension pots and savings together (on 1 Nov 2026: the money runs out in 2061, £0).',
      'The money left at the end changed by +£3,500: contributions and withdrawals +£1,000, markets +£3,000, spending changes -£500.',
    ]);
  });

  it('compares years only with a verdict stored before the amount left was (#12188)', () => {
    const old = {
      ...change,
      previous: { run_out_year: 2061, end_year: 2065 },
      change_gbp: null,
      parts_gbp: null,
    };
    expect(verdictChangeText(i18n.t, old, 'en-GB')).toEqual([
      'Retirement plan: the money lasts to 2065, with £3,500 left at the end of the plan, pension pots and savings together (on 1 Nov 2026: the money runs out in 2061; the amount left was not recorded then).',
    ]);
    const older = { ...old, current: { run_out_year: null, end_year: 2065 } };
    expect(verdictChangeText(i18n.t, older, 'en-GB')).toEqual([
      'Retirement plan: the money lasts to 2065 (on 1 Nov 2026: the money runs out in 2061).',
    ]);
  });

  it('spells the month out, so a bare language code reads unambiguously', () => {
    // i18next reports `en`, which Intl treats as US English: a numeric date
    // would read 1 November as "11/1".
    expect(verdictChangeText(i18n.t, change, 'en')[0]).toContain(
      '(on Nov 1, 2026:'
    );
  });

  it('shows a date it cannot read as it was stored, rather than a wrong one', () => {
    expect(
      verdictChangeText(i18n.t, { ...change, since: 'last visit' }, 'en-GB')[0]
    ).toContain('(on last visit:');
  });

  it('says when the causes could not be split', () => {
    expect(
      verdictChangeText(i18n.t, { ...change, parts_gbp: null }, 'en-GB')[1]
    ).toBe(
      'The money left at the end changed by +£3,500; the causes could not be split.'
    );
  });

  it('rounds parts to pounds that still add up to the total', () => {
    const { total, parts } = wholePoundParts({
      time: 0.4,
      ledger: 0.4,
      markets: 0.4,
      spending: 0,
      assumptions: -0.2,
    });
    expect(total).toBe(1);
    expect(VERDICT_PARTS.reduce((s, key) => s + parts[key], 0)).toBe(1);
    expect(
      wholePoundParts({
        time: -0.2,
        ledger: 0,
        markets: 0,
        spending: 0,
        assumptions: 0,
      })
    ).toEqual({
      total: 0,
      parts: { time: 0, ledger: 0, markets: 0, spending: 0, assumptions: 0 },
    });
  });

  it('names parts in pounds and pence (the brief) as whole pounds that add up to the total', () => {
    const brief = (
      parts: Record<(typeof VERDICT_PARTS)[number], number>,
      unexplained: number
    ) =>
      verdictChangeText(
        i18n.t,
        {
          ...change,
          change_gbp: sum(parts) + unexplained,
          parts_gbp: parts,
          unexplained_gbp: unexplained,
        },
        'en-GB'
      )[1];
    // Pennies spread over every part are not all dropped as "£0".
    expect(
      brief(
        {
          time: 0.4,
          ledger: 0.4,
          markets: 0.4,
          spending: 0.4,
          assumptions: 0.4,
        },
        0
      )
    ).toBe(
      'The money left at the end changed by +£2: time passing and recalculation +£2.'
    );
    // Rounded one by one these read +£101 and +£201 against +£301.
    expect(
      brief(
        { time: 0, ledger: 100.6, markets: 0, spending: 0, assumptions: 0 },
        200.6
      )
    ).toBe(
      'The money left at the end changed by +£301: contributions and withdrawals +£101, not split +£200.'
    );
  });
});
