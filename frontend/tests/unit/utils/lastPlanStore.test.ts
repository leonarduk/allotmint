import { beforeEach, describe, expect, it } from 'vitest';

import { emitAuthChange } from '@/authEvents';
import { readLastPlan, writeLastPlan } from '@/utils/lastPlanStore';
import { planInputsHash } from '@/utils/pensionForecastInputs';
import type { PlanInput } from '@/utils/savedPlan';
import { resolveDrawdown } from '@/utils/drawdown';

const plan: PlanInput = {
  people: [],
  targetAnnual: 30000,
  isas: { total: 1000 },
  drawdown: resolveDrawdown(undefined),
};

const last = { settings: {}, people: [], plan, computedAt: 1 };

describe('last plan store (#12122)', () => {
  beforeEach(() => window.localStorage.clear());

  it('returns an entry only for the inputs it was made with', () => {
    writeLastPlan('alex', 'a', last);
    expect(readLastPlan('alex', 'a')).toMatchObject({ computedAt: 1, plan });
    expect(readLastPlan('alex', 'b')).toBeNull();
    expect(readLastPlan('sam', 'a')).toBeNull();
  });

  it('does not keep a plan whose savings could not be loaded', () => {
    writeLastPlan('alex', 'a', last);
    writeLastPlan('alex', 'a', {
      ...last,
      plan: { ...plan, isas: { error: 'offline' } },
    });
    expect(readLastPlan('alex', 'a')).toBeNull();
  });

  it('drops the entry when the plan no longer has a verdict', () => {
    writeLastPlan('alex', 'a', last);
    writeLastPlan('alex', 'a', { ...last, plan: null });
    expect(readLastPlan('alex', 'a')).toBeNull();
  });

  it('treats an unreadable entry as none', () => {
    window.localStorage.setItem('allotmint.lastPlan.alex', '{');
    expect(readLastPlan('alex', 'a')).toBeNull();
  });

  it('clears everything on sign-out', () => {
    writeLastPlan('alex', 'a', last);
    emitAuthChange({ previousToken: 'token', nextToken: null });
    expect(readLastPlan('alex', 'a')).toBeNull();
  });

  it('hashes the same inputs alike whatever order their keys are in', () => {
    expect(planInputsHash({ death_age: 90, retirement_age: 60 })).toBe(
      planInputsHash({ retirement_age: 60, death_age: 90 })
    );
    expect(planInputsHash({ death_age: 90 })).not.toBe(
      planInputsHash({ death_age: 91 })
    );
    expect(planInputsHash({}, { owner: 'sam', settings: {} })).not.toBe(
      planInputsHash({})
    );
  });
});
