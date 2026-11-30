import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  getOwners,
  getUserConfig,
  updateUserConfig,
  getApprovals,
  addApproval,
  removeApproval,
} from '../api';
import type { Approval, OwnerSummary, UserConfig } from '../types';
import { useAuth } from '../AuthContext';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';
import { findOwnerForUser, sanitizeOwners } from '../utils/owners';
import WorkspaceTabsToggle from '../components/WorkspaceTabsToggle';

/**
 * Distinguish permission/session failures from generic ones so the approvals
 * error message tells the user something actionable instead of a blanket
 * "Failed to ..." (#5215 -- a 403 here was previously indistinguishable from
 * a network hiccup).
 */
function approvalsErrorMessage(
  err: unknown,
  fallback: string,
  t: TFunction,
): string {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (status === 403) {
    return t(
      'userConfig.approvalsForbidden',
      "You don't have permission to view or manage approvals for this account."
    );
  }
  if (status === 401) {
    return t(
      'userConfig.approvalsSessionExpired',
      'Your session has expired. Sign in again to manage approvals.'
    );
  }
  return fallback;
}

/**
 * Trading-rule limits must be whole numbers of 0 or more; blank (undefined)
 * means "use the deployment default" (#10916 -- a stray "-" used to save
 * negative limits that corrupted the compliance rules).
 */
function isInvalidLimit(value: number | null | undefined): boolean {
  return value != null && (!Number.isInteger(value) || value < 0);
}

/** Fall-from-peak alert % (#11471): 0 turns it off, so blank and 0–90 are valid. */
const MAX_PEAK_DROP_PCT = 90;

function isInvalidPeakDrop(value: number | null | undefined): boolean {
  return (
    value != null &&
    (!Number.isFinite(value) || value < 0 || value > MAX_PEAK_DROP_PCT)
  );
}

