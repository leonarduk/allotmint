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
  'run_out_year' | 'end_year' | 'lowest_balance_gbp'
>;

export type VerdictChange = {
  /** When the earlier verdict was worked out: an ISO instant or date. */
  since: string;
  previous: VerdictOutcome;
  current: VerdictOutcome;
  /** The change in the lowest balance, in whole pounds. */
  change_gbp: number;
  /** Whole pounds that add up to `change_gbp` (with `unexplained_gbp`); null when not split. */
  parts_gbp: Record<PlanVerdictPart, number> | null;
  /** What the stored parts leave out (the brief, when a step had no split). */
  unexplained_gbp?: number;
};

/**
 * Whole-pound parts that add up exactly to the whole-pound total: each part
 * is rounded and the rounding left over goes to the largest part, so the
 * figures shown always sum to the change shown.
 */
export function wholePoundParts(raw: Record<PlanVerdictPart, number>): {
  total: number;
  parts: Record<PlanVerdictPart, number>;
} {
  const total = Math.round(
    VERDICT_PARTS.reduce((sum, key) => sum + raw[key], 0)
  );
  const parts = Object.fromEntries(
    VERDICT_PARTS.map((key) => [key, Math.round(raw[key])])
  ) as Record<PlanVerdictPart, number>;
  const left = total - VERDICT_PARTS.reduce((sum, key) => sum + parts[key], 0);
  if (left !== 0) {
    const largest = VERDICT_PARTS.reduce((best, key) =>
      Math.abs(raw[key]) > Math.abs(raw[best]) ? key : best
    );
    parts[largest] += left;
  }
  // -0 reads as "−£0"; there is no such amount.
  for (const key of VERDICT_PARTS) parts[key] = parts[key] || 0;
  return { total: total || 0, parts };
}

/** Same year the savings last to (or run out) and no change in the lowest balance. */
export function verdictUnchanged(change: VerdictChange): boolean {
  return (
    change.previous.run_out_year === change.current.run_out_year &&
    change.previous.end_year === change.current.end_year &&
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

/**
 * The verdict change as sentences: the new and old outcome, then the change
 * in the lowest balance split by cause. Information only: it states the
 * figures and gives no advice.
 */
export function verdictChangeText(
  t: TFunction,
  change: VerdictChange,
  locale: string
): string[] {
  const amount = wholePounds(locale, false);
  const signed = wholePounds(locale, true);
  const outcome = (verdict: VerdictOutcome) =>
    verdict.run_out_year !== null
      ? t('planVerdict.runsOut', 'the savings run out in {{year}}', {
          year: verdict.run_out_year,
        })
      : t('planVerdict.lastsTo', 'the savings last to {{year}}', {
          year: verdict.end_year,
        });
  const date = sinceDate(change.since, locale);
  if (verdictUnchanged(change)) {
    return [
      t(
        'planVerdict.unchanged',
        'Retirement plan unchanged since {{date}}: {{outcome}}, with a lowest balance of {{lowest}}.',
        {
          date,
          outcome: outcome(change.current),
          lowest: amount.format(change.current.lowest_balance_gbp),
        }
      ),
    ];
  }
  const lines = [
    t(
      'planVerdict.changed',
      'Retirement plan: {{outcome}}, with a lowest balance of {{lowest}} (on {{date}}: {{previousOutcome}}, {{previousLowest}}).',
      {
        outcome: outcome(change.current),
        lowest: amount.format(change.current.lowest_balance_gbp),
        date,
        previousOutcome: outcome(change.previous),
        previousLowest: amount.format(change.previous.lowest_balance_gbp),
      }
    ),
  ];
  const total = signed.format(change.change_gbp);
  if (!change.parts_gbp) {
    lines.push(
      t(
        'planVerdict.noCauses',
        'The lowest balance changed by {{change}}; the causes could not be split.',
        { change: total }
      )
    );
    return lines;
  }
  const parts: Array<[string, number]> = [
    ...VERDICT_PARTS.map((key): [string, number] => [
      key,
      change.parts_gbp![key],
    ]),
    ['unexplained', change.unexplained_gbp ?? 0],
  ];
  const named = parts
    .filter(([, value]) => Math.round(value) !== 0)
    .map(([key, value]) =>
      t(`planVerdict.part.${key}`, { amount: signed.format(value) })
    );
  if (named.length > 0) {
    lines.push(
      t(
        'planVerdict.causes',
        'The lowest balance changed by {{change}}: {{parts}}.',
        {
          change: total,
          parts: named.join(', '),
        }
      )
    );
  }
  return lines;
}
