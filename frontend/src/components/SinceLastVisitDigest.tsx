import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Account } from '../types';
import { getAlerts, getDividends, getGroupMovers } from '../api';
import { holdingsFromAccounts } from '../lib/dividends';
import { money, signedPercent } from '../lib/money';
import {
  buildSinceLastVisitDigest,
  moversWindowDays,
  visitDay,
  type SinceLastVisitDigest as Digest,
} from '../lib/sinceLastVisit';
import { recordDismissal, recordVisit, type VisitSource } from '../lib/lastVisitStore';
import { useMenuView } from '../lib/menuView';
import {
  currentVerdictText,
  verdictChangeText,
} from '../lib/planVerdictChange';
import {
  usePlanSinceVisitFeed,
  type PlanSinceVisit,
} from '../lib/planVerdictFeed';

const MOVERS_FETCH_LIMIT = 10;

const ownersFromAccounts = (accounts: Account[]): string[] =>
  Array.from(
    new Set(accounts.map((acct) => acct.owner).filter((o): o is string => Boolean(o)))
  ).sort();

type Props = {
  slug: string;
  /** The loaded group's accounts; null until the portfolio has loaded. */
  accounts: Account[] | null;
};

/**
 * The retirement plan's line (#12079), then what was cleared or changed since
 * the last check (#12188). Information only.
 */
function PlanLines({ visit }: { visit: PlanSinceVisit }) {
  const { t, i18n } = useTranslation();
  const { change, current, cleared, settingsChanged } = visit;
  const since: string[] = [];
  if (cleared !== null) {
    since.push(
      t('planVerdict.cleared', {
        count: cleared,
        defaultValue_one: '{{count}} plan status check has cleared since then.',
        defaultValue_other:
          '{{count}} plan status checks have cleared since then.',
      })
    );
  }
  if (settingsChanged !== null) {
    since.push(
      settingsChanged
        ? t('planVerdict.settingsChanged', 'Plan settings changed since then.')
        : t(
            'planVerdict.settingsUnchanged',
            'Plan settings are unchanged since then.'
          )
    );
  }
  return (
    <>
      <p data-testid="since-last-visit-plan">
        {change
          ? verdictChangeText(t, change, i18n.language).join(' ')
          : currentVerdictText(t, current, i18n.language)}
      </p>
      {since.length > 0 && (
        <p data-testid="since-last-visit-checks">{since.join(' ')}</p>
      )}
    </>
  );
}

/**
 * Dismissible "since you were last here" card (#7835). It fetches only once
 * the portfolio has loaded, so it never delays the dashboard's first paint.
 * The retirement plan line (#12079) comes first and arrives later, from the
 * Dashboard's plan status, which runs the saved plan in the background. The
 * simple menu view leaves out share-price movers and dividends (#12188).
 */