function PeakDropField({
  value,
  onChange,
}: {
  value: number | undefined;
  onChange: (value: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const invalid = isInvalidPeakDrop(value);
  return (
    <div>
      <label htmlFor="userConfig-peakDrop" className="block text-sm">
        {t('userConfig.peakDrop', 'Fall-from-peak alert (%)')}
      </label>
      <p
        id="userConfig-peakDrop-help"
        className="text-xs text-[var(--surface-muted-color)]"
      >
        {t(
          'userConfig.peakDropHelp',
          'Alert when a holding falls this far below its highest close since you bought it. Enter 0 to turn it off.'
        )}
      </p>
      <input
        id="userConfig-peakDrop"
        type="number"
        min={0}
        max={MAX_PEAK_DROP_PCT}
        step="any"
        className="w-full border p-1"
        aria-describedby={
          invalid
            ? 'userConfig-peakDrop-help userConfig-peakDrop-error'
            : 'userConfig-peakDrop-help'
        }
        aria-invalid={invalid}
        value={value ?? ''}
        onChange={(e) =>
          onChange(e.target.value ? Number(e.target.value) : undefined)
        }
      />
      {invalid && (
        <p id="userConfig-peakDrop-error" className="text-xs text-red-500">
          {t(
            'userConfig.peakDropInvalid',
            'Enter a number from 0 (off) to 90.'
          )}
        </p>
      )}
    </div>
  );
}

type UserConfigPageProps = {
  selectedOwner?: string;
};

export default function UserConfigPage({ selectedOwner = '' }: UserConfigPageProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  const [ownersLoading, setOwnersLoading] = useState(true);
  const [owner, setOwner] = useState('');
  // #7206 follow-up: owner resolution runs in an effect, one commit after the
  // render that first shows a populated owner list. Gating the "choose an
  // owner" prompt on `!owner` alone let it flash for a frame whenever the
  // owner was about to auto-resolve (selectedOwner match or
  // findOwnerForUser match). Only show the prompt once resolution has
  // actually been attempted and still came up empty.
  const [ownerResolutionAttempted, setOwnerResolutionAttempted] = useState(false);
  const [cfg, setCfg] = useState<UserConfig>({});
  const [status, setStatus] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [newTicker, setNewTicker] = useState('');
  const [newDate, setNewDate] = useState('');
  const [approvalsError, setApprovalsError] = useState<string | null>(null);

  const placeholder =
    'https://www.gravatar.com/avatar/00000000000000000000000000000000?d=mp&f=y&s=192';

  useEffect(() => {
    getOwners()
      .then((os) => setOwners(sanitizeOwners(os)))
      .catch(() => {
        setOwners([]);
      })
      .finally(() => setOwnersLoading(false));
  }, []);

  useEffect(() => {
    if (!owners.length) return;
    setOwner((current) => {
      if (current) return current;
      if (selectedOwner && owners.some((o) => o.owner === selectedOwner)) {
        return selectedOwner;
      }
      const matched = findOwnerForUser(owners, user)?.owner;
      if (matched) return matched;
      // #7206: "Consider defaulting to the first owner when there is
      // exactly one plausible match" -- a single-owner deployment
      // shouldn't force an explicit pick from a one-item dropdown.
      if (owners.length === 1) return owners[0].owner;
      return '';
    });
    setOwnerResolutionAttempted(true);
  }, [owners, user, selectedOwner]);

  useEffect(() => {
    if (owner) {
      getUserConfig(owner)
        .then((res) => {
          const toArrayOrUndefined = (val: unknown): string[] | undefined =>
            Array.isArray(val) ? val : undefined;
          setCfg({
            ...res,
            approval_exempt_tickers: toArrayOrUndefined(
              res.approval_exempt_tickers
            ),
            approval_exempt_types: toArrayOrUndefined(
              res.approval_exempt_types
            ),
          });
        })
        .catch(() => {
          setCfg({});
        });
      getApprovals(owner)
        .then((res) => {
          setApprovals(res.approvals);
          setApprovalsError(null);
        })
        .catch((err) => {
          setApprovals([]);
          setApprovalsError(
            approvalsErrorMessage(
              err,
              t('userConfig.loadApprovalsFailed', 'Failed to load approvals'),
              t
            )
          );
        });
    }
  }, [owner, t]);

  const holdDaysInvalid = isInvalidLimit(cfg.hold_days_min);
  const maxTradesInvalid = isInvalidLimit(cfg.max_trades_per_month);
  const peakDropInvalid = isInvalidPeakDrop(cfg.peak_drop_alert_pct);
  const limitErrorText = t(
    'userConfig.limitInvalid',
    'Enter a whole number of 0 or more, or leave blank to use the default.'
  );

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!owner) return;
    if (holdDaysInvalid || maxTradesInvalid || peakDropInvalid) {
      setStatus('invalid');
      return;
    }
    setStatus('saving');
    try {
      const payload: any = {
        ...cfg,
        approval_exempt_tickers: cfg.approval_exempt_tickers ?? [],
        approval_exempt_types: cfg.approval_exempt_types ?? null,
      };
      await updateUserConfig(owner, payload);
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!owner || !newTicker || !newDate) return;
    try {
      const res = await addApproval(owner, newTicker, newDate);
      setApprovals(res.approvals);
      setNewTicker('');
      setNewDate('');
      setApprovalsError(null);
    } catch (err) {
      setApprovalsError(approvalsErrorMessage(
          err,
          t('userConfig.addApprovalFailed', 'Failed to add approval'),
          t
        ));
    }
  }

  async function remove(ticker: string) {
    if (!owner) return;
    try {
      const res = await removeApproval(owner, ticker);
      setApprovals(res.approvals);
      setApprovalsError(null);
    } catch (err) {
      setApprovalsError(approvalsErrorMessage(
          err,
          t('userConfig.removeApprovalFailed', 'Failed to remove approval'),
          t
        ));
    }
  }

  return (
    <div className="container mx-auto max-w-xl space-y-4 p-4">
      <h1 className="text-2xl md:text-4xl">
        {t('userConfig.title', 'Trading Rules')}
      </h1>
      {/* No "learn more" link here (#8350): there is no published compliance
       * documentation to point at, and a placeholder URL rendered as a dead
       * external link. The per-field help text below explains each rule. */}
      <p className="text-[var(--surface-card-color)]">
        {t(
          'userConfig.subtitle',
          'The compliance rules that govern how this account can trade, and the tickers pre-approved to bypass them.'
        )}
      </p>
      {user && (
        <section className="flex flex-col items-center space-y-4 rounded-lg border p-4">
          <h2 className="text-lg font-semibold">
            {t('userConfig.accountHeading', 'Signed in as')}
          </h2>
          {user.picture ? (
            <img
              src={user.picture}
              alt={user.name || user.email || t('userConfig.avatarAlt', 'user avatar')}
              width={96}
              height={96}
              className="h-24 w-24 rounded-full"
            />
          ) : (
            <img
              src={placeholder}
              width={96}
              height={96}
              alt={t('userConfig.avatarAlt', 'user avatar')}
              className="h-24 w-24 rounded-full"
            />
          )}
          {user.name && <div className="text-xl">{user.name}</div>}
          {user.email && (
            <div className="text-[var(--surface-card-color)]">{user.email}</div>
          )}
        </section>
      )}
      <WorkspaceTabsToggle />
      {ownersLoading ? (
        <p className="text-[var(--surface-card-color)]">
          {t('userConfig.loadingOwners', 'Loading owners...')}
        </p>
      ) : owners.length === 0 ? (
        <p className="text-[var(--surface-card-color)]">
          {t(
            'userConfig.noOwners',
            'No accounts are available for your account. Contact an administrator if you believe this is an error.'
          )}
        </p>
      ) : (
        <>
          {/* #7206: previously the page rendered nothing at all until an
           * owner was resolved (either passed in via selectedOwner or
           * matched from the logged-in user), leaving a blank page with no
           * hint that the dropdown below was the way forward. Show an
           * explicit prompt whenever no owner is selected yet, without
           * changing how owner resolution itself works. */}
          {ownerResolutionAttempted && !owner && (
            <p className="text-[var(--surface-card-color)]">
              {t('userConfig.chooseOwnerPrompt', 'Choose whose settings to edit.')}
            </p>
          )}
          <select
            className="w-full border p-2"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            <option value="">{t('userConfig.selectOwner', 'Select owner')}</option>
            {owners.map((o) => (
              <option key={o.owner} value={o.owner}>
                {o.full_name?.trim() ? o.full_name : o.owner}
              </option>
            ))}
          </select>
        </>
      )}
      {!owner && !ownersLoading && owners.length > 0 && (
        <p role="status" className="text-[var(--surface-card-color)]">
          {t(
            'userConfig.selectOwnerPrompt',
            'Select an account holder to view their settings.'
          )}
        </p>
      )}
      {owner && (
        <>
          {/* noValidate: the limits below are checked in save() so the
           * inline errors are the one message, rather than a browser
           * tooltip that skips them (#10916). */}
          <form onSubmit={save} noValidate className="space-y-2">
            <div>
              <label htmlFor="userConfig-holdDays" className="block text-sm">
                {t('userConfig.holdDays', 'Min Hold Days (days)')}
              </label>
              <p
                id="userConfig-holdDays-help"
                className="text-xs text-[var(--surface-muted-color)]"
              >
                {t(
                  'userConfig.holdDaysHelp',
                  'The number of days a newly bought position must be held before it is marked sell-eligible.'
                )}
              </p>
              <input
                id="userConfig-holdDays"
                type="number"
                min={0}
                step={1}
                className="w-full border p-1"
                aria-describedby={
                  holdDaysInvalid
                    ? 'userConfig-holdDays-help userConfig-holdDays-error'
                    : 'userConfig-holdDays-help'
                }
                aria-invalid={holdDaysInvalid}
                value={cfg.hold_days_min ?? ''}
                onChange={(e) =>
                  setCfg({
                    ...cfg,
                    hold_days_min: e.target.value
                      ? Number(e.target.value)
                      : undefined,
                  })
                }
              />
              {holdDaysInvalid && (
                <p id="userConfig-holdDays-error" className="text-xs text-red-500">
                  {limitErrorText}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="userConfig-maxTrades" className="block text-sm">
                {t('userConfig.maxTrades', 'Max Trades / Month (trades)')}
              </label>
              <p
                id="userConfig-maxTrades-help"
                className="text-xs text-[var(--surface-muted-color)]"
              >
                {t(
                  'userConfig.maxTradesHelp',
                  'The number of trades made in the current calendar month; resets on the 1st, not a rolling 30-day window. Exceeding it raises a compliance warning; it does not block trading.'
                )}
              </p>
              <input
                id="userConfig-maxTrades"
                type="number"
                min={0}
                step={1}
                className="w-full border p-1"
                aria-describedby={
                  maxTradesInvalid
                    ? 'userConfig-maxTrades-help userConfig-maxTrades-error'
                    : 'userConfig-maxTrades-help'
                }
                aria-invalid={maxTradesInvalid}
                value={cfg.max_trades_per_month ?? ''}
                onChange={(e) =>
                  setCfg({
                    ...cfg,
                    max_trades_per_month: e.target.value
                      ? Number(e.target.value)
                      : undefined,
                  })
                }
              />
              {maxTradesInvalid && (
                <p id="userConfig-maxTrades-error" className="text-xs text-red-500">
                  {limitErrorText}
                </p>
              )}
            </div>
            <PeakDropField
              value={cfg.peak_drop_alert_pct}
              onChange={(value) => setCfg({ ...cfg, peak_drop_alert_pct: value })}
            />
            <div>
              <label htmlFor="userConfig-exemptTickers" className="block text-sm">
                {t(
                  'userConfig.exemptTickers',
                  'Approval Exempt Tickers (comma-separated)'
                )}
              </label>
              <p
                id="userConfig-exemptTickers-help"
                className="text-xs text-[var(--surface-muted-color)]"
              >
                {t(
                  'userConfig.exemptTickersHelp',
                  'Tickers listed here can be traded without going through the approvals process below.'
                )}
              </p>
              <input
                id="userConfig-exemptTickers"
                type="text"
                className="w-full border p-1"
                aria-describedby="userConfig-exemptTickers-help"
                value={(Array.isArray(cfg.approval_exempt_tickers)
                  ? cfg.approval_exempt_tickers
                  : []
                ).join(',')}
                onChange={(e) =>
                  setCfg({
                    ...cfg,
                    approval_exempt_tickers: e.target.value
                      ? e.target.value.split(/,\s*/)
                      : [],
                  })
                }
              />
            </div>
            <div>
              <label htmlFor="userConfig-exemptTypes" className="block text-sm">
                {t(
                  'userConfig.exemptTypes',
                  'Approval Exempt Types (comma-separated)'
                )}
              </label>
              <p
                id="userConfig-exemptTypes-help"
                className="text-xs text-[var(--surface-muted-color)]"
              >
                {t(
                  'userConfig.exemptTypesHelp',
                  "Instrument types listed here (e.g. ETF, Fund) skip the approval requirement -- except commodity ETFs, which don't get the type exemption. List them individually in Approval Exempt Tickers above if you want them exempt."
                )}
              </p>
              <input
                id="userConfig-exemptTypes"
                type="text"
                className="w-full border p-1"
                aria-describedby="userConfig-exemptTypes-help"
                value={(Array.isArray(cfg.approval_exempt_types)
                  ? cfg.approval_exempt_types
                  : []
                ).join(',')}
                onChange={(e) =>
                  setCfg({
                    ...cfg,
                    approval_exempt_types: e.target.value
                      ? e.target.value.split(/,\s*/)
                      : [],
                  })
                }
              />
            </div>
            <button
              type="submit"
              className="bg-blue-500 px-4 py-2 text-white"
              disabled={status === 'saving' || demoReadOnly}
              title={reason()}
            >
              {status === 'saving'
                ? t('userConfig.saving', 'Saving...')
                : t('userConfig.save', 'Save')}
            </button>
            {status === 'saved' && (
              <span>{t('userConfig.saved', 'Saved')}</span>
            )}
            {status === 'invalid' && (
              <span role="alert" className="text-red-500">
                {t(
                  'userConfig.fixErrors',
                  'Fix the highlighted fields before saving.'
                )}
              </span>
            )}
            {status === 'error' && (
              <span className="text-red-500">
                {t('userConfig.error', 'Error')}
              </span>
            )}
          </form>
          <div className="space-y-2 pt-4">
            <h2 className="text-xl">
              {t('userConfig.approvals', 'Approvals')}
            </h2>
            <p className="text-xs text-[var(--surface-muted-color)]">
              {t(
                'userConfig.approvalsHelp',
                "Tickers explicitly cleared to trade outside the exemptions above. Each approval is only valid for the deployment's configured approval window in trading days, starting from the date shown -- if no window is configured, it is valid only on the day it's granted."
              )}
            </p>
            {/* #7206: the table previously had no empty-state row, so a
             * fresh account (the common case -- most accounts never need
             * an approval) showed a header with nothing under it and no
             * explanation of what an approval even is.
             *
             * This must key off approvals.length alone, not
             * `approvals.length === 0 && !approvalsError` -- a load failure
             * (401/403/etc.) also leaves approvals at [], and gating the
             * empty state behind "no error" reintroduced the exact bare
             * header row the issue complained about, just on the error path
             * instead of the no-owner path. The error message below always
             * renders on its own, regardless of which branch this picks. */}
            {approvals.length === 0 ? (
              !approvalsError && (
                <p className="text-[var(--surface-card-color)]">
                  {t(
                    'userConfig.approvalsEmpty',
                    'No approvals yet. Add one below if a trade needs to go ahead outside the rules above.'
                  )}
                </p>
              )
            ) : (
              <table className="w-full border">
                <thead>
                  <tr>
                    <th className="border px-2 text-left">
                      {t('userConfig.newTickerLabel', 'Ticker')}
                    </th>
                    <th className="border px-2 text-left">
                      {t('userConfig.dateColumn', 'Date')}
                    </th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {approvals.map((a, index) => (
                    <tr key={`${a.ticker}-${index}`}>
                      <td className="border px-2">{a.ticker}</td>
                      <td className="border px-2">{a.approved_on}</td>
                      <td className="border px-2 text-right">
                        <button
                          type="button"
                          className="text-red-500"
                          onClick={() => remove(a.ticker)}
                          disabled={demoReadOnly}
                          title={reason()}
                        >
                          {t('userConfig.remove', 'Remove')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {approvalsError && (
              <div className="text-red-500">{approvalsError}</div>
            )}
            <form
              onSubmit={add}
              className="flex flex-wrap space-x-2 md:flex-nowrap"
            >
              <input
                type="text"
                className="flex-1 border p-1"
                placeholder={t('userConfig.newTickerLabel', 'Ticker')}
                aria-label={t('userConfig.newTickerLabel', 'Ticker')}
                value={newTicker}
                onChange={(e) => setNewTicker(e.target.value)}
              />
              <input
                type="date"
                className="border p-1"
                aria-label={t('userConfig.newDateLabel', 'Approval date')}
                value={newDate}
                onChange={(e) => setNewDate(e.target.value)}
              />
              <button
                type="submit"
                className="bg-blue-500 px-2 text-white"
                disabled={demoReadOnly}
                title={reason()}
              >
                {t('userConfig.add', 'Add')}
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}
