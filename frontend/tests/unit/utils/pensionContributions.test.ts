import { describe, expect, it } from 'vitest';

import { monthlyContributions } from '@/utils/pensionContributions';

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
