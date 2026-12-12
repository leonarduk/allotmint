import { useState } from 'react';
import { Link } from 'react-router-dom';
import { GlossaryLink } from './GlossaryModal';
import { useTranslation } from 'react-i18next';
import { useConfig } from '../ConfigContext';
import { isModeEnabled } from '../pageManifest';
import { isAdvancedAnalyticsEnabled } from '../routes/registry';
import { visibleHelpPages } from '../lib/helpPages';
import { useHasSavedPlan } from '../hooks/useHasSavedPlan';
import type { OwnerSummary } from '../types';
import type { Mode } from '../modes';
import { loadJSON, saveJSON } from '../utils/storage';
import { useViewportWidth } from '../hooks/useViewportWidth';

// Persisted once the user dismisses the banner so it never reappears (#7827).
export const FIRST_RUN_HELP_DISMISSED_KEY = 'allotmint.firstRunHelpDismissed';

// The handful of pages a first-time user most needs pointing at (the card
// links on to the full Help list). Their copy comes from HELP_PAGES so the
// banner and the Help page cannot drift.
const KEY_PAGE_MODES: Mode[] = ['group', 'allocation', 'performance'];

// Below this width the card starts collapsed to one line so it does not push
// the portfolio total off the first phone screen (#11892).
export const FIRST_RUN_HELP_COMPACT_BELOW_PX = 640;

/** The way into the guided setup (#12078); nobody is sent through it. */
function SetupPlanLink({ withIntro }: { withIntro: boolean }) {
  const { t } = useTranslation();
  return (
    <p>
      <Link
        to="/pension/setup"
        className="inline-block rounded-full bg-blue-600 px-4 py-2 font-semibold text-white"
      >
        {t('firstRunHelp.setup', 'Set up your plan')}
      </Link>
      {withIntro && (
        <span className="ml-2">
          {t(
            'firstRunHelp.setupIntro',
            'A few questions about the facts the retirement forecast uses. Every step can be skipped.'
          )}
        </span>
      )}
    </p>
  );
}

/**
 * Inline, non-blocking orientation banner for the dashboard. Points new users
 * at the Help page and glossary, which otherwise live behind the Settings menu.
 * It goes once a plan is saved: the plan status carries its links (#12190).
 */
export function FirstRunHelpBanner({
  owners = [],
}: {
  /** Null while the owners are still loading. */
  owners?: OwnerSummary[] | null;
}) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const [dismissed, setDismissed] = useState(() =>
    loadJSON<boolean>(FIRST_RUN_HELP_DISMISSED_KEY, false)
  );

  const compact = useViewportWidth() < FIRST_RUN_HELP_COMPACT_BELOW_PX;
  const [expanded, setExpanded] = useState(false);
  const showDetails = !compact || expanded;

  const wanted = !dismissed && isModeEnabled('help', tabs, disabledTabs);
  // The guided setup is part of Pension Forecast (#12078).
  const setupEnabled = isModeEnabled('pension', tabs, disabledTabs);
  const planSaved = useHasSavedPlan(owners, wanted && setupEnabled);
  // Not painted until the answer is known, so it never appears and then goes.
  if (!wanted || planSaved !== false) return null;

  // The glossary only exists where the advanced-analytics routes are mounted;
  // don't offer a link that would land on nothing (#7476, #11616).
  const glossaryEnabled = isAdvancedAnalyticsEnabled(tabs, disabledTabs);

  const keyPages = visibleHelpPages(tabs, disabledTabs).filter((entry) =>
    KEY_PAGE_MODES.includes(entry.mode)
  );

  const dismiss = () => {
    setDismissed(true);
    try {
      saveJSON(FIRST_RUN_HELP_DISMISSED_KEY, true);
    } catch (err) {
      // Storage can be blocked (private mode, quota); the banner still hides
      // for this session, it just may show again on the next visit.
      console.warn('Could not persist first-run help dismissal', err);
    }
  };

  return (
    <section
      aria-label={t('firstRunHelp.title', 'New to AllotMint?')}
      className={`mb-4 rounded text-sm ${compact ? 'p-2' : 'p-4'}`}
      style={{
        // Theme variables (not Tailwind dark:) so it follows the in-app
        // light/dark toggle, matching the summary cards around it.
        background: 'var(--summary-card-bg)',
        border: '1px solid var(--summary-card-border)',
        color: 'var(--summary-card-value)',
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        {/* Grows to fill the row but wraps the dismiss button below it on
            narrow screens instead of squeezing the copy into a sliver. */}
        <div className="space-y-2" style={{ flex: '1 1 16rem', minWidth: 0 }}>
          <h2 className="text-base font-semibold">
            {t('firstRunHelp.title', 'New to AllotMint?')}
          </h2>
          {/* Shown even when collapsed: it is the first thing to do (#12078). */}
          {setupEnabled && <SetupPlanLink withIntro={showDetails} />}
          {showDetails && (
            <p>
              {t(
                'help.intro',
                'A quick guide to what each page in AllotMint is for, plus how to look up unfamiliar terms and how to report a problem.'
              )}
            </p>
          )}
          {showDetails && keyPages.length > 0 && (
            <ul className="list-disc space-y-1 pl-5">
              {keyPages.map((entry) => (
                <li key={entry.path}>
                  <Link to={entry.path} className="font-medium">
                    {t(entry.titleKey, entry.titleDefault)}
                  </Link>
                  {': '}
                  <span>
                    {t(entry.descriptionKey, entry.descriptionDefault)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {compact && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="px-1 py-1 font-semibold"
            >
              {expanded
                ? t('firstRunHelp.hideGuide', 'Hide guide')
                : t('firstRunHelp.showGuide', 'Show guide')}
            </button>
          )}
          {showDetails && (
            <div className="flex flex-wrap gap-3">
              <Link to="/help" className="px-1 py-1 font-semibold">
                {t('firstRunHelp.openHelp', 'Open Help & Getting Started')}
              </Link>
              {glossaryEnabled && (
                <GlossaryLink to="/metrics-explained" className="px-1 py-1">
                  {t('help.glossaryLink', 'Open the metrics glossary')}
                </GlossaryLink>
              )}
            </div>
          )}
        </div>
        <button type="button" onClick={dismiss} className="shrink-0">
          {t('firstRunHelp.dismiss', "Got it, don't show again")}
        </button>
      </div>
    </section>
  );
}
