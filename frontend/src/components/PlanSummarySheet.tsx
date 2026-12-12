import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { PensionForecastResponse, PensionPlanNote } from '../api';
import type { PlanGap, PlanPerson } from '../hooks/usePlanGaps';
import {
  formatPlanMoney,
  formatProjectedMoney,
} from '../lib/savingsVerdictText';
import { drawdownRules } from '../utils/drawdownRules';
import { planNoteText } from '../utils/planNoteText';
import {
  planVerdict,
  type ForecastRequest,
  type PlanInput,
  type SavedPlan,
} from '../utils/savedPlan';
import { UK_PENSION_FIGURES_TAX_YEAR } from '../utils/ukPensionFigures';
import type { WhatIfLine } from '../utils/whatIfLines';
import { GapItem, RestsOn, Verdict } from './PlanStatusCard';
import { TimelineList } from './RetirementTimeline';

/**
 * The one-page summary of a saved plan (#12100): what is printed or saved as
 * PDF. Every figure is the plan status's or the forecast's own; nothing here
 * works out a second answer. Information only.
 */

export type ReadyPlan = Extract<SavedPlan, { kind: 'ready' }>;

const listClass = 'list-disc pl-5';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1 break-inside-avoid">
      <h3 className="border-b border-[var(--surface-card-border)] pb-0.5 font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The lowest balance, which the run-out wording of the verdict leaves out. */
function LowestAfterRunOut({ plan }: { plan: PlanInput }) {
  const { t } = useTranslation();
  const { outlook } = planVerdict(plan);
  if (!outlook || outlook.runOutYear === null) return null;
  return (
    <p>
      {t('planSummary.lowestBalance', {
        amount: formatProjectedMoney(outlook.lowest.balance),
        year: outlook.lowest.year,
      })}
    </p>
  );
}

function StatusSection({ plan }: { plan: PlanInput | null }) {
  const { t } = useTranslation();
  return (
    <Section title={t('planStatus.heading')}>
      {plan ? (
        <>
          <Verdict plan={plan} />
          <LowestAfterRunOut plan={plan} />
        </>
      ) : (
        <p data-testid="plan-status-verdict">{t('planStatus.noVerdict')}</p>
      )}
    </Section>
  );
}

/** The inputs one person's forecast was asked with. */
function personAssumption(
  t: TFunction,
  name: string,
  request: ForecastRequest,
  forecast: PensionForecastResponse
): string {
  const spa = forecast.state_pension_age;
  return t(spa ? 'planSummary.personFromAge' : 'planSummary.person', {
    name,
    until: request.deathAge,
    statePension: formatPlanMoney(request.statePensionAnnual ?? 0),
    contributions: formatPlanMoney(request.contributionMonthly ?? 0),
    spa,
  });
}

/** Expected lump sums and annuities, then the rules for drawing the pensions. */
function planAssumptions(t: TFunction, plan: PlanInput): string[] {
  const lumpSums = plan.people.flatMap((person) =>
    (person.lumpSums ?? []).map((lump) =>
      t(lump.label ? 'planSummary.lumpSumNamed' : 'planSummary.lumpSum', {
        name: person.name,
        amount: formatPlanMoney(lump.amount),
        year: lump.year,
        label: lump.label,
      })
    )
  );
  const annuities = plan.people.flatMap(({ name, annuity }) =>
    annuity
      ? t('planSummary.annuity', {
          name,
          price: formatPlanMoney(annuity.price_gbp),
          amount: formatPlanMoney(annuity.annual_income_gbp),
          age: annuity.start_age,
        })
      : []
  );
  const { taxFreeRule, orderRule } = drawdownRules(
    t,
    plan.drawdown,
    formatPlanMoney
  );
  return [
    ...(lumpSums.length ? lumpSums : [t('planSummary.noLumpSums')]),
    ...annuities,
    taxFreeRule,
    orderRule,
  ];
}

