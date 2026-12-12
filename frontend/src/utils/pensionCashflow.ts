import type {
  PensionAnnuity,
  PensionDbScheme,
  PensionForecastResponse,
  PensionLumpSum,
  PensionOtherIncome,
} from '../api';
import {
  pensionIncomeTax,
  takeHomePay,
  type PensionMethod,
} from './takeHomePay';
import {
  drawPots,
  growPots,
  passOnPots,
  startingPots,
  grossForTaxable,
  takeTaxFreeCash,
  type Pot,
} from './pensionPots';
import {
  annuityFactor,
  buyAnnuity,
  type AnnuityPurchase,
} from './pensionAnnuity';
import { DEFAULT_DRAWDOWN, type Drawdown } from './drawdown';
import { expenseItemAnnual, monthlyExpenses, type Budget } from './expenses';
import { otherIncomeIn, type OtherIncomeYear } from './pensionOtherIncome';

export type CashflowPerson = {
  owner: string;
  name: string;
  forecast: PensionForecastResponse;
  /** Gross pay before tax, received until retirement. */
  salaryGross?: number;
  /** This person's own pension contribution while working. */
  contributionAnnual: number;
  pensionMethod: PensionMethod;
  lumpSums?: PensionLumpSum[];
  otherIncome?: PensionOtherIncome[];
  /**
   * The saved DB schemes, so the results can list each one and its start age,
   * and pay any survivor's share to the partner once this plan ends.
   */
  dbPensions?: PensionDbScheme[];
  /**
   * Bought from this person's own pot; paid until their plan ends, then any
   * joint-life share to the partner.
   */
  annuity?: PensionAnnuity;
};

/** `ended` is past the age the person planned until. */
export type CashflowStatus = 'working' | 'retired' | 'ended';

export type CashflowEntry = {
  age: number;
  /** Take-home salary, pension income and other income, after tax. */
  income: number;
  /** Income tax estimated on this year's pension income. */
  tax: number;
  /** Pension pot withdrawals this year that are free of income tax. */
  taxFreeDrawn: number;
  /** Pension pot withdrawals this year that are taxed as income. */
  taxableDrawn: number;
  status: CashflowStatus;
  /** True once a pot this person draws can no longer pay its yearly amount. */
  potEmpty: boolean;
  /** Annuity paid this year before tax; absent when there is none. */
  annuityIncome?: number;
  /** State Pension received this year, before tax. */
  statePension?: number;
  /** Defined benefit income received this year, before tax. */
  definedBenefit?: number;
  /** Other income received this year, before tax; absent when there is none. */
  otherIncome?: number;
  /**
   * A partner's defined benefit survivor's pension received this year, before
   * tax; absent when there is none. Not part of `definedBenefit`.
   */
  survivorDb?: number;
  /**
   * A partner's joint-life annuity share received this year, before tax;
   * absent when there is none. Already part of `annuityIncome`.
   */
  survivorAnnuity?: number;
};

/** One item of a year's money in or out. */
export type CashflowLine = {
  /** Money in or money out. */
  direction: 'income' | 'outgoing';
  /** Whose line it is; null when the household shares it. */
  person: string | null;
  /** What it is, as the year download names it. */
  item: string;
  /** Pounds for the year, in the same part-year and survivor basis as the row. */
  amount: number;
};

export type CashflowRow = {
  year: number;
  people: CashflowEntry[];
  total: number;
  lumpSum: number;
  /** Null while someone is working and no current expenses are known. */
  spending: number | null;
  /** Income and lump sums less spending; null when either side is unknown. */
  net: number | null;
  /** Savings at the start plus each `net`; null from the first year without one. */
  balance: number | null;
  /** Growth added to `balance` this year; absent when savings are held flat. */
  savingsGrowth?: number;
  /** Savings drawn this year to cover spending; not counted as income. */
  savingsUsed: number;
  /** Pension pot withdrawals this year, household total, free of income tax. */
  taxFreeDrawn: number;
  /** Pension pot withdrawals this year, household total, taxed as income. */
  taxableDrawn: number;
  /** Total defined contribution pot balance left after this year's draw. */
  pensionPot: number;
  /** The part of `pensionPot` that can be drawn this year (past access age). */
  drawablePot: number;
  /** Each owner's own pot balance left, so the chart can stack them separately. */
  pensionPots: Array<{ owner: string; balance: number }>;
  /**
   * Income less spending once anyone has stopped; null when not comparable.
   * Savings are not income, so a year funded from savings still reads as a
   * shortfall here; `savingsUsed` says how much of it savings paid.
   */
  gap: number | null;
  /** True when one of a couple is past their plan and spending drops. */
  survivor: boolean;
  /** Whose pension pot first falls short this year. */
  emptied: string[];
  /** Every item behind the year's money in and out, for the year download. */
  lines: CashflowLine[];
  /** Household annuity income before tax; absent when there is none. */
  annuityIncome?: number;
  /** Annuities bought this year; absent when there are none. */
  annuityPurchases?: AnnuityPurchase[];
  /** Household other income before tax; absent when there is none. */
  otherIncome?: number;
  /** Paid into pots from earnings after retirement; absent when nothing is. */
  potContributions?: number;
};

/** Share of household spending that continues after the first plan ends. */
export const SURVIVOR_SPENDING_SHARE = 2 / 3;

/** The date the person reaches their planned retirement age. */
export function retirementDate(dob: string, retirementAge: number): Date {
  const [year, month, day] = dob.split('-').map(Number);
  return new Date(year + retirementAge, month - 1, day);
}

const birthYear = (person: CashflowPerson) =>
  retirementDate(person.forecast.dob, 0).getFullYear();

/**
 * The age the person turns in `year`, which is the forecast row that year uses.
 * Keying rows by the birthday rather than by the age on the day the page is
 * opened keeps them lined up with the retirement date above the table (#11568).
 */
export const ageIn = (person: CashflowPerson, year: number) =>
  year - birthYear(person);

