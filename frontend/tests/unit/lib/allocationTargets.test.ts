import { describe, expect, it } from 'vitest';
import {
  activeKeys,
  currentWeights,
  draftFromCurrent,
  draftFromTargets,
  draftTotal,
  IN_BROAD_EQUITY,
  targetsFromDraft,
  toggleSplit,
} from '@/lib/allocationTargets';
import { allocationKeyLabel, subAssetClassParent } from '@/lib/assetClass';
import type { RebalancePlan } from '@/types';

// Sub-class rebalance targets (#9543): a class is targeted as a whole or by
// sub-class, never both.

const USER_TARGETS = {
  equity: 40,
  long_gilts: 10,
  intermediate_gilts: 10,
  short_gilts: 20,
  gold: 20,
};

describe('draftFromTargets', () => {
  it('keeps a class-level policy unsplit', () => {
    const draft = draftFromTargets({ equity: 60, bond: 40 });
    expect(draft.split).toEqual([]);
    expect(draft.values.bond).toBe('40');
    expect(targetsFromDraft(draft)).toEqual({ equity: 60, bond: 40 });
  });

  it('splits a class whose sub-classes have targets', () => {
    const draft = draftFromTargets(USER_TARGETS);
    expect(draft.split).toEqual(['bond', 'commodity']);
    expect(draftTotal(draft)).toBe(100);
    expect(targetsFromDraft(draft)).toEqual(USER_TARGETS);
  });
});

describe('activeKeys', () => {
  it('replaces a split class with its sub-classes in display order', () => {
    expect(activeKeys(['commodity'])).toEqual([
      'equity',
      'bond',
      'cash',
      'gold',
      'other_commodities',
      'property',
      'multi-asset',
    ]);
  });
});

describe('toggleSplit', () => {
  it('only counts the active level towards the total and saved targets', () => {
    const split = toggleSplit(
      draftFromTargets({ equity: 60, bond: 40 }),
      'bond'
    );
    // Bond's own 40 no longer counts until sub-classes are filled in.
    expect(draftTotal(split)).toBe(60);
    const filled = {
      ...split,
      values: { ...split.values, long_gilts: '15', short_gilts: '25' },
    };
    expect(draftTotal(filled)).toBe(100);
    expect(targetsFromDraft(filled)).toEqual({
      equity: 60,
      long_gilts: 15,
      short_gilts: 25,
    });
  });

  it('carries the sub-class total back to the class when combining', () => {
    const combined = toggleSplit(draftFromTargets(USER_TARGETS), 'bond');
    expect(combined.split).toEqual(['commodity']);
    expect(combined.values.bond).toBe('40');
    expect(targetsFromDraft(combined)).toEqual({
      equity: 40,
      bond: 40,
      gold: 20,
    });
  });

  it('keeps the class value when combining with no sub-class input', () => {
    const draft = toggleSplit(draftFromTargets({ bond: 100 }), 'bond');
    expect(toggleSplit(draft, 'bond').values.bond).toBe('100');
  });
});

function plan(overrides: Partial<RebalancePlan>): RebalancePlan {
  return {
    policy: { targets: {}, tolerance_pct: 5 },
    total_value: 1000,
    classes: [],
    unclassified_value: 0,
    unclassified_pct: 0,
    unpriced_tickers: [],
    accounts: [],
    trades: [],
    unfunded_amount: 0,
    notes: [],
    ...overrides,
  };
}

const row = (asset_class: string, current_pct: number, parent?: string) => ({
  asset_class,
  parent: parent ?? null,
  label: asset_class,
  current_value: current_pct * 10,
  current_pct,
  target_pct: null,
  drift_pct: null,
  in_band: null,
});

