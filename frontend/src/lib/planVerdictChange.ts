import type { TFunction } from 'i18next';
import type { PlanVerdictFigures, PlanVerdictPart } from '../api';

/**
 * How the saved retirement plan's verdict moved, and why (#12079): wording
 * and rounding shared by the since-last-visit digest and the plan brief.
 * Kept free of the forecast code so the Dashboard's first load stays small;
 * the arithmetic is in `utils/planVerdictHistory.ts`.
 */

/** The causes, in the order the plan is re-run with one group swapped at a time. */
export const VERDICT_PARTS: readonly PlanVerdictPart[] = [
  'time',
  'ledger',
  'markets',
  'spending',
  'assumptions',
];

export type VerdictOutcome = Pick<
  PlanVerdictFigures,
  'run_out_year' | 'end_year'
> & {
  /**
   * Pension pots and savings left at the end of the plan (#12188); absent on
   * verdicts stored before it was recorded, which only the years compare with.
   */
  end_money_gbp?: number | null;
};

export type VerdictChange = {
  /** When the earlier verdict was worked out: an ISO instant or date. */
  since: string;
  previous: VerdictOutcome;
  current: VerdictOutcome;
  /**
   * The change in the money left at the end, in whole pounds; null when either
   * verdict did not record it.
   */
  change_gbp: number | null;
  /** Whole pounds that add up to `change_gbp` (with `unexplained_gbp`); null when not split. */
  parts_gbp: Record<PlanVerdictPart, number> | null;
  /** What the stored parts leave out (the brief, when a step had no split). */
  unexplained_gbp?: number;
};

/** The parts a sentence names: the causes, then what the stored parts leave out. */
type ShownPart = PlanVerdictPart | 'unexplained';
const SHOWN_PARTS: readonly ShownPart[] = [...VERDICT_PARTS, 'unexplained'];

/**
 * Whole pounds that add up exactly to the whole-pound total: each value is
 * rounded and the rounding left over goes to the largest, so the figures
 * shown always sum to the change shown.
 */
function roundToTotal<K extends string>(
  raw: Record<K, number>,
  keys: readonly K[]
): { total: number; parts: Record<K, number> } {
  const total = Math.round(keys.reduce((sum, key) => sum + raw[key], 0));
  const parts = Object.fromEntries(
    keys.map((key) => [key, Math.round(raw[key])])
  ) as Record<K, number>;
  const left = total - keys.reduce((sum, key) => sum + parts[key], 0);
  if (left !== 0) {
    const largest = keys.reduce((best, key) =>
      Math.abs(raw[key]) > Math.abs(raw[best]) ? key : best
    );
    parts[largest] += left;
  }
  // -0 reads as "−£0"; there is no such amount.
  for (const key of keys) parts[key] = parts[key] || 0;
  return { total: total || 0, parts };
}

/** The causes in whole pounds that add up exactly to the whole-pound change. */
export function wholePoundParts(raw: Record<PlanVerdictPart, number>): {
  total: number;
  parts: Record<PlanVerdictPart, number>;
} {
  return roundToTotal(raw, VERDICT_PARTS);
}

/** Same year the money lasts to (or runs out) and no change in what is left. */
export function verdictUnchanged(change: VerdictChange): boolean {
  return (
    change.previous.run_out_year === change.current.run_out_year &&
    change.previous.end_year === change.current.end_year &&
    change.change_gbp !== null &&
    Math.round(change.change_gbp) === 0
  );
}

const wholePounds = (locale: string, signed: boolean) =>
  new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'GBP',
    maximumFractionDigits: 0,
    minimumFractionDigits: 0,
    ...(signed ? { signDisplay: 'exceptZero' as const } : {}),
  });

/**
 * A date-only value is a local calendar day; anything else an instant. The
 * month is spelled out, as in `formatGoalDate`, so a bare language code such
 * as `en` cannot turn 1 December into "12/1".
 */
function sinceDate(since: string, locale: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(since);
  const date = day
    ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
    : new Date(since);
  return Number.isNaN(date.getTime())
    ? since
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date);
}

const outcomeText = (t: TFunction, verdict: VerdictOutcome) =>
  verdict.run_out_year !== null
    ? t('planVerdict.runsOut', 'the money runs out in {{year}}', {
        year: verdict.run_out_year,
      })
    : t('planVerdict.lastsTo', 'the money lasts to {{year}}', {
        year: verdict.end_year,
      });