/** The day the State Pension starts, when the API gives the legislated date. */
function statePensionStart(person: CashflowPerson): Date | null {
  const date = person.forecast.state_pension_date;
  if (!date) return null;
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** The part of a calendar year still to come, and its share of the year. */
type YearWindow = { start: Date; end: Date; days: number; share: number };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days between two midnights, so daylight saving cannot skew a part year. */
const daysBetween = (start: Date, end: Date) =>
  Math.round((end.getTime() - start.getTime()) / DAY_MS);

function yearWindow(year: number, today?: Date): YearWindow {
  const january = new Date(year, 0, 1);
  const end = new Date(year + 1, 0, 1);
  const start =
    today && today.getFullYear() === year
      ? new Date(year, today.getMonth(), today.getDate())
      : january;
  const days = daysBetween(january, end);
  return { start, end, days, share: daysBetween(start, end) / days };
}

/** The share of a year from `start` onwards, so a mid-year start pays a part year. */
function shareFrom(window: YearWindow, start: Date): number {
  const from = Math.max(window.start.getTime(), start.getTime());
  const days = daysBetween(new Date(from), window.end);
  return Math.max(0, Math.min(1, days / window.days));
}

function timelineIn(person: CashflowPerson, year: number) {
  const age = ageIn(person, year);
  const entry = person.forecast.forecast.find((item) => item.age === age);
  const status: CashflowStatus = !entry
    ? 'ended'
    : year >= birthYear(person) + person.forecast.retirement_age
      ? 'retired'
      : 'working';
  // The forecast series holds State Pension and defined benefit income only.
  return {
    age,
    status,
    pension: entry?.income ?? 0,
    statePension: entry?.state_pension_income,
    definedBenefit: entry?.defined_benefit_income,
  };
}

type Timeline = ReturnType<typeof timelineIn>;

/** Pay while working, before any tax on pensions received alongside it. */
function payIn(person: CashflowPerson, at: Timeline, year: number) {
  const working = at.status === 'working';
  const input = {
    gross: working ? (person.salaryGross ?? 0) : 0,
    contribution: working ? person.contributionAnnual : 0,
    method: person.pensionMethod,
    paysNationalInsurance:
      at.age < (person.forecast.state_pension_age ?? Infinity),
    year,
  };
  const takeHome =
    working && person.salaryGross !== undefined ? takeHomePay(input) : null;
  return { input, takeHome };
}

/** State Pension and defined benefit income for the year, and each part. */
type PensionIn = {
  total: number;
  state: number;
  defined: number;
  /** Added once the year's purchases are made; part of `total`. */
  annuity?: number;
  /** A partner's schemes' survivor's pensions; part of `total`. */
  survivorDb?: number;
  /** A partner's joint-life annuity share; part of `total` and `annuity`. */
  survivorAnnuity?: number;
};

function pensionIn(
  person: CashflowPerson,
  at: Timeline,
  window: YearWindow
): PensionIn {
  // The API now splits the row into State Pension and defined benefit income,
  // including the pro-rated State Pension start year. Use that split rather
  // than inferring it from the whole-year age, which understated a DB member's
  // starting-year income.
  if (at.statePension !== undefined || at.definedBenefit !== undefined) {
    // Either split field means the API supplied the breakdown; a missing half
    // is no income of that kind, not a reason to fall back to the whole row.
    return {
      total: ((at.statePension ?? 0) + (at.definedBenefit ?? 0)) * window.share,
      state: (at.statePension ?? 0) * window.share,
      defined: (at.definedBenefit ?? 0) * window.share,
    };
  }
  const annual = person.forecast.state_pension_annual ?? 0;
  const inSeries = at.age >= (person.forecast.state_pension_age ?? Infinity);
  const start = statePensionStart(person);
  const defined = Math.max(at.pension - (inSeries ? annual : 0), 0);
  const state =
    start === null
      ? (inSeries ? annual : 0) * window.share
      : annual * shareFrom(window, start);
  return { total: defined * window.share + state, state, defined };
}

type YearBase = {
  person: CashflowPerson;
  age: number;
  status: CashflowStatus;
  pay: ReturnType<typeof payIn>;
  pension: PensionIn;
  other: OtherIncomeYear;
  whole: number;
  share: number;
  /** One line per survivor's pension received, for the year download. */
  survivorLines?: CashflowLine[];
};

/**
 * A person can draw their own pot only once retired and old enough to access
 * it. Retiring earlier leaves the pot to grow until the access age (#11608).
 */
function canDrawOwnPot(base: YearBase): boolean {
  const accessAge = base.person.forecast.pension_access_age;
  return (
    base.status === 'retired' &&
    (accessAge === null || accessAge === undefined || base.age >= accessAge)
  );
}

type Draw = {
  paid: number;
  taxable: number;
  potEmpty: boolean;
  emptied: string[];
};

const emptyDraw = (): Draw => ({
  paid: 0,
  taxable: 0,
  potEmpty: false,
  emptied: [],
});

const mergeDraw = (left: Draw, right: Draw): Draw => ({
  paid: left.paid + right.paid,
  taxable: left.taxable + right.taxable,
  potEmpty: left.potEmpty || right.potEmpty,
  emptied: [...left.emptied, ...right.emptied],
});

function yearBase(
  person: CashflowPerson,
  at: Timeline,
  year: number,
  window: YearWindow,
  accessed: boolean
): YearBase {
  const pay = payIn(person, at, year);
  return {
    person,
    age: at.age,
    status: at.status,
    pay,
    other: otherIncomeIn(person.otherIncome, {
      year,
      age: at.age,
      retired: at.status === 'retired',
      paysNationalInsurance: pay.input.paysNationalInsurance,
      accessed,
    }),
    pension: pensionIn(person, at, window),
    // Tax the part of a year at the whole year's rate, so its row stays in
    // proportion to the year it belongs to (#11568).
    whole: window.share > 0 ? 1 / window.share : 0,
    share: window.share,
  };
}

function personEntry(
  base: YearBase,
  draw: Draw,
  pots: Pot[],
  personalAllowance: number
): CashflowEntry & { emptied: string[]; lines: CashflowLine[] } {
  const { person, age, status, pay, pension, other, whole, share } = base;
  if (status === 'ended') {
    return {
      age,
      status,
      income: 0,
      tax: 0,
      taxFreeDrawn: 0,
      taxableDrawn: 0,
      potEmpty: false,
      emptied: [],
      lines: [],
    };
  }
  const tax =
    pensionIncomeTax(
      { ...pay.input, personalAllowance },
      (pension.total + draw.taxable) * whole + other.taxable
    ) * share;
  const otherNet =
    (other.gross - other.nationalInsurance - other.contribution) * share;
  return {
    age,
    status,
    income:
      (pay.takeHome?.takeHome ?? 0) * share +
      otherNet +
      pension.total +
      draw.paid -
      tax,
    tax,
    taxFreeDrawn: draw.paid - draw.taxable,
    taxableDrawn: draw.taxable,
    potEmpty:
      draw.potEmpty ||
      pots.some((pot) => pot.holder === person.owner && pot.empty),
    ...(pension.annuity ? { annuityIncome: pension.annuity } : {}),
    statePension: pension.state,
    definedBenefit: pension.defined,
    ...(other.gross ? { otherIncome: other.gross * share } : {}),
    ...(pension.survivorDb ? { survivorDb: pension.survivorDb } : {}),
    ...(pension.survivorAnnuity
      ? { survivorAnnuity: pension.survivorAnnuity }
      : {}),
    emptied: draw.emptied,
    lines: personLines(base, draw, tax),
  };
}

/** What a saved defined benefit scheme is called in the year download. */
const dbSchemeName = (scheme: PensionDbScheme) =>
  scheme.name?.trim()
    ? `DB pension - ${scheme.name.trim()}`
    : `DB pension (from ${scheme.normal_retirement_age})`;

/** One line per saved scheme, from the year its own retirement age is reached. */
function dbSchemeLines(
  person: CashflowPerson,
  age: number,
  share: number
): CashflowLine[] {
  return (person.dbPensions ?? [])
    .filter((scheme) => age >= scheme.normal_retirement_age)
    .map((scheme) => ({
      direction: 'income' as const,
      person: person.name,
      item: dbSchemeName(scheme),
      amount: scheme.annual_income_gbp * share,
    }))
    .filter((line) => Math.abs(line.amount) >= 0.005);
}

/** Every item behind a person's income this year, including the tax taken. */
function personLines(base: YearBase, draw: Draw, tax: number): CashflowLine[] {
  const { person, age, pay, pension, share } = base;
  const lines: CashflowLine[] = [];
  const add = (item: string, amount: number) => {
    if (Math.abs(amount) >= 0.005) {
      lines.push({ direction: 'income', person: person.name, item, amount });
    }
  };
  // Gross pay less what is taken before it arrives nets to the row's income.
  if (pay.takeHome) {
    add('Salary gross', pay.input.gross * share);
    add('Pension contribution', -pay.takeHome.pension * share);
    add('Income tax on salary', -pay.takeHome.incomeTax * share);
    add('National Insurance', -pay.takeHome.nationalInsurance * share);
  }
  add('State Pension', pension.state);
  const schemes = dbSchemeLines(person, age, share);
  lines.push(...schemes);
  // A forecast can hold defined benefit income that the saved schemes no
  // longer name, such as one removed after the forecast was cached. Show the
  // difference as its own line rather than losing it from the total.
  const named = schemes.reduce((sum, scheme) => sum + scheme.amount, 0);
  add(
    schemes.length ? 'DB pension (other)' : 'DB pension',
    pension.defined - named
  );
  add('Annuity', (pension.annuity ?? 0) - (pension.survivorAnnuity ?? 0));
  lines.push(...(base.survivorLines ?? []));
  add('DC pot draw - tax-free', draw.paid - draw.taxable);
  add('DC pot draw - taxable', draw.taxable);
  base.other.lines.forEach((line) => add(line.item, line.amount * share));
  add(
    base.other.taxable
      ? 'Income tax on pensions and other income'
      : 'Income tax on pensions',
    -tax
  );
  return lines;
}

/** Spendable pot balance a person can draw from this year. */
function potBalanceFor(pots: Pot[], holder: string, canDraw: boolean): number {
  return pots
    .filter(
      (pot) =>
        pot.holder === holder &&
        !pot.empty &&
        (canDraw || pot.passedAtAge !== null)
    )
    .reduce((sum, pot) => sum + Math.max(pot.balance, 0), 0);
}

const lumpSumsIn = (people: CashflowPerson[], year: number) =>
  people
    .flatMap((person) => person.lumpSums ?? [])
    .filter((lump) => lump.year === year)
    .reduce((sum, lump) => sum + lump.amount, 0);

type Household = {
  people: CashflowPerson[];
  retirementSpending: number;
  /** Current spending, a month at a time or as the budget whose lines can end. */
  current?: Budget | number;
  /** The day the table is built; the current year counts only the rest of it. */
  today?: Date;
  /** Scales every year's spending, for a what-if; 1 when omitted. */
  spendingFactor?: number;
  /** Scales every pot once, in `year`, for a what-if market fall. */
  potFall?: { year: number; factor: number };
  pots: Pot[];
  drawdown: Drawdown;
  /** Annuities already bought, with the year of purchase. */
  annuities: Map<string, AnnuityPurchase & { year: number }>;
  /** Who has drawn taxable money from a pension, which lowers their allowance. */
  accessed: Set<string>;
};

/** What the household spends a year now, leaving out lines that have ended. */
function currentSpendingIn(household: Household, year: number): number | null {
  const { current } = household;
  if (current === undefined) return null;
  const monthly =
    typeof current === 'number' ? current : monthlyExpenses(current, year);
  return monthly === undefined ? null : monthly * 12;
}

/** What the household spends this year before the survivor and part-year shares. */
function spendingBasis(
  household: Household,
  working: boolean,
  year: number
): { total: number | null; lines: CashflowLine[] } {
  const { current } = household;
  const items =
    typeof current === 'object' ? (current.expense_items ?? []) : [];
  // A budget kept as line items is the household's spending in every year, so
  // a retirement year is still the itemised budget: a mortgage stops when the
  // mortgage does, rather than the whole budget giving way to one figure.
  if (items.length > 0) {
    return {
      total: currentSpendingIn(household, year),
      lines: items
        .filter((item) => expenseItemAnnual(item, year) !== 0)
        .map((item) => ({
          direction: 'outgoing' as const,
          person: null,
          item: item.label,
          amount: expenseItemAnnual(item, year),
        })),
    };
  }
  const total = working
    ? currentSpendingIn(household, year)
    : household.retirementSpending;
  if (total === null) return { total, lines: [] };
  return {
    total,
    lines: [
      {
        direction: 'outgoing',
        person: null,
        item: working ? 'Household spending' : 'Retirement spending',
        amount: total,
      },
    ],
  };
}

function spendingIn(
  household: Household,
  statuses: CashflowStatus[],
  window: YearWindow,
  year: number
) {
  const working = statuses.some((status) => status === 'working');
  const survivor =
    statuses.some((status) => status === 'ended') &&
    statuses.some((status) => status !== 'ended');
  const share = survivor ? SURVIVOR_SPENDING_SHARE : 1;
  const basis = spendingBasis(household, working, year);
  const scale = share * window.share * (household.spendingFactor ?? 1);
  return {
    survivor,
    spending: basis.total === null ? null : basis.total * scale,
    lines: basis.lines.map((line) => ({
      ...line,
      amount: line.amount * scale,
    })),
  };
}

/**
 * What a working person's own pot is worth at the end of `year`, from the
 * forecast's year-by-year path to retirement. The pot itself stays at its
 * retirement-date value, which is what the draws start from; only the figure
 * shown is the path's. Null when the pot is not theirs to show this way (no
 * path from an older API, or passed on) and the pot's own balance applies.
 */
function workingBalance(
  pot: Pot,
  people: CashflowPerson[],
  statuses: CashflowStatus[],
  year: number
): number | null {
  const at = people.findIndex((person) => person.owner === pot.owner);
  if (at < 0 || statuses[at] !== 'working' || pot.passedAtAge !== null) {
    return null;
  }
  const entry = people[at].forecast.pot_path?.find(
    (item) => item.year === year
  );
  return entry === undefined ? null : entry.pot_gbp;
}

type BandFill = {
  bases: YearBase[];
  draws: Draw[];
  pots: Pot[];
  window: YearWindow;
  allowance: number;
  spending: number;
  lumpSum: number;
};

/** The pots a person can draw this year that still hold money. */
const drawablePots = (pots: Pot[], base: YearBase): Pot[] =>
  base.status === 'ended'
    ? []
    : pots.filter(
        (pot) =>
          pot.holder === base.person.owner &&
          !pot.empty &&
          pot.balance > 0 &&
          (pot.passedAtAge !== null || canDrawOwnPot(base))
      );

/**
 * A year's taxable income at the annual rate: State Pension, defined benefit
 * income, pension draws so far and any pay.
 */
function taxableIncome(base: YearBase, draw: Draw): number {
  const { gross, contribution, method } = base.pay.input;
  const pay = gross - (method === 'relief_at_source' ? 0 : contribution);
  return (
    Math.max(pay, 0) +
    (base.pension.total + draw.taxable) * base.whole +
    base.other.taxable
  );
}

/**
 * Draw up to `wanted` for one person without taking their taxable income over
 * `limit`. An unlimited `wanted` fills the band, and then leaves alone a
 * passed-on pot whose draws are tax-free, as they never use the band.
 */
function drawWithin(
  fill: BandFill,
  i: number,
  limit: number,
  wanted: number
): number {
  const { bases, draws, pots, window } = fill;
  const base = bases[i];
  let left = wanted;
  for (const pot of drawablePots(pots, base)) {
    const room =
      Math.max(0, limit - taxableIncome(base, draws[i])) * base.share;
    const amount = Math.min(grossForTaxable(pot, room), left);
    if (!Number.isFinite(amount) || amount <= 0.005) continue;
    const more = drawPots(
      [pot],
      base.person.owner,
      canDrawOwnPot(base),
      window.share,
      amount,
      false
    );
    draws[i] = mergeDraw(draws[i], more);
    left -= more.paid;
  }
  return wanted - left;
}

/** Spending not yet met by income and this year's lump sums. */
function unmetSpending(fill: BandFill): number {
  const { bases, draws, pots, allowance, spending, lumpSum } = fill;
  const income = bases.reduce(
    (sum, base, i) => sum + personEntry(base, draws[i], pots, allowance).income,
    0
  );
  return spending - income - lumpSum;
}

/**
 * Before savings are touched, each person draws their pot up to the personal
 * allowance not already used by other taxable income. A draw never exceeds the
 * year's remaining spending need.
 */
function fillAllowance(fill: BandFill, limit: number): void {
  fill.bases.forEach((_, i) => {
    const remaining = unmetSpending(fill);
    if (remaining > 0.005) drawWithin(fill, i, limit, remaining);
  });
}

/**
 * Meet what spending still needs from pension taxed at the basic rate, shared
 * by pot size. The tax on each draw leaves part of the need unmet, so it is
 * repeated until the net income covers spending or the band or pots run out.
 */
function drawNeededInBand(fill: BandFill, limit: number): void {
  for (let pass = 0; pass < 30; pass += 1) {
    const need = unmetSpending(fill);
    if (need <= 0.005) return;
    const capacities = fill.bases.map((base, i) =>
      taxableIncome(base, fill.draws[i]) < limit - 0.005
        ? drawablePots(fill.pots, base).reduce(
            (sum, pot) => sum + pot.balance,
            0
          )
        : 0
    );
    const capacity = capacities.reduce((sum, value) => sum + value, 0);
    if (capacity <= 0) return;
    let drawn = 0;
    capacities.forEach((own, i) => {
      if (own > 0) {
        drawn += drawWithin(fill, i, limit, (need * own) / capacity);
      }
    });
    if (drawn <= 0.005) return;
  }
}

/** The pension drawn ahead of savings under the chosen order. */
function drawBeforeSavings(fill: BandFill, drawdown: Drawdown): void {
  const { order, basicRateLimit, bandSurplus } = drawdown;
  if (order === 'savings_first') return;
  if (order === 'allowance_first') {
    fillAllowance(fill, fill.allowance);
  } else if (bandSurplus === 'save') {
    // What spending does not use shows as the year's net and joins savings.
    fill.bases.forEach((_, i) => {
      drawWithin(fill, i, basicRateLimit, Infinity);
    });
    // A tax-free passed-on pot still helps with any need left.
    fillAllowance(fill, basicRateLimit);
  } else {
    // Untaxed room first, so one person's allowance is not left unused.
    fillAllowance(fill, Math.min(fill.allowance, basicRateLimit));
    drawNeededInBand(fill, basicRateLimit);
  }
}

/**
 * Buy the person's annuity in the first year they are the chosen age and can
 * draw their own pot, then add the year's payment to their taxable pension
 * income, so it uses the allowance and basic-rate band before any draw. It
 * stops when their plan ends; any joint-life share then goes to the survivor
 * (`paySurvivorPensions`).
 */
function applyAnnuity(
  household: Household,
  base: YearBase,
  year: number
): AnnuityPurchase | null {
  const { annuity, owner, forecast } = base.person;
  if (!annuity || base.status === 'ended') return null;
  let bought: AnnuityPurchase | null = null;
  let held = household.annuities.get(owner);
  if (!held && base.age >= annuity.start_age && canDrawOwnPot(base)) {
    const pot = household.pots.find(
      (candidate) => candidate.owner === owner && !candidate.empty
    );
    bought = pot ? buyAnnuity(pot, annuity) : null;
    if (bought) {
      held = { ...bought, year };
      household.annuities.set(owner, held);
    }
  }
  if (!held) return bought;
  const factor = annuityFactor(
    annuity,
    forecast.inflation_pct ?? 0,
    year - held.year
  );
  const paid = held.annualAmount * factor * base.share;
  base.pension = {
    ...base.pension,
    total: base.pension.total + paid,
    annuity: paid,
  };
  return bought;
}

/**
 * A year of what `person`'s defined benefit schemes pay a surviving partner:
 * each scheme's `survivor_pct` of its yearly pension, in today's money, from
 * the year the person's plan ends, whatever the scheme's normal retirement
 * age: the share is used as entered. A scheme without one pays nothing on
 * (#12097).
 */
export function survivorDbIncome(person: CashflowPerson): number {
  return (person.dbPensions ?? []).reduce(
    (sum, scheme) =>
      sum + (scheme.annual_income_gbp * (scheme.survivor_pct ?? 0)) / 100,
    0
  );
}

/**
 * This year's joint-life share of `person`'s annuity, before the part-year
 * share: nothing unless it was bought before their plan ended (#12097). An
 * annuity not yet bought does not exist, so its whole pot passes to the
 * survivor instead (`passOnPots`), and the annuity panel reads "Not bought".
 */
function jointLifeIncome(
  household: Household,
  person: CashflowPerson,
  year: number
): number {
  const { annuity, owner, forecast } = person;
  const held = household.annuities.get(owner);
  if (!annuity?.joint_life_pct || !held) return 0;
  const factor = annuityFactor(
    annuity,
    forecast.inflation_pct ?? 0,
    year - held.year
  );
  return (held.annualAmount * factor * annuity.joint_life_pct) / 100;
}

/** What one ended plan pays its survivor this year, as download lines. */
function survivorLinesFor(
  household: Household,
  ended: CashflowPerson,
  survivor: CashflowPerson,
  year: number,
  share: number
): CashflowLine[] {
  const line = (item: string, amount: number): CashflowLine => ({
    direction: 'income',
    person: survivor.name,
    item,
    amount,
  });
  return [
    ...(ended.dbPensions ?? []).map((scheme) =>
      line(
        `Survivor's pension - ${scheme.name?.trim() || 'DB pension'} (from ${ended.name})`,
        ((scheme.annual_income_gbp * (scheme.survivor_pct ?? 0)) / 100) * share
      )
    ),
    line(
      `Joint-life annuity (from ${ended.name})`,
      jointLifeIncome(household, ended, year) * share
    ),
  ].filter((item) => item.amount >= 0.005);
}

/**
 * Once a plan ends, its defined benefit schemes' survivor's shares and any
 * joint-life annuity share are paid to the survivor and taxed as their pension
 * income (#12097). As with the pots, the first person whose plan has not ended
 * is the survivor, whether still working or retired: a scheme pays from the
 * member's death, and a working survivor's share is taxed on top of their pay.
 */
function paySurvivorPensions(
  household: Household,
  bases: YearBase[],
  year: number,
  share: number
): void {
  const survivor = bases.find((base) => base.status !== 'ended');
  if (!survivor) return;
  const ended = bases.filter((base) => base.status === 'ended');
  const db =
    ended.reduce((sum, base) => sum + survivorDbIncome(base.person), 0) * share;
  const annuity =
    ended.reduce(
      (sum, base) => sum + jointLifeIncome(household, base.person, year),
      0
    ) * share;
  if (db <= 0 && annuity <= 0) return;
  const { pension } = survivor;
  survivor.pension = {
    ...pension,
    total: pension.total + db + annuity,
    ...(db > 0 ? { survivorDb: db } : {}),
    ...(annuity > 0
      ? { survivorAnnuity: annuity, annuity: (pension.annuity ?? 0) + annuity }
      : {}),
  };
  survivor.survivorLines = ended.flatMap((base) =>
    survivorLinesFor(household, base.person, survivor.person, year, share)
  );
}

function cashflowYear(
  household: Household,
  year: number,
  savingsAvailable: number
): Omit<CashflowRow, 'balance'> {
  const { people, pots, drawdown } = household;
  const allowance = drawdown.personalAllowance;
  const window = yearWindow(year, household.today);
  const timelines = people.map((p) => timelineIn(p, year));
  passOnPots(
    pots,
    people.map((p, i) => ({ owner: p.owner, ...timelines[i] }))
  );
  // Before the year's draws, so the draws and growth start from the lower pot.
  if (year === household.potFall?.year) {
    for (const pot of pots) pot.balance *= household.potFall.factor;
  }
  const statuses = timelines.map((timeline) => timeline.status);
  const lumpSum = lumpSumsIn(people, year);
  const {
    survivor,
    spending,
    lines: spendingLines,
  } = spendingIn(household, statuses, window, year);
  const bases = people.map((p, i) =>
    yearBase(p, timelines[i], year, window, household.accessed.has(p.owner))
  );
  const draws = bases.map(() => emptyDraw());
  const salariesKnown = statuses.every(
    (status, i) => status !== 'working' || people[i].salaryGross !== undefined
  );
  const known = spending !== null && salariesKnown;
  let savingsUsed = 0;
  let entries: (CashflowEntry & {
    emptied: string[];
    lines: CashflowLine[];
  })[];
  const retired = new Set(
    bases
      .filter((base) => base.status === 'retired')
      .map((base) => base.person.owner)
  );
  // Staged tax-free cash is paid whether or not spending needs it.
  bases.forEach((base, i) => {
    if (base.status === 'ended') return;
    const paid = takeTaxFreeCash(
      pots,
      base.person.owner,
      canDrawOwnPot(base),
      window.share
    );
    draws[i] = mergeDraw(draws[i], { ...emptyDraw(), paid });
  });
  // After any staged tax-free cash and before other draws.
  const purchases: AnnuityPurchase[] = [];
  bases.forEach((base, i) => {
    const bought = applyAnnuity(household, base, year);
    if (!bought) return;
    purchases.push(bought);
    draws[i] = mergeDraw(draws[i], {
      ...emptyDraw(),
      paid: bought.taxFreeCash,
    });
  });
  // After the year's purchases, so a joint-life annuity bought earlier is held.
  paySurvivorPensions(household, bases, year, window.share);
  if (spending === null) {
    // No spending figure: keep the old illustrative annuity draw.
    bases.forEach((base, i) => {
      if (base.status === 'ended') return;
      draws[i] = mergeDraw(
        draws[i],
        drawPots(
          pots,
          base.person.owner,
          canDrawOwnPot(base),
          window.share,
          undefined,
          false
        )
      );
    });
    entries = bases.map((base, i) =>
      personEntry(base, draws[i], pots, allowance)
    );
  } else {
    if (known) {
      drawBeforeSavings(
        { bases, draws, pots, window, allowance, spending, lumpSum },
        drawdown
      );
    }
    entries = bases.map((base, i) =>
      personEntry(base, draws[i], pots, allowance)
    );
    if (known) {
      // Savings pay the spending gap first; a lump sum received this year
      // reduces the gap before savings are touched. Only the rest is drawn
      // from the pots.
      const guaranteed = entries.reduce((sum, entry) => sum + entry.income, 0);
      const available = Math.max(savingsAvailable, 0);
      savingsUsed = Math.min(
        Math.max(spending - guaranteed - lumpSum, 0),
        available
      );
    }
    for (let pass = 0; pass < 20; pass += 1) {
      const capacities = bases.map((base) =>
        base.status === 'ended'
          ? 0
          : potBalanceFor(pots, base.person.owner, canDrawOwnPot(base))
      );
      const capacity = capacities.reduce((sum, value) => sum + value, 0);
      entries = bases.map((base, i) =>
        personEntry(base, draws[i], pots, allowance)
      );
      const total = entries.reduce((sum, entry) => sum + entry.income, 0);
      // Surplus guaranteed income and savings offset the household shortfall
      // before any pot is touched. Drawing only the remaining gap stops one
      // person's DB surplus from making the savings balance rise (#11590).
      const gap = spending - (total + lumpSum + savingsUsed);
      if (gap <= 0.005 || capacity <= 0) break;
      bases.forEach((base, i) => {
        if (capacities[i] <= 0) return;
        const more = drawPots(
          pots,
          base.person.owner,
          canDrawOwnPot(base),
          window.share,
          (gap * capacities[i]) / capacity,
          false
        );
        draws[i] = mergeDraw(draws[i], more);
      });
    }
    entries = bases.map((base, i) =>
      personEntry(base, draws[i], pots, allowance)
    );
  }
  // Both draw paths defer growth so each pot grows once for the year, not
  // once per top-up pass. A working person's own pot is already projected to
  // retirement, so it must not grow again before it can be drawn. A pot
  // locked until the access age still grows after an earlier retirement
  // (#11608).
  growPots(
    pots.filter((pot) => pot.passedAtAge !== null || retired.has(pot.holder)),
    window.share
  );
  const potContributions = payIntoPots(pots, bases, window.share);
  bases.forEach((base, i) => {
    if (draws[i].taxable > 0) household.accessed.add(base.person.owner);
  });
  const total = entries.reduce((sum, entry) => sum + entry.income, 0);
  const stopped = statuses.some((status) => status !== 'working');
  const shown = (pot: Pot) =>
    Math.max(workingBalance(pot, people, statuses, year) ?? pot.balance, 0);
  const pensionPot = pots.reduce((sum, pot) => sum + shown(pot), 0);
  const drawable = (pot: Pot) =>
    pot.passedAtAge !== null ||
    bases.some(
      (base) => base.person.owner === pot.holder && canDrawOwnPot(base)
    );
  const drawablePot = pots
    .filter(drawable)
    .reduce((sum, pot) => sum + shown(pot), 0);
  const pensionPots = people.map((person) => ({
    owner: person.owner,
    balance: pots
      .filter((pot) => pot.owner === person.owner)
      .reduce((sum, pot) => sum + shown(pot), 0),
  }));
  const annuityIncome = entries.reduce(
    (sum, entry) => sum + (entry.annuityIncome ?? 0),
    0
  );
  const otherIncome = entries.reduce(
    (sum, entry) => sum + (entry.otherIncome ?? 0),
    0
  );
  return {
    ...(otherIncome ? { otherIncome } : {}),
    ...(potContributions ? { potContributions } : {}),
    ...(annuityIncome ? { annuityIncome } : {}),
    ...(purchases.length ? { annuityPurchases: purchases } : {}),
    year,
    people: entries,
    total,
    lumpSum,
    spending,
    pensionPot,
    drawablePot,
    pensionPots,
    survivor,
    emptied: draws.flatMap((draw) => draw.emptied),
    savingsUsed,
    taxFreeDrawn: entries.reduce((sum, entry) => sum + entry.taxFreeDrawn, 0),
    taxableDrawn: entries.reduce((sum, entry) => sum + entry.taxableDrawn, 0),
    net: known ? total + lumpSum - spending : null,
    gap: stopped && known ? total - spending : null,
    lines: [
      ...entries.flatMap((entry) => entry.lines),
      ...lumpSumLines(people, year),
      ...spendingLines,
    ],
  };
}

/**
 * Pay this year's contributions from earnings into each person's own pot, after
 * its draws and growth. A pot that had run out can be drawn again.
 */
// Each person has one pot of their own that is not yet passed on, so the first
// match is that pot.
function payIntoPots(pots: Pot[], bases: YearBase[], share: number): number {
  let paid = 0;
  for (const { person, other } of bases) {
    const amount = (other.contribution + other.employer) * share;
    const pot = pots.find(
      (candidate) =>
        candidate.owner === person.owner && candidate.passedAtAge === null
    );
    if (!pot || amount <= 0) continue;
    pot.balance = Math.max(pot.balance, 0) + amount;
    pot.empty = false;
    paid += amount;
  }
  return paid;
}

/** One line per labelled lump sum received this year. */
function lumpSumLines(people: CashflowPerson[], year: number): CashflowLine[] {
  return people.flatMap((person) =>
    (person.lumpSums ?? [])
      .filter((lump) => lump.year === year && Math.abs(lump.amount) >= 0.005)
      .map((lump) => ({
        direction: 'income' as const,
        person: person.name,
        item: `Lump sum - ${lump.label}`,
        amount: lump.amount,
      }))
  );
}

/**
 * What a pound of savings is worth a year later, in the forecast's price basis.
 * With no rate chosen it keeps its value; a chosen rate is before inflation,
 * like the pension growth rate (#12057).
 */
function savingsGrowthFactor(people: CashflowPerson[], pct?: number): number {
  if (pct === undefined) return 1;
  const inflation = people[0]?.forecast.inflation_pct ?? 0;
  return (1 + pct / 100) / (1 + inflation / 100);
}

/** The first table year in which anyone is retired. */
const firstRetiredYear = (people: CashflowPerson[], currentYear: number) =>
  Math.max(
    currentYear,
    Math.min(
      ...people.map(
        (person) => birthYear(person) + person.forecast.retirement_age
      )
    )
  );

/**
 * Household cashflow by calendar year, from the current year until the last
 * person's plan ends, in the price basis of the forecasts passed in. A year's
 * age is the age the person turns in it, so the retirement row is the year of
 * the retirement date shown above the table. The household's current monthly
 * spending applies while anyone is working, retirement spending after. Pots
 * are run down as they are drawn.
 *
 * `current` is either a monthly figure or the budget it comes from; given the
 * budget, a line that ends in a year stops counting from the next one (#11569).
 *
 * `options.today` limits the current year to the part of it still to come, so
 * a December run does not add a whole year's income and spending to the
 * savings balance (#11568). Without it every row is a whole calendar year.
 *
 * `options.savingsGrowthPct` grows the savings left after each year's money in
 * and out; omitted, they keep their value in today's money. A balance below
 * zero does not grow.
 *
 * `options.spendingFactor` scales the household's spending in every year,
 * working and retired, for a read-only what-if (#12076).
 *
 * `options.retirementPotFactor` scales every pension pot once, at the start of
 * the first year anyone is retired, for a read-only what-if (#12121). Savings
 * and the pots' growth rate are unchanged.
 */
export function buildCashflow(
  people: CashflowPerson[],
  retirementSpending: number,
  currentYear: number,
  current?: Budget | number,
  startingSavings = 0,
  options: {
    today?: Date;
    drawdown?: Drawdown;
    savingsGrowthPct?: number;
    spendingFactor?: number;
    retirementPotFactor?: number;
  } = {}
): CashflowRow[] {
  const last = Math.max(
    currentYear,
    ...people.flatMap((person) =>
      person.forecast.forecast.map((item) => birthYear(person) + item.age)
    )
  );
  const household: Household = {
    people,
    retirementSpending,
    current,
    today: options.today,
    spendingFactor: options.spendingFactor,
    potFall:
      options.retirementPotFactor === undefined
        ? undefined
        : {
            year: firstRetiredYear(people, currentYear),
            factor: options.retirementPotFactor,
          },
    drawdown: options.drawdown ?? DEFAULT_DRAWDOWN,
    pots: startingPots(people, options.drawdown ?? DEFAULT_DRAWDOWN),
    annuities: new Map(),
    accessed: new Set(),
  };
  const rows: CashflowRow[] = [];
  const factor = savingsGrowthFactor(people, options.savingsGrowthPct);
  let balance: number | null = startingSavings;
  for (let year = currentYear; year <= last; year += 1) {
    const row = cashflowYearWithAllowance(
      household,
      year,
      Math.max(balance ?? 0, 0)
    );
    balance = balance === null || row.net === null ? null : balance + row.net;
    const growth =
      balance === null || balance <= 0
        ? 0
        : balance * (factor ** yearWindow(year, options.today).share - 1);
    if (balance !== null) balance += growth;
    rows.push({
      ...row,
      balance,
      ...(growth ? { savingsGrowth: growth } : {}),
    });
  }
  return rows;
}

/**
 * One year, run again when it is the first in which someone draws taxable
 * pension money, so contributions from earnings that year already come under
 * the money purchase annual allowance.
 */
function cashflowYearWithAllowance(
  household: Household,
  year: number,
  savingsAvailable: number
): Omit<CashflowRow, 'balance'> {
  const paysIn = household.people.some((person) =>
    person.otherIncome?.some(
      (item) => item.contribution_annual || item.employer_contribution_annual
    )
  );
  if (!paysIn) return cashflowYear(household, year, savingsAvailable);
  // The year's draws mutate the pots and annuities, so those are put back.
  // `accessed` is deliberately kept: the second run needs it, and only a
  // person who drew taxable money in the first run can have been added.
  const before = structuredClone({
    pots: household.pots,
    annuities: household.annuities,
  });
  const known = household.accessed.size;
  const row = cashflowYear(household, year, savingsAvailable);
  if (household.accessed.size === known) return row;
  Object.assign(household, before);
  return cashflowYear(household, year, savingsAvailable);
}

/** Savings that paid part of a year's income shortfall, for the verdict. */
export function savingsCovered(row: CashflowRow): number {
  if (row.gap === null || row.gap >= 0) return 0;
  return Math.min(row.savingsUsed, -row.gap);
}

const situation = (row: CashflowRow) =>
  [
    ...row.people.map((entry) => entry.status),
    Math.round(row.total),
    row.spending,
    row.gap === null ? 'unknown' : row.gap >= 0,
    Math.round(savingsCovered(row)),
  ].join('|');

/**
 * The first year anyone has stopped working, then each later year in which
 * who is working, combined income, spending or the verdict changes.
 */
export function incomeMilestones(rows: CashflowRow[]): CashflowRow[] {
  const stopped = rows.filter((row) =>
    row.people.some((entry) => entry.status !== 'working')
  );
  return stopped.filter(
    (row, i) => i === 0 || situation(row) !== situation(stopped[i - 1])
  );
}

/** One person's income by source in the first year the cashflow has them retired. */
export type RetirementYearIncome = {
  year: number;
  /** Before tax, in the same terms as the cashflow's income columns. */
  breakdown: {
    state_pension_annual: number;
    defined_benefit_annual: number;
    defined_contribution_annual: number;
    /** Absent when there is none. */
    other_income_annual?: number;
  };
  total: number;
  /** What the whole household spends that year; null when unknown. */
  spending: number | null;
  /** Savings the household takes that year to cover the shortfall. */
  savingsUsed: number;
};

/**
 * The same figures as the cashflow table's first retired row for the person at
 * `index`, so the income breakdown cannot disagree with the table (#11868).
 * Pot income is the pot withdrawals (and any annuity bought from it).
 */
export function retirementYearIncome(
  rows: CashflowRow[],
  index: number
): RetirementYearIncome | null {
  const row = rows.find((item) => item.people[index]?.status === 'retired');
  const entry = row?.people[index];
  if (!row || !entry) return null;
  const breakdown = {
    state_pension_annual: entry.statePension ?? 0,
    // A partner's survivor's pension is defined benefit income too.
    defined_benefit_annual:
      (entry.definedBenefit ?? 0) + (entry.survivorDb ?? 0),
    defined_contribution_annual:
      entry.taxFreeDrawn + entry.taxableDrawn + (entry.annuityIncome ?? 0),
    ...(entry.otherIncome ? { other_income_annual: entry.otherIncome } : {}),
  };
  return {
    year: row.year,
    breakdown,
    total: Object.values(breakdown).reduce((sum, value) => sum + value, 0),
    spending: row.spending,
    savingsUsed: row.savingsUsed,
  };
}

/** An amount within this much of zero is rounding, not money owed (#12068). */
const NIL_ROUNDING = 0.5;

/** True when a savings balance is below zero past rounding. */
export function isShortfall(balance: number | null): boolean {
  return balance !== null && balance < -NIL_ROUNDING;
}

/**
 * The amount to show: nil when only rounding puts it below zero. For display
 * and export only; calculations keep the unrounded figure.
 */
export function settledAmount(amount: number | null): number | null {
  if (amount === null || amount > 0 || isShortfall(amount)) return amount;
  return 0;
}

/** What is left at the end of one year: savings and pension pots. */
export type MoneyLeft = {
  year: number;
  /** Savings at year end, never below zero. */
  savings: number;
  /** Pension pots that can be drawn that year, before any tax. */
  pots: number;
  /** Pension pots still locked before the access age or retirement. */
  locked: number;
};

/** Whether the money lasts, and how low savings and pensions get. */
export type SavingsOutlook = {
  /** First year the balance is below zero (past rounding); null when never. */
  runOutYear: number | null;
  /** The year-end savings balance at its lowest. */
  lowest: { year: number; balance: number };
  /**
   * The year from the first retirement with least savings and drawable pension
   * pots together; null when none is tighter than the first year (#12184).
   */
  lowestMoney: MoneyLeft | null;
  /** That least-money year, whether or not it is tighter than the first (#12079). */
  tightest: MoneyLeft;
  /** The final year with a known balance. */
  end: MoneyLeft;
  /**
   * The year savings are drawn down to nothing and stay there to the end of the
   * plan; null when they never do.
   */
  usedUpYear: number | null;
  /**
   * True when the money never runs out but, from the first retirement, savings
   * plus drawable pots fall under a tenth of that year's spending (or to
   * nothing), so there is no real margin (#11886, #12119, #12184).
   */
  thin: boolean;
};

/** Money left under this share of a year's spending counts as no margin. */
export const THIN_MARGIN_SHARE = 0.1;

type KnownRow = CashflowRow & { balance: number };

const moneyLeft = (row: KnownRow): MoneyLeft => ({
  year: row.year,
  savings: Math.max(row.balance, 0),
  pots: row.drawablePot,
  locked: Math.max(row.pensionPot - row.drawablePot, 0),
});

const reachable = (money: MoneyLeft) => money.savings + money.pots;

/**
 * Plain facts about what is left across the cashflow rows (#11869). Savings
 * reaching zero is not running out while pensions still cover spending: that
 * shows as a balance below zero only once they no longer can. Null when no row
 * has a known balance, so nothing is claimed about it.
 */
export function savingsOutlook(rows: CashflowRow[]): SavingsOutlook | null {
  const known = rows.filter((row): row is KnownRow => row.balance !== null);
  if (known.length === 0) return null;
  const lowest = known.reduce((low, row) =>
    row.balance < low.balance ? row : low
  );
  // Pots are locked while everyone is still working, which is no sign of a
  // tight plan, so the margin starts at the first retirement (#12184). A plan
  // in which nobody retires has only its working years to go on.
  const firstRetired = known.findIndex((row) =>
    row.people.some((person) => person.status === 'retired')
  );
  const tightest = known
    .slice(Math.max(firstRetired, 0))
    .reduce((low, row) =>
      reachable(moneyLeft(row)) < reachable(moneyLeft(low)) ? row : low
    );
  const tighterThanToday =
    reachable(moneyLeft(tightest)) <
    reachable(moneyLeft(known[0])) - NIL_ROUNDING;
  const runOut = known.find((row) => isShortfall(row.balance));
  // Only the stretch at nil that lasts to the end counts: savings emptied and
  // later refilled (a lump sum, say) are not used up. A year draws no more
  // than the savings it starts with, so only the first year of that stretch can
  // draw any: the year they ran out. None does if there were never savings.
  let lastWithSavings = known.length - 1;
  while (
    lastWithSavings >= 0 &&
    known[lastWithSavings].balance <= NIL_ROUNDING
  ) {
    lastWithSavings -= 1;
  }
  const usedUp = known
    .slice(lastWithSavings + 1)
    .find((row) => row.savingsUsed > NIL_ROUNDING);
  const margin = Math.max(
    NIL_ROUNDING,
    (tightest.spending ?? 0) * THIN_MARGIN_SHARE
  );
  return {
    runOutYear: runOut ? runOut.year : null,
    lowest: { year: lowest.year, balance: lowest.balance },
    lowestMoney: tighterThanToday ? moneyLeft(tightest) : null,
    tightest: moneyLeft(tightest),
    end: moneyLeft(known[known.length - 1]),
    usedUpYear: usedUp ? usedUp.year : null,
    thin: !runOut && reachable(moneyLeft(tightest)) < margin,
  };
}

/** The same people with no expected lump sums, to see how much they carry. */
export function withoutLumpSums(people: CashflowPerson[]): CashflowPerson[] {
  return people.map((person) => ({ ...person, lumpSums: undefined }));
}

/** How many lump sums reach the plan: non-zero and within its years. */
export function lumpSumCount(
  people: CashflowPerson[],
  rows: CashflowRow[]
): number {
  const first = rows[0]?.year ?? 0;
  const last = rows[rows.length - 1]?.year ?? -1;
  return people
    .flatMap((person) => person.lumpSums ?? [])
    .filter(
      (lump) =>
        Math.abs(lump.amount) >= 0.005 &&
        lump.year >= first &&
        lump.year <= last
    ).length;
}

/**
 * How the plan depends on expected lump sums (#11914): the number of lump
 * sums entered, and how the outcome changes without them. A plan depends on
 * them when leaving them out is materially worse: the savings run out (or run
 * out sooner), or they stop having any margin. Null when there are none, or
 * when the outcome is no worse without them.
 */
export type LumpSumDependency = {
  count: number;
  without: 'runOut' | 'thin';
  runOutYear: number | null;
};

export function lumpSumDependency(
  people: CashflowPerson[],
  withRows: CashflowRow[],
  withoutRows: CashflowRow[]
): LumpSumDependency | null {
  const count = lumpSumCount(people, withRows);
  const withOutlook = savingsOutlook(withRows);
  const withoutOutlook = savingsOutlook(withoutRows);
  if (count === 0 || !withOutlook || !withoutOutlook) return null;
  const rank = (o: SavingsOutlook) =>
    o.runOutYear !== null ? 2 : o.thin ? 1 : 0;
  const worse =
    rank(withoutOutlook) > rank(withOutlook) ||
    (withoutOutlook.runOutYear !== null &&
      withOutlook.runOutYear !== null &&
      withoutOutlook.runOutYear < withOutlook.runOutYear);
  if (!worse) return null;
  return {
    count,
    without: withoutOutlook.runOutYear !== null ? 'runOut' : 'thin',
    runOutYear: withoutOutlook.runOutYear,
  };
}

/** Each person's age in `year`, for naming a year by who is how old. */
export function agesIn(people: CashflowPerson[], year: number): string {
  return people
    .map((person) => `${person.name} ${ageIn(person, year)}`)
    .join(', ');
}
