import { useEffect } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import type { Budget } from '../utils/expenses';
import { OFFICIAL_GUIDANCE_URLS } from '../utils/officialGuidance';
import type { CashflowPerson } from '../utils/pensionCashflow';
import {
  retirementTimeline,
  type TimelineEntry,
} from '../utils/retirementTimeline';
import { openDetailsAround, revealAnchor } from '../utils/openDetails';

/** Anchor other parts of the app can link to. */
export const RETIREMENT_TIMELINE_ID = 'retirement-timeline';

type Props = {
  /** The owner first, then their partner when planning together. */
  people: CashflowPerson[];
  budget?: Budget;
  /** True once the inputs have changed since the forecast behind these dates. */
  stale?: boolean;
  formatMoney: (value: number) => string;
};

/** `2034-05-06` as a long date in the page's language, UK order in English. */
function longDate(iso: string, language: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  const locale = language === 'en' ? 'en-GB' : language;
  return new Date(year, month - 1, day).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** The one fact each entry states; never what to do about it. */
function factText(
  entry: TimelineEntry,
  t: TFunction,
  language: string,
  formatMoney: Props['formatMoney']
): string {
  const key = 'pensionForecast.timeline.facts';
  switch (entry.kind) {
    case 'retirement':
      return entry.accessDate
        ? t(`${key}.retirementBeforeAccess`, {
            date: longDate(entry.accessDate, language),
          })
        : t(`${key}.retirement`);
    case 'dbStart':
      return t(`${key}.dbStart`, {
        scheme: entry.scheme,
        amount: formatMoney(entry.amount),
      });
    case 'lumpSum': {
      const values = {
        amount: formatMoney(entry.amount),
        year: entry.year,
        label: entry.label,
      };
      return entry.label
        ? t(`${key}.lumpSum`, values)
        : t(`${key}.lumpSumUnlabelled`, values);
    }
    case 'lineStart':
    case 'lineEnd':
      return t(`${key}.${entry.kind}.${entry.frequency}`, {
        label: entry.label,
        amount: formatMoney(entry.amount),
        year: entry.year,
      });
    default:
      return t(`${key}.${entry.kind}`);
  }
}

/** "Age 60", "Age 66 and 4 months" or, for a year alone, "Turns 60 that year". */
function agesText(
  entry: TimelineEntry,
  t: TFunction,
  together: boolean
): string {
  const key = 'pensionForecast.timeline';
  return entry.ages
    .map(({ name, years, months }) => {
      const age = !entry.date
        ? t(`${key}.turns`, { age: years })
        : months
          ? t(`${key}.ageMonths`, { age: years, count: months })
          : t(`${key}.age`, { age: years });
      return together ? t(`${key}.named`, { name, age }) : age;
    })
    .join(', ');
}

/**
 * The form field behind a plan entry, so the figure can be checked there. The
 * selected owner and their partner have differently named retirement age
 * fields; every other per-person field is named after the entry's own owner.
 */
function settingId(entry: TimelineEntry, selectedOwner: string): string | null {
  switch (entry.kind) {
    case 'retirement':
      return entry.owner === selectedOwner
        ? 'retirement-age'
        : 'partner-retirement-age';
    case 'dbStart':
      return `${entry.owner}-db-schemeName`;
    case 'lumpSum':
      return `${entry.owner}-lumpYear`;
    case 'lineStart':
    case 'lineEnd':
      return 'household-expenses';
    default:
      return null;
  }
}

function goToSetting(id: string) {
  const field = document.getElementById(id);
  openDetailsAround(field);
  field?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  field?.focus({ preventScroll: true });
}

function EntryLink({
  entry,
  selectedOwner,
}: {
  entry: TimelineEntry;
  selectedOwner: string;
}) {
  const { t } = useTranslation();
  const className = 'text-xs font-medium underline';
  const url =
    entry.kind === 'accessAge'
      ? OFFICIAL_GUIDANCE_URLS.pensionAccess
      : entry.kind === 'statePension'
        ? OFFICIAL_GUIDANCE_URLS.statePensionClaim
        : null;
  if (url) {
    return (
      <a href={url} target="_blank" rel="noreferrer" className={className}>
        {t('pensionForecast.timeline.guidance')}
      </a>
    );
  }
  const id = settingId(entry, selectedOwner);
  if (!id) return null;
  return (
    <button type="button" className={className} onClick={() => goToSetting(id)}>
      {t('pensionForecast.timeline.setting')}
    </button>
  );
}

/** The same dates and facts, one line each, for the plan summary (#12100). */
export function TimelineList({
  people,
  budget,
  formatMoney,
}: Omit<Props, 'stale'>) {
  const { t, i18n } = useTranslation();
  const entries = retirementTimeline(people, budget, new Date());
  return (
    <ul className="list-disc pl-5" data-testid="plan-summary-timeline">
      {entries.map((entry, index) => (
        <li key={`${entry.kind}-${entry.owner}-${entry.sortKey}-${index}`}>
          <time dateTime={entry.date ?? String(entry.year)}>
            {entry.date ? longDate(entry.date, i18n.language) : entry.year}
          </time>{' '}
          ({agesText(entry, t, people.length > 1)}){' '}
          <span className="font-medium">
            {t(`pensionForecast.timeline.titles.${entry.kind}`)}
          </span>{' '}
          {factText(entry, t, i18n.language, formatMoney)}
          {entry.passed && ` (${t('pensionForecast.timeline.passed')})`}
        </li>
      ))}
    </ul>
  );
}

/**
 * The dates in the saved plan, in order: when the pension can be drawn, when
 * work stops, when each income starts, and what else changes (#12081).
 * Information only.
 */
export default function RetirementTimeline({
  people,
  budget,
  stale = false,
  formatMoney,
}: Props) {
  const { t, i18n } = useTranslation();
  const entries = retirementTimeline(people, budget, new Date());

  // A link to this section arrives before the forecast that draws it.
  useEffect(() => {
    if (window.location.hash === `#${RETIREMENT_TIMELINE_ID}`) {
      revealAnchor(window.location.hash);
    }
  }, []);

  if (entries.length === 0) return null;

  return (
    <section
      id={RETIREMENT_TIMELINE_ID}
      aria-labelledby="retirement-timeline-heading"
      data-stale={stale}
      className="space-y-4 rounded-3xl border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-6 shadow-sm"
    >
      <header className="space-y-1">
        <h2
          id="retirement-timeline-heading"
          className="text-2xl font-semibold text-[var(--surface-card-color)]"
        >
          {t('pensionForecast.timeline.heading')}
        </h2>
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t('pensionForecast.timeline.intro')}
        </p>
        {stale && (
          <p className="text-sm font-medium text-[var(--surface-card-color)]">
            {t('pensionForecast.timeline.outOfDate')}
          </p>
        )}
      </header>
      <ol
        className={`divide-y divide-[var(--surface-card-border)] ${stale ? 'opacity-60' : ''}`}
      >
        {entries.map((entry, index) => (
          <li
            key={`${entry.kind}-${entry.owner}-${entry.sortKey}-${index}`}
            className="grid gap-1 py-3 sm:grid-cols-[14rem_1fr] sm:gap-4"
          >
            <div>
              <p className="font-semibold text-[var(--surface-card-color)]">
                <time dateTime={entry.date ?? String(entry.year)}>
                  {entry.date
                    ? longDate(entry.date, i18n.language)
                    : entry.year}
                </time>
              </p>
              <p className="text-xs text-[var(--surface-muted-color)]">
                {agesText(entry, t, people.length > 1)}
              </p>
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[var(--surface-card-color)]">
                {t(`pensionForecast.timeline.titles.${entry.kind}`)}
                {entry.passed && (
                  <span className="ml-2 rounded-full border border-[var(--surface-card-border)] px-2 py-0.5 text-xs font-normal text-[var(--surface-muted-color)]">
                    {t('pensionForecast.timeline.passed')}
                  </span>
                )}
              </h3>
              <p className="text-sm text-[var(--surface-muted-color)]">
                {factText(entry, t, i18n.language, formatMoney)}
              </p>
              <div className="text-[var(--surface-card-color)]">
                <EntryLink entry={entry} selectedOwner={people[0].owner} />
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