function AssumptionsSection({
  saved,
  people,
}: {
  saved: ReadyPlan;
  people: PlanPerson[];
}) {
  const { t } = useTranslation();
  const { plan, settings, requests, forecasts } = saved;
  const inflation = forecasts[0]?.inflation_pct;
  const lines = [
    ...(inflation === undefined
      ? []
      : [t('planSummary.inflation', { pct: inflation })]),
    ...people.map((person, index) =>
      personAssumption(t, person.name, requests[index], forecasts[index])
    ),
    ...(plan ? planAssumptions(t, plan) : []),
  ];
  return (
    <Section title={t('planSummary.assumptions')}>
      {plan && <RestsOn plan={plan} settings={settings} />}
      <ul className={listClass} data-testid="plan-summary-assumptions">
        {lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
    </Section>
  );
}

/** Each person's defined benefit schemes: an income promise, not pot money. */
function dbPensionLines(
  t: TFunction,
  saved: ReadyPlan,
  people: PlanPerson[]
): string[] {
  // With no cashflow there is one person, whose schemes are in the settings.
  const schemes = saved.plan
    ? saved.plan.people.map((p) => [p.name, p.dbPensions] as const)
    : [[people[0]?.name, saved.settings.db_pensions] as const];
  return schemes.flatMap(([name, list]) =>
    (list ?? []).map((scheme) =>
      t('planSummary.forPerson', {
        name,
        detail: t('pensionForecast.combine.dbPension', {
          scheme: scheme.name,
          amount: formatPlanMoney(scheme.annual_income_gbp),
          age: scheme.normal_retirement_age,
        }),
      })
    )
  );
}

function savingsLine(t: TFunction, isas: PlanInput['isas']): string {
  return 'total' in isas
    ? t('pensionForecast.combine.isaStart', {
        amount: formatPlanMoney(isas.total),
      })
    : t('pensionForecast.combine.isaFailed', { error: isas.error });
}

function TodaySection({
  saved,
  people,
}: {
  saved: ReadyPlan;
  people: PlanPerson[];
}) {
  const { t } = useTranslation();
  const lines = [
    ...people.map((person, index) =>
      t('planSummary.pensionPot', {
        name: person.name,
        amount: formatPlanMoney(saved.forecasts[index].pension_pot_gbp),
      })
    ),
    ...dbPensionLines(t, saved, people),
    ...(saved.plan ? [savingsLine(t, saved.plan.isas)] : []),
  ];
  return (
    <Section title={t('planSummary.today')}>
      <ul className={listClass} data-testid="plan-summary-today">
        {lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
    </Section>
  );
}

function WhatIfSection({
  names,
  lines,
}: {
  names: string[];
  lines: WhatIfLine[] | null;
}) {
  const { t } = useTranslation();
  const [first, ...others] = names;
  return (
    <Section title={t('pensionForecast.compare.heading')}>
      {others.length > 0 && (
        <p>
          {t('pensionForecast.compare.onlyOne', {
            name: first,
            others: others.join(', '),
          })}
        </p>
      )}
      {lines === null ? (
        <p>{t('planSummary.whatIfsLoading')}</p>
      ) : (
        <ul className={listClass} data-testid="plan-summary-what-ifs">
          {lines.map((line) => (
            <li key={line.id}>
              <span className="font-medium">{line.label}</span> {line.text}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function GapsSection({ gaps }: { gaps: PlanGap[] | null }) {
  const { t } = useTranslation();
  return (
    <Section title={t('planStatus.gapsHeading')}>
      {gaps === null ? (
        <p>{t('planStatus.gapsLoading')}</p>
      ) : gaps.length === 0 ? (
        <p>{t('planStatus.noGaps')}</p>
      ) : (
        <ul className={listClass} data-testid="plan-summary-gaps">
          {gaps.map((gap, index) => (
            <li key={`${gap.kind}-${index}`} data-gap={gap.kind}>
              <GapItem gap={gap} where="dashboard" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export default function PlanSummarySheet({
  saved,
  people,
  gaps,
  whatIfs,
  note,
}: {
  saved: ReadyPlan;
  people: PlanPerson[];
  gaps: PlanGap[] | null;
  /** Null while they are being worked out. */
  whatIfs: WhatIfLine[] | null;
  /** The owner's own note on the plan (#12191); null when there is none. */
  note: PensionPlanNote | null;
}) {
  const { t, i18n } = useTranslation();
  // UK order in English, as the key dates below are written.
  const locale = i18n.language === 'en' ? 'en-GB' : i18n.language;
  const date = new Date().toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return (
    <article
      data-testid="plan-summary-sheet"
      className="plan-summary-sheet space-y-3 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-6 text-sm text-[var(--surface-card-color)] print:border-0 print:p-0 print:text-[11px] print:leading-snug"
    >
      <header>
        <h2 className="text-xl font-semibold print:text-base">
          {t('planSummary.heading', {
            names: people.map((person) => person.name).join(' + '),
          })}
        </h2>
        <p>
          {t('planSummary.prepared', {
            date,
            year: UK_PENSION_FIGURES_TAX_YEAR,
          })}
        </p>
      </header>
      <StatusSection plan={saved.plan} />
      {note && (
        <Section title={t('planStatus.note.heading')}>
          <p data-testid="plan-summary-note">
            {planNoteText(t, note, i18n.language)}
          </p>
        </Section>
      )}
      <AssumptionsSection saved={saved} people={people} />
      <TodaySection saved={saved} people={people} />
      {saved.plan && (
        <WhatIfSection
          names={people.map((person) => person.name)}
          lines={whatIfs}
        />
      )}
      <Section title={t('pensionForecast.timeline.heading')}>
        <TimelineList {...saved.timeline} formatMoney={formatPlanMoney} />
      </Section>
      {/* The historical range (#12072) is not on main yet; it becomes a
          Section here. */}
      <GapsSection gaps={gaps} />
      <footer className="border-t border-[var(--surface-card-border)] pt-1 text-xs">
        {t('planSummary.footer', { date })}
      </footer>
    </article>
  );
}