/** The plan line when there is no earlier verdict to compare with (#12188). */
export function currentVerdictText(
  t: TFunction,
  current: VerdictOutcome,
  locale: string
): string {
  const outcome = outcomeText(t, current);
  if (current.end_money_gbp == null) {
    return t('planVerdict.currentNoAmount', 'Retirement plan: {{outcome}}.', {
      outcome,
    });
  }
  return t(
    'planVerdict.current',
    'Retirement plan: {{outcome}}, with {{money}} left at the end of the plan, pension pots and savings together. There is no earlier check to compare it with.',
    {
      outcome,
      money: wholePounds(locale, false).format(current.end_money_gbp),
    }
  );
}

/** The years alone, when the amount left was not recorded at both times. */
function yearsOnlyText(
  t: TFunction,
  change: VerdictChange,
  date: string,
  locale: string
): string {
  const values = {
    date,
    outcome: outcomeText(t, change.current),
    previousOutcome: outcomeText(t, change.previous),
  };
  const money = change.current.end_money_gbp;
  if (money == null) {
    return t(
      'planVerdict.yearsOnly',
      'Retirement plan: {{outcome}} (on {{date}}: {{previousOutcome}}).',
      values
    );
  }
  return t(
    'planVerdict.noEarlierAmount',
    'Retirement plan: {{outcome}}, with {{money}} left at the end of the plan, pension pots and savings together (on {{date}}: {{previousOutcome}}; the amount left was not recorded then).',
    { ...values, money: wholePounds(locale, false).format(money) }
  );
}

/**
 * The verdict change as sentences: the new and old outcome, then the change in
 * the money left at the end of the plan split by cause. Information only: it
 * states the figures and gives no advice. The plan brief's email words the same
 * change in backend/plan_brief/agent.py (`verdict_sentence`), from the same
 * English.
 */
export function verdictChangeText(
  t: TFunction,
  change: VerdictChange,
  locale: string
): string[] {
  const date = sinceDate(change.since, locale);
  const before = change.previous.end_money_gbp;
  const after = change.current.end_money_gbp;
  if (before == null || after == null || change.change_gbp === null) {
    return [yearsOnlyText(t, change, date, locale)];
  }
  const amount = wholePounds(locale, false);
  if (verdictUnchanged(change)) {
    return [
      t(
        'planVerdict.unchanged',
        'Retirement plan unchanged since {{date}}: {{outcome}}, with {{money}} left at the end of the plan, pension pots and savings together.',
        {
          date,
          outcome: outcomeText(t, change.current),
          money: amount.format(after),
        }
      ),
    ];
  }
  const changed = t(
    'planVerdict.changed',
    'Retirement plan: {{outcome}}, with {{money}} left at the end of the plan, pension pots and savings together (on {{date}}: {{previousOutcome}}, {{previousMoney}}).',
    {
      outcome: outcomeText(t, change.current),
      money: amount.format(after),
      date,
      previousOutcome: outcomeText(t, change.previous),
      previousMoney: amount.format(before),
    }
  );
  return [changed, ...causesText(t, change, change.change_gbp, locale)];
}

/** What moved the money left at the end, by cause. */
function causesText(
  t: TFunction,
  change: VerdictChange,
  total: number,
  locale: string
): string[] {
  const signed = wholePounds(locale, true);
  if (!change.parts_gbp) {
    return [
      t(
        'planVerdict.noCauses',
        'The money left at the end changed by {{change}}; the causes could not be split.',
        { change: signed.format(total) }
      ),
    ];
  }
  // The brief's parts are pounds to the penny (summed visit by visit), not
  // whole pounds: rounded together, so pennies spread over several parts are
  // not all dropped and the named parts sum to the total.
  const shown = roundToTotal<ShownPart>(
    { ...change.parts_gbp, unexplained: change.unexplained_gbp ?? 0 },
    SHOWN_PARTS
  );
  const named = SHOWN_PARTS.filter((key) => shown.parts[key] !== 0).map((key) =>
    t(`planVerdict.part.${key}`, { amount: signed.format(shown.parts[key]) })
  );
  if (named.length === 0) return [];
  return [
    t(
      'planVerdict.causes',
      'The money left at the end changed by {{change}}: {{parts}}.',
      { change: signed.format(shown.total), parts: named.join(', ') }
    ),
  ];
}
