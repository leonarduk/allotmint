/**
 * Plain-English definitions of the retirement and pension terms used on the
 * Pension Forecast and Tax & Cash pages (#11890). Rendered on
 * /metrics-explained under `RETIREMENT_GLOSSARY_ANCHOR`, each entry at its own
 * `id`. Information only: nothing here is advice.
 */
export interface RetirementGlossaryEntry {
  /** Anchor on /metrics-explained. */
  id: string;
  /** i18n key suffix under metricsExplanation.sections.retirement. */
  key: string;
  title: string;
  detail: string;
}

export const RETIREMENT_GLOSSARY_ANCHOR = 'retirement-terms';

export const RETIREMENT_GLOSSARY: readonly RetirementGlossaryEntry[] = [
  {
    id: 'todays-money',
    key: 'todaysMoney',
    title: "Today's money (real vs nominal)",
    detail:
      "Figures in today's money (also called real terms) have inflation taken out, so they show what the amount would buy at today's prices. Nominal figures are the plain future numbers, which will look bigger but buy less. The forecast uses today's money so a number in 2040 can be compared with what you spend now.",
  },
  {
    id: 'annual-allowance',
    key: 'annualAllowance',
    title: 'Annual allowance',
    detail:
      'The most that can be paid into your pensions in one tax year (from you, your employer and tax relief together) while still getting tax relief. It can be lower for high earners, and for anyone who has already drawn pension money flexibly. Paying in more can lead to a tax charge.',
  },
  {
    id: 'lump-sum-allowance',
    key: 'lumpSumAllowance',
    title: 'Lump sum allowance',
    detail:
      'A lifetime limit on how much tax-free cash you can take from your pensions. Once the tax-free cash you have taken reaches it, further withdrawals are taxed as income. The current limit is shown on the forecast page assumptions.',
  },
  {
    id: 'tax-free-cash',
    key: 'taxFreeCash',
    title: 'Tax-free cash',
    detail:
      'Usually up to 25% of a pension pot can be taken without income tax, up to the lump sum allowance. It can be taken all at once or in stages alongside each withdrawal. The rest of the pot is taxed as income when you take it.',
  },
  {
    id: 'drawdown-order',
    key: 'drawdownOrder',
    title: 'Drawdown order',
    detail:
      'The order in which you spend from different pots in retirement, for example savings first, then pensions, or pension up to the personal allowance first. The order changes how much tax is paid and how long each pot lasts. The forecast lets you choose an order and shows the result; it does not say which is best.',
  },
  {
    id: 'sequence-of-returns-risk',
    key: 'sequenceRisk',
    title: 'Sequence-of-returns risk',
    detail:
      'Poor investment returns early in retirement hurt more than the same returns later, because you are withdrawing money while the pot is down and it has less left to recover. Two people with the same average return can end up with very different pots depending on the order the good and bad years arrive. A forecast with one steady growth rate hides this.',
  },
  {
    id: 'state-pension-age',
    key: 'statePensionAge',
    title: 'State Pension age',
    detail:
      'The age from which the State Pension is paid. It depends on your date of birth and has been rising, so check yours on GOV.UK. It is different from the age you can first access a private pension.',
  },
  {
    id: 'pension-access-age',
    key: 'pensionAccessAge',
    title: 'Pension access age',
    detail:
      'The earliest age you can start taking money from a private pension (a SIPP or workplace pension). It is set by law, has been rising, and is not the same as State Pension age.',
  },
  {
    id: 'runway',
    key: 'runway',
    title: 'Runway',
    detail:
      "Today's balances divided by the household budget's current monthly spending (the budget lines being paid now), shown in months (with years in brackets), with or without pension pots. It assumes no growth, tax or income, so it is a cautious floor and not a projection of how long your money will last. For that judgement, see the verdict on the Pension Forecast.",
  },
  {
    id: 'defined-contribution',
    key: 'definedContribution',
    title: 'Defined contribution pension',
    detail:
      'A pension where the money paid in is invested in your name, such as a SIPP or most workplace pensions. What you get depends on how much was paid in, how the investments did and the charges. A defined benefit pension instead pays a set income based on salary and years of service.',
  },
  {
    id: 'relief-at-source',
    key: 'reliefAtSource',
    title: 'Relief at source',
    detail:
      'A way of getting tax relief: your contribution comes out of pay after income tax, and the pension provider claims basic-rate relief from HMRC and adds it to your pot. Any higher-rate relief due has to be claimed from HMRC.',
  },
  {
    id: 'net-pay',
    key: 'netPay',
    title: 'Net pay arrangement',
    detail:
      'A way of getting tax relief: your employer takes your contribution from pay before working out income tax, so relief at your own rate happens through payroll. National Insurance is still charged on that pay.',
  },
  {
    id: 'salary-sacrifice',
    key: 'salarySacrifice',
    title: 'Salary sacrifice',
    detail:
      'You agree to a lower salary and your employer pays the difference into your pension, so it is not charged income tax or National Insurance. From April 2029 only the first £2,000 a year avoids National Insurance. A lower salary can affect borrowing and some benefits.',
  },
];
