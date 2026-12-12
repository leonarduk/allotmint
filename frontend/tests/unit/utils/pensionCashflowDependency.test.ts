import { describe, expect, it } from 'vitest';

import {
  lumpSumDependency,
  type CashflowPerson,
  type CashflowRow,
} from '@/utils/pensionCashflow';

const year0 = 2030;

function rows(balances: number[]): CashflowRow[] {
  return balances.map((balance, i) => ({
    year: year0 + i,
    balance,
    spending: 10000,
    savingsUsed: 0,
    pensionPot: 0,
    drawablePot: 0,
    people: [],
  })) as unknown as CashflowRow[];
}

function people(count: number): CashflowPerson[] {
  return [
    {
      lumpSums: Array.from({ length: count }, () => ({
        year: year0 + 1,
        amount: 1000,
        label: 'Gift',
      })),
    },
  ] as unknown as CashflowPerson[];
}

describe('lumpSumDependency (#11914)', () => {
  it('reports little or no margin without the lump sum, singular count', () => {
    const result = lumpSumDependency(
      people(1),
      rows([50000, 40000, 30000]),
      rows([20000, 5000, 100])
    );
    expect(result).toEqual({ count: 1, without: 'thin', runOutYear: null });
  });

  it('reports running out sooner when both run out', () => {
    const result = lumpSumDependency(
      people(2),
      rows([5000, 2000, -9000, -20000]),
      rows([5000, -3000, -9000, -20000])
    );
    expect(result).toMatchObject({ count: 2, without: 'runOut' });
    expect(result?.runOutYear).toBe(year0 + 1);
  });

  it('reports nothing when both outcomes are equally poor', () => {
    expect(
      lumpSumDependency(people(1), rows([5000, -3000]), rows([5000, -3000]))
    ).toBeNull();
  });
});
