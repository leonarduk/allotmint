/**
 * The page's calculations against official figures (#12099).
 * `tests/backend/common/test_tax_rules_golden.py` asserts the same file.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { taxFreePart } from '@/utils/pensionPots';
import { takeHomePay, type PensionMethod } from '@/utils/takeHomePay';

// Vitest runs from `frontend/`.
const golden = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../tests/data/tax_rules_golden.json'),
    'utf-8'
  )
);

const pay = (gross: number, contribution: number, method: PensionMethod) =>
  takeHomePay({
    gross,
    contribution,
    method,
    paysNationalInsurance: true,
    year: 2026,
  });

describe('golden tax and pension figures', () => {
  it.each(golden.take_home)(
    'taxes pay of $gross with a contribution of $contribution',
    (item: any) => {
      const result = pay(item.gross, item.contribution, item.method);
      expect(result.incomeTax, item.basis).toBeCloseTo(item.income_tax, 2);
      expect(result.nationalInsurance, item.basis).toBeCloseTo(
        item.national_insurance,
        2
      );
    }
  );

  it('matches the weekly National Insurance example', () => {
    const example = golden.weekly_national_insurance;
    const annual = pay(example.weekly_pay * 52, 0, 'net_pay').nationalInsurance;
    expect(
      Math.abs(annual / 52 - example.weekly_national_insurance)
    ).toBeLessThan(0.01);
  });

  it.each(golden.lump_sum_allowance)(
    'limits tax-free cash on $paid with $already_used used',
    (item: any) => {
      const unlimited = 10_000_000;
      const used = item.already_used;
      expect(taxFreePart(unlimited, used), item.basis).toBe(item.available);
      const taxFree = taxFreePart(item.paid, used);
      expect(taxFree, item.basis).toBe(item.tax_free);
      expect(taxFreePart(unlimited, used + taxFree), item.basis).toBe(
        item.left_after
      );
    }
  );
});
