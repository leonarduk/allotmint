import { describe, expect, it } from 'vitest';

import {
  monthlyContributions,
  taperedAllowance,
} from '@/utils/pensionContributions';

describe('monthlyContributions', () => {
  it('uses the monthly amounts unless a percentage is chosen', () => {
    expect(
      monthlyContributions({ monthly_savings: 400, savings_percent: 50 })
    ).toMatchObject({ own: 400, employer: 150, needsSalary: false });
  });

  it('takes each percentage from gross salary', () => {
    expect(
      monthlyContributions({
        current_salary_annual: 48000,
        savings_basis: 'percent',
        savings_percent: 12.5,
        employer_contribution_monthly: 200,
      })
    ).toMatchObject({ own: 500, employer: 200, capped: false });
  });

  it('needs a salary before a percentage means anything', () => {
    expect(monthlyContributions({ employer_basis: 'percent' })).toMatchObject({
      employer: 0,
      needsSalary: true,
    });
  });

  it('keeps the two within the annual allowance', () => {
    expect(
      monthlyContributions({
        current_salary_annual: 120000,
        savings_basis: 'percent',
        savings_percent: 40,
        employer_basis: 'percent',
        employer_percent: 20,
      })
    ).toMatchObject({ own: 4000, employer: 1000, capped: true });
  });
});

describe('taperedAllowance', () => {
  const contributions = (
    salary: number,
    own: number,
    employer: number,
    method?: 'net_pay' | 'salary_sacrifice' | 'relief_at_source'
  ) =>
    taperedAllowance({
      current_salary_annual: salary,
      monthly_savings: own / 12,
      employer_contribution_monthly: employer / 12,
      pension_method: method,
    });

  it.each(['net_pay', 'relief_at_source'] as const)(
    'takes %s contributions off threshold income only',
    (method) => {
      expect(contributions(290000, 60000, 0, method)).toEqual({
        thresholdIncome: 230000,
        adjustedIncome: 290000,
        allowance: 45000,
        contributions: 60000,
        excess: 15000,
      });
      // Enough own contributions bring threshold income down to the limit.
      expect(contributions(255000, 55000, 12000, method)).toBeNull();
    }
  );

  it('adds salary sacrifice back into threshold income', () => {
    expect(
      contributions(255000, 55000, 12000, 'salary_sacrifice')
    ).toMatchObject({
      thresholdIncome: 255000,
      adjustedIncome: 267000,
      allowance: 56500,
      excess: 10500,
    });
  });

  it('needs both incomes to be over their limits', () => {
    expect(contributions(200000, 0, 70000)).toBeNull();
    expect(contributions(230000, 0, 30000)).toBeNull();
    expect(contributions(230000, 0, 30002)).toMatchObject({
      allowance: 59999,
      excess: 0,
    });
  });

  it('never goes below the minimum allowance', () => {
    expect(contributions(500000, 12000, 0)).toMatchObject({
      allowance: 10000,
      excess: 2000,
    });
  });

  it('reports requested contributions, which the page caps separately', () => {
    const settings = {
      current_salary_annual: 250000,
      employer_basis: 'percent' as const,
      employer_percent: 50,
      monthly_savings: 0,
    };
    expect(taperedAllowance(settings)).toMatchObject({
      adjustedIncome: 375000,
      allowance: 10000,
      contributions: 125000,
    });
    // The forecast projects the capped figure: £5,000 a month, £60,000 a year.
    const capped = monthlyContributions(settings);
    expect(capped.employer).toBe(5000);
    expect((capped.own + capped.employer) * 12).toBe(60000);
    expect(capped.capped).toBe(true);
  });

  it('never lets own contributions above the cap hide a taper', () => {
    expect(contributions(290000, 120000, 0)).toMatchObject({
      thresholdIncome: 230000,
      allowance: 45000,
      contributions: 120000,
      excess: 75000,
    });
  });

  it('cannot judge without a salary', () => {
    expect(taperedAllowance({ monthly_savings: 5000 })).toBeNull();
  });
});
