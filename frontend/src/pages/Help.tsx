import { Link } from "react-router-dom";
import { GlossaryLink } from "../components/GlossaryModal";
import { useTranslation } from "react-i18next";
import SectionCard from "../components/SectionCard";
import OfficialServicesCard from "../components/OfficialServicesCard";
import { useConfig } from "../ConfigContext";
import type { Mode } from "../modes";
import { HELP_PAGES, visibleHelpPages } from "../lib/helpPages";
import { RETIREMENT_GLOSSARY_ANCHOR } from "../lib/retirementGlossary";
import { isAdvancedAnalyticsEnabled, isModeEnabled } from "../routes/registry";
import {
  TAX_RULES_CHECKED_ON,
  TAX_RULES_FIRST_DAY,
  TAX_RULES_LAST_DAY,
  TAX_RULES_TAX_YEAR,
} from "../utils/taxRules.generated";

// Default issue tracker URL used when VITE_ISSUE_TRACKER_URL is not set.
// Deployments using a different tracker (Jira, GitLab, self-hosted, ...) can
// override this via the environment variable without code changes.
const DEFAULT_ISSUES_URL = "https://github.com/leonarduk/allotmint/issues/new";

// Vite exposes env vars prefixed with VITE_ on import.meta.env. Fall back to
// the default when the variable is unset or empty so the link is never
// undefined.
const ISSUES_URL =
  (import.meta.env.VITE_ISSUE_TRACKER_URL as string | undefined)?.trim() ||
  DEFAULT_ISSUES_URL;

// Retirement start-here order (#11890): mode -> i18n key suffix under help.startHere.
const START_HERE_STEPS: ReadonlyArray<readonly [Mode, string, string]> = [
  ["pension", "pension", "Pension Forecast: see whether your pensions, savings and State Pension are projected to cover your planned spending, for one person or a household."],
  ["taxtools", "taxtools", "Tax & Cash: check how much of your ISA and pension allowances you have used this tax year."],
  ["cashdrag", "cashdrag", "Cash Drag: see how much idle cash you hold and what it earns compared with the rates its account allows."],
  ["rebalance", "rebalance", "Strategy: compare your current mix of investments with a target allocation."],
];