describe('currentWeights', () => {
  it('reports class and sub-class weights, summing split classes', () => {
    const weights = currentWeights(
      plan({
        classes: [
          row('equity', 60),
          row('long_gilts', 10, 'bond'),
          row('bond', 5, 'bond'),
        ],
        sub_classes: [
          { ...row('long_gilts', 10, 'bond'), parent: 'bond' },
          { ...row('bond', 5, 'bond'), parent: 'bond' },
          { ...row('gold', 25, 'commodity'), parent: 'commodity' },
        ],
      })
    );
    expect(weights).toEqual({
      equity: 60,
      bond: 15,
      long_gilts: 10,
      commodity: 25,
      gold: 25,
    });
  });

  it("uses the Drift table's weights where they fold or combine classes (#11866)", () => {
    const weights = currentWeights(
      plan({
        // Drift folds untargeted equity styles into Broad equity and counts
        // cash with Short gilts; the raw sub-class breakdown does neither.
        classes: [
          row('broad_equity', 34, 'equity'),
          row('short_gilts', 49, 'bond'),
        ],
        class_totals: [
          { ...row('equity', 34), label: 'Equity', holdings: [] },
          { ...row('bond', 49), label: 'Bond', holdings: [] },
        ],
        sub_classes: [
          { ...row('broad_equity', 14, 'equity'), parent: 'equity' },
          { ...row('equity_value', 20, 'equity'), parent: 'equity' },
          { ...row('short_gilts', 25, 'bond'), parent: 'bond' },
        ],
      })
    );
    expect(weights.broad_equity).toBe(34);
    expect(weights.short_gilts).toBe(49);
    expect(weights.equity).toBe(34);
    expect(weights.bond).toBe(49);
  });

  // Drift folds the untargeted Equity value holding into Broad equity (#12011).
  const foldedPlan = plan({
    classes: [
      row('broad_equity', 50, 'equity'),
      row('equity_income', 10, 'equity'),
      row('bond', 40),
    ],
    class_totals: [
      { ...row('equity', 60), label: 'Equity', holdings: [] },
      { ...row('bond', 40), label: 'Bond', holdings: [] },
    ],
    sub_classes: [
      { ...row('broad_equity', 30, 'equity'), parent: 'equity' },
      { ...row('equity_value', 20, 'equity'), parent: 'equity' },
      { ...row('equity_income', 10, 'equity'), parent: 'equity' },
      { ...row('long_gilts', 40, 'bond'), parent: 'bond' },
    ],
  });

  it('counts an untargeted equity style once, in Broad equity (#12011)', () => {
    const weights = currentWeights(foldedPlan);
    expect(weights.equity_value).toBe(IN_BROAD_EQUITY);
    expect(weights.broad_equity).toBe(50);
    expect(weights.equity_income).toBe(10);
    const leafSum = activeKeys(['equity']).reduce((sum, key) => {
      const weight = weights[key];
      return sum + (typeof weight === 'number' ? weight : 0);
    }, 0);
    expect(leafSum).toBeCloseTo(100, 2);
  });

  it('keeps a folded style blank when starting from current', () => {
    const draft = draftFromCurrent(foldedPlan, ['equity']);
    expect(draft.values.equity_value).toBe('');
    expect(draftTotal(draft)).toBe(100);
  });

  it('keeps raw style weights while Equity is targeted as a whole', () => {
    const weights = currentWeights(
      plan({
        classes: [row('equity', 60)],
        sub_classes: [
          { ...row('broad_equity', 40, 'equity'), parent: 'equity' },
          { ...row('equity_value', 20, 'equity'), parent: 'equity' },
        ],
      })
    );
    expect(weights.equity_value).toBe(20);
  });

  it('fills sub-class inputs from the current allocation', () => {
    const draft = draftFromCurrent(
      plan({
        classes: [row('equity', 70), row('bond', 30)],
        sub_classes: [
          { ...row('long_gilts', 10, 'bond'), parent: 'bond' },
          { ...row('short_gilts', 20, 'bond'), parent: 'bond' },
        ],
      }),
      ['bond']
    );
    expect(draftTotal(draft)).toBe(100);
    expect(draft.values.bond).toBe('30');
  });
});

describe('sub-class labels', () => {
  it('labels sub-class and class keys and maps sub-classes to parents', () => {
    expect(allocationKeyLabel('short_gilts')).toBe('Short gilts / ultrashort');
    expect(allocationKeyLabel('bond')).toBe('Bond');
    expect(subAssetClassParent('gold')).toBe('commodity');
    expect(subAssetClassParent('equity')).toBeNull();
  });
});