export function SinceLastVisitDigest({ slug, accounts }: Props) {
  const { t } = useTranslation();
  const planVisit = usePlanSinceVisitFeed();
  const simple = useMenuView() === 'simple';
  const [since, setSince] = useState<number | null>(null);
  const [source, setSource] = useState<VisitSource>('local');
  const [digest, setDigest] = useState<Digest | null>(null);
  const [dismissed, setDismissed] = useState(false);

  // Recorded on mount, in parallel with the portfolio load, so the card's
  // own fetches below still wait only on ``accounts`` and ``since`` (#11195).
  useEffect(() => {
    setDigest(null);
    setDismissed(false);
    setSince(null);
    if (!slug) return;
    let cancelled = false;
    void recordVisit(slug, Date.now()).then((visit) => {
      if (cancelled) return;
      setSource(visit.source);
      setSince(visit.since);
    });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const owners = useMemo(() => (accounts ? ownersFromAccounts(accounts) : []), [accounts]);
  const heldTickers = useMemo(
    () => (accounts ? Array.from(holdingsFromAccounts(accounts).keys()) : []),
    [accounts]
  );
  const ready = Boolean(accounts) && since !== null;
  const days = useMemo(
    () => (since === null ? 1 : moversWindowDays(since, Date.now())),
    [since]
  );

  useEffect(() => {
    if (!ready || since === null) return;
    let cancelled = false;
    // Async wrappers turn a synchronous throw into a rejected source rather
    // than an uncaught error, so one bad source never hides the others.
    Promise.allSettled([
      (async () =>
        simple ? null : getGroupMovers(slug, days, MOVERS_FETCH_LIMIT))(),
      (async () => getAlerts())(),
      (async () =>
        simple ? null : getDividends({ start: visitDay(since) }))(),
    ]).then(([movers, alerts, dividends]) => {
      if (cancelled) return;
      const value = <T,>(result: PromiseSettledResult<T>, label: string): T | null => {
        if (result.status === 'fulfilled') return result.value;
        console.warn(`Since-last-visit digest: ${label} unavailable`, result.reason);
        return null;
      };
      setDigest(
        buildSinceLastVisitDigest({
          since,
          movers: value(movers, 'movers'),
          alerts: value(alerts, 'alerts'),
          dividends: value(dividends, 'dividends'),
          owners,
          heldTickers,
        })
      );
    });
    return () => {
      cancelled = true;
    };
  }, [ready, since, slug, days, owners, heldTickers, simple]);

  if (dismissed || since === null || !digest) return null;

  const dismiss = () => {
    // recordDismissal never rejects: a server failure falls back to localStorage.
    void recordDismissal(slug, Date.now(), source);
    setDismissed(true);
  };
  const title = t('sinceLastVisit.title', 'Since you were last here');
  const dividendAmounts = Object.entries(digest.dividends?.amounts ?? {})
    .map(([currency, amount]) => money(amount, currency))
    .join(', ');

  return (
    <section
      aria-label={title}
      className="mb-4 rounded p-4 text-sm"
      style={{
        background: 'var(--summary-card-bg)',
        border: '1px solid var(--summary-card-border)',
        color: 'var(--summary-card-value)',
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2" style={{ flex: '1 1 16rem', minWidth: 0 }}>
          <h2 className="text-base font-semibold">{title}</h2>
          {planVisit && <PlanLines visit={planVisit} />}
          {/* Window-neutral on purpose: alerts and dividends are cut at the
              visit, but movers cover the last `days` days (#11196). */}
          <p>
            {t('sinceLastVisit.since', 'Your last visit was on {{date}}.', {
              date: new Date(since).toLocaleString(),
            })}
          </p>
          {digest.nothingChanged && !simple ? (
            <p>
              {t(
                'sinceLastVisit.nothingChanged',
                'Nothing notable: no big movers over the last {{days}} days, and no alerts or dividends since your last visit.',
                { days }
              )}
            </p>
          ) : (
            <ul className="list-disc space-y-1 pl-5">
              {!simple && (
                <li>
                  {digest.movers === null
                    ? t('sinceLastVisit.moversUnavailable', 'Movers are unavailable right now.')
                    : digest.movers.length === 0
                      ? t(
                          'sinceLastVisit.noMovers',
                          'No big movers among your holdings over the last {{days}} days.',
                          { days }
                        )
                      : t('sinceLastVisit.movers', 'Biggest movers over the last {{days}} days: {{list}}', {
                          days,
                          list: digest.movers
                            .map((row) => `${row.ticker} ${signedPercent(row.change_pct / 100)}`)
                            .join(', '),
                        })}
                </li>
              )}
              <li>
                {digest.alerts === null
                  ? t('sinceLastVisit.alertsUnavailable', 'Alerts are unavailable right now.')
                  : digest.alerts.length === 0
                    ? t('sinceLastVisit.noAlerts', 'No alert thresholds crossed.')
                    : t('sinceLastVisit.alerts', 'Alerts: {{list}}', {
                        list: digest.alerts.map((alert) => alert.message).join('; '),
                      })}
              </li>
              {!simple && (
                <li>
                  {digest.dividends === null
                    ? t('sinceLastVisit.dividendsUnavailable', 'Dividends are unavailable right now.')
                    : digest.dividends.payments === 0
                      ? t('sinceLastVisit.noDividends', 'No dividends paid.')
                      : t('sinceLastVisit.dividends', 'Dividends paid: {{amount}} ({{payments}} payments)', {
                          amount: dividendAmounts,
                          payments: digest.dividends.payments,
                        })}
                </li>
              )}
            </ul>
          )}
        </div>
        <button type="button" onClick={dismiss} className="shrink-0">
          {t('sinceLastVisit.dismiss', 'Dismiss')}
        </button>
      </div>
    </section>
  );
}

export default SinceLastVisitDigest;