export default function Help() {
  const { t, i18n } = useTranslation();
  // The rules table's dates are "YYYY-MM-DD"; read them as local calendar days,
  // written the British way in English.
  const longDate = (day: string) =>
    new Date(`${day}T00:00:00`).toLocaleDateString(
      i18n.language === "en" ? "en-GB" : i18n.language,
      { day: "numeric", month: "long", year: "numeric" },
    );
  const { tabs, disabledTabs } = useConfig();
  const visiblePages = visibleHelpPages(tabs, disabledTabs);
  // /metrics-explained is only mounted with the advanced-analytics routes;
  // don't link a glossary that would 404 on this deployment (#7476).
  const glossaryEnabled = isAdvancedAnalyticsEnabled(tabs, disabledTabs);

  const startSteps = START_HERE_STEPS.flatMap(([mode, key, fallback]) => {
    // Cash Drag is a tab of Tax & Cash (#12035), so Help does not list it on
    // its own, but it is still a step to visit.
    const pages = mode === "cashdrag" ? HELP_PAGES : visiblePages;
    const entry = isModeEnabled(mode, tabs, disabledTabs)
      ? pages.find((page) => page.mode === mode)
      : undefined;
    return entry ? [{ entry, key, fallback }] : [];
  });

  return (
    <div className="container mx-auto max-w-3xl space-y-8 p-4">
      <header>
        <h1 className="mb-1 text-2xl font-bold md:text-4xl">
          {t("help.title", "Help & Getting Started")}
        </h1>
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t(
            "help.intro",
            "A quick guide to what each page in AllotMint is for, plus how to look up unfamiliar terms and how to report a problem.",
          )}
        </p>
      </header>

      {startSteps.length > 0 && (
        <SectionCard
          title={t("help.startHere.title", "Planning for retirement: start here")}
          defaultOpen
        >
          <p className="text-sm text-[var(--surface-muted-color)]">
            {t(
              "help.startHere.intro",
              "If retirement is your goal, these pages are worth visiting in this order. Each one shows information and arithmetic from your own records; none of it is advice.",
            )}
          </p>
          {isModeEnabled("pension", tabs, disabledTabs) && (
            <p className="mt-2 text-sm">
              {t(
                "help.startHere.setup",
                "The guided setup asks for the facts the forecast uses, one step at a time, and ends on the plan status.",
              )}{" "}
              <Link
                to="/pension/setup"
                className="font-medium text-blue-600 hover:underline"
              >
                {t("help.startHere.setupLink", "Set up your plan")}
              </Link>
            </p>
          )}
          <ol className="mt-2 list-decimal space-y-2 pl-5">
            {startSteps.map(({ entry, key, fallback }) => (
              <li key={entry.path}>
                <Link
                  to={entry.path}
                  className="font-medium text-blue-600 hover:underline"
                >
                  {t(entry.titleKey, entry.titleDefault)}
                </Link>
                <p className="text-sm text-[var(--surface-muted-color)]">
                  {t(`help.startHere.${key}`, fallback)}
                </p>
              </li>
            ))}
          </ol>
          {glossaryEnabled && (
            <p className="mt-3 text-sm text-[var(--surface-muted-color)]">
              {t(
                "help.startHere.glossary",
                "Unfamiliar words such as today’s money, tax-free cash or runway are explained in the retirement terms section of the glossary.",
              )}{" "}
              <GlossaryLink
                to={`/metrics-explained#${RETIREMENT_GLOSSARY_ANCHOR}`}
                className="text-blue-600 hover:underline"
              >
                {t("help.startHere.glossaryLink", "Open the retirement terms")}
              </GlossaryLink>
            </p>
          )}
        </SectionCard>
      )}

      <SectionCard
        title={t("help.pagesTitle", "What each page does")}
        defaultOpen
      >
        <dl className="space-y-3">
          {visiblePages.map((entry) => (
            <div key={entry.path}>
              <dt>
                <Link
                  to={entry.path}
                  className="font-medium text-blue-600 hover:underline"
                >
                  {t(entry.titleKey, entry.titleDefault)}
                </Link>
              </dt>
              <dd className="text-sm text-[var(--surface-muted-color)]">
                {t(entry.descriptionKey, entry.descriptionDefault)}
              </dd>
            </div>
          ))}
        </dl>
      </SectionCard>

      {glossaryEnabled && (
        <SectionCard
          title={t("help.glossaryTitle", "Metrics glossary")}
          defaultOpen
        >
          <p className="text-sm text-[var(--surface-muted-color)]">
            {t(
              "help.glossaryDescription",
              "Not sure what a metric like Sharpe ratio, max drawdown or tracking error means? The glossary explains the terms used throughout the app.",
            )}
          </p>
          <GlossaryLink
            to="/metrics-explained"
            className="mt-2 inline-block rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700"
          >
            {t("help.glossaryLink", "Open the metrics glossary")}
          </GlossaryLink>
        </SectionCard>
      )}

      <SectionCard
        title={t("help.taxRules.title", "Tax and pension rules")}
        defaultOpen
      >
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t("help.taxRules.body", {
            rulesYear: TAX_RULES_TAX_YEAR,
            from: longDate(TAX_RULES_FIRST_DAY),
            to: longDate(TAX_RULES_LAST_DAY),
            checkedOn: longDate(TAX_RULES_CHECKED_ON),
          })}
        </p>
      </SectionCard>

      <OfficialServicesCard />

      <SectionCard title={t("help.reportTitle", "Report a problem")} defaultOpen>
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t(
            "help.reportDescription",
            "Found a bug or something confusing? Let us know on GitHub so it can be tracked and fixed.",
          )}
        </p>
        <a
          href={ISSUES_URL}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-block rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700"
        >
          {t("help.reportLink", "Open a GitHub issue")}
        </a>
      </SectionCard>
    </div>
  );
}
