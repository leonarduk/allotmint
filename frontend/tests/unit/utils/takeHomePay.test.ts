import { describe, expect, it } from 'vitest';

import {
  pensionIncomeTax,
  takeHomePay,
  type PayInput,
} from '@/utils/takeHomePay';

const pay = (patch: Partial<PayInput>) =>
  takeHomePay({
    gross: 60000,
    contribution: 0,
    method: 'net_pay',
    paysNationalInsurance: true,
    year: 2026,
    ...patch,
  });

describe('takeHomePay', () => {
  it('deducts income tax and National Insurance', () => {
    const result = pay({});
    expect(result.incomeTax).toBeCloseTo(11432);
    expect(result.nationalInsurance).toBeCloseTo(3210.6);
    expect(result.takeHome).toBeCloseTo(45357.4);
  });

  it('takes nothing from pay below the thresholds', () => {
    expect(pay({ gross: 10000 }).takeHome).toBe(10000);
  });

  it('withdraws the personal allowance above £100,000', () => {
    expect(pay({ gross: 110000 }).incomeTax).toBeCloseTo(33432);
  });

  it('charges the additional rate above £125,140', () => {
    const result = pay({ gross: 160000 });
    expect(result.incomeTax).toBeCloseTo(58203);
    expect(result.nationalInsurance).toBeCloseTo(5210.6);
  });

  it('relieves a net pay contribution from income tax only', () => {
    const result = pay({ contribution: 6000 });
    expect(result.pension).toBe(6000);
    expect(result.incomeTax).toBeCloseTo(9032);
    expect(result.takeHome).toBeCloseTo(41757.4);
  });

  it('costs the same at source, with the relief claimed back', () => {
    const result = pay({ contribution: 6000, method: 'relief_at_source' });
    expect(result.pension).toBe(4800);
    expect(result.incomeTax).toBeCloseTo(10232);
    expect(result.takeHome).toBeCloseTo(41757.4);
  });

  it('extends the bands by the gross contribution at source', () => {
    // £80,000 is wholly higher rate at the margin: £6,000 gross costs £4,800
    // from pay and a further 20% of £6,000 comes off the tax bill.
    const without = pay({ gross: 80000 });
    const relieved = pay({
      gross: 80000,
      contribution: 6000,
      method: 'relief_at_source',
    });
    expect(without.incomeTax - relieved.incomeTax).toBeCloseTo(1200);
    expect(without.takeHome - relieved.takeHome).toBeCloseTo(3600);
  });

  it('tapers the allowance on income net of the gross contribution at source', () => {
    // £6,000 includes relief; £4,800 leaves pay. Adjusted net income is
    // £110,000 - £6,000 = £104,000, so the allowance is £10,570. At source the
    // whole salary stays taxable: £110,000 - £10,570 = £99,430, of which the
    // extended £43,700 band is basic rate and £55,730 is higher rate.
    const result = pay({
      gross: 110000,
      contribution: 6000,
      method: 'relief_at_source',
    });
    expect(result.pension).toBe(4800);
    expect(result.incomeTax).toBeCloseTo(31032);
    expect(result.takeHome).toBeCloseTo(69957.4);
  });

  it('caps an at source contribution at the salary', () => {
    // 80% of the capped £60,000 leaves pay. Tax (all at basic rate in the
    // extended band) and NI are still due, so take-home is below zero.
    const result = pay({ contribution: 70000, method: 'relief_at_source' });
    expect(result.pension).toBe(48000);
    expect(result.incomeTax).toBeCloseTo(9486);
    expect(result.takeHome).toBeCloseTo(-696.6);
  });

  it('also saves National Insurance through salary sacrifice', () => {
    const result = pay({ contribution: 6000, method: 'salary_sacrifice' });
    expect(result.nationalInsurance).toBeCloseTo(3090.6);
  });

  it('limits the National Insurance saving on sacrifice from 2029', () => {
    const result = pay({
      contribution: 6000,
      method: 'salary_sacrifice',
      year: 2029,
    });
    expect(result.nationalInsurance).toBeCloseTo(3170.6);
  });

  it('charges no National Insurance from State Pension age', () => {
    expect(pay({ paysNationalInsurance: false }).nationalInsurance).toBe(0);
  });

  it('never deducts a contribution larger than the salary', () => {
    expect(pay({ gross: 0, contribution: 3000 }).takeHome).toBe(0);
  });
});

describe('pensionIncomeTax', () => {
  const noPay = { gross: 0, contribution: 0, method: 'net_pay' as const };

  it('charges income tax above the personal allowance', () => {
    expect(pensionIncomeTax(noPay, 12570)).toBe(0);
    expect(pensionIncomeTax(noPay, 62548)).toBeCloseTo(12451.2);
  });

  it('taxes a pension at the rate the salary has reached', () => {
    const pay = { gross: 60000, contribution: 0, method: 'net_pay' as const };
    expect(pensionIncomeTax(pay, 10000)).toBeCloseTo(4000);
  });
});
