// Official guidance behind the retirement timeline (#12081), kept here so the
// links are not repeated in each locale. The pages state the rules themselves;
// the app's copy names no age that a change in the law would move.

export const OFFICIAL_GUIDANCE_URLS = {
  pensionAccess:
    'https://www.gov.uk/early-retirement-pension/personal-and-workplace-pensions',
  statePensionClaim: 'https://www.gov.uk/new-state-pension/how-to-claim',
  // The "Check this elsewhere" card (#12133). No query strings: a link must
  // never carry owner data. MoneyHelper refuses automated fetches, so check
  // its two addresses in a browser.
  statePensionForecast: 'https://www.gov.uk/check-state-pension',
  niRecord: 'https://www.gov.uk/check-national-insurance-record',
  pensionWise:
    'https://www.moneyhelper.org.uk/en/pensions-and-retirement/pension-wise',
  // States who can book a Pension Wise appointment.
  pensionWiseEligibility:
    'https://www.gov.uk/plan-retirement-income/get-financial-advice',
  moneyHelper: 'https://www.moneyhelper.org.uk/en',
  fcaRegister: 'https://register.fca.org.uk/',
  lifeExpectancy:
    'https://www.ons.gov.uk/peoplepopulationandcommunity/healthandsocialcare/healthandlifeexpectancies/articles/lifeexpectancycalculator/2019-06-07',
} as const;
