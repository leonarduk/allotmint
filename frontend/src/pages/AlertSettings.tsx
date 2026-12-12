import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import AlertTabs from '../components/AlertTabs';
import AppHeader from '../components/AppHeader';
import PriceTriggersPanel from '../components/PriceTriggersPanel';
import TabbedPageHeading from '../components/TabbedPageHeading';
import { usePriceRefresh } from '../PriceRefreshContext';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';
import { useAlertIdentity } from '../hooks/useAlertIdentity';
import { useAlertSettingsForm } from '../hooks/useAlertSettingsForm';
import { createOwnerDisplayLookup, getOwnerDisplayName } from '../utils/owners';
import type { OwnerSummary } from '../types';

const BADGE_STYLE: CSSProperties = {
  marginLeft: '0.5rem',
  fontSize: '0.8em',
  padding: '0 0.4em',
  border: '1px solid currentColor',
  borderRadius: '0.3em',
};

function PercentField({
  id,
  label,
  help,
  value,
  onChange,
  disabled,
  max,
  error,
}: {
  id: string;
  label: string;
  help: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  max: number;
  error: string | null;
}) {
  return (
    <div style={{ marginTop: '0.5rem' }}>
      <p>{help}</p>
      <label htmlFor={id}>{label}</label>{' '}
      <input
        id={id}
        type="number"
        min={0}
        max={max}
        step="any"
        value={value}
        style={{ width: '5rem' }}
        disabled={disabled}
        aria-invalid={error !== null}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/** Where the alerts this page doesn't set come from (#11697), and the plan-verdict trigger still to build (#12095). */
function OtherAlerts() {
  const { t } = useTranslation();
  const line = (text: string, link: ReactNode) => (
    <li>
      {text} {link}
    </li>
  );
  return (
    <div style={{ marginTop: '2rem' }}>
      <h2>{t('alertSettings.elsewhere.title')}</h2>
      <ul>
        {line(
          t('alertSettings.elsewhere.holdingPeak'),
          <Link to="/trading-rules">{t('app.modes.settings')}</Link>
        )}
        {line(
          t('alertSettings.elsewhere.isaDeadline'),
          <Link to="/bots">{t('app.modes.bots')}</Link>
        )}
        {line(
          t('alertSettings.elsewhere.idleCash'),
          <Link to="/bots">{t('app.modes.bots')}</Link>
        )}
        <li data-testid="alert-verdict-not-yet" style={{ opacity: 0.6 }}>
          {t('alertSettings.elsewhere.verdict')}
          <span style={BADGE_STYLE}>{t('alertSettings.elsewhere.notYet')}</span>
        </li>
      </ul>
    </div>
  );
}

/** Whose portfolios these settings change: the identity's own owners only, never ones it may just view. */
function AppliesTo({
  owners,
  all,
}: {
  owners: string[] | null;
  all: OwnerSummary[];
}) {
  const { t } = useTranslation();
  if (owners === null) return null;
  if (owners.length === 0)
    return <p role="note">{t('alertSettings.appliesToNone')}</p>;
  const lookup = createOwnerDisplayLookup(all);
  const names = owners
    .map((owner) => getOwnerDisplayName(lookup, owner, owner))
    .join(', ');
  return <p>{t('alertSettings.appliesTo', { owners: names })}</p>;
}

export default function AlertSettings() {
  const { t } = useTranslation();
  const { lastRefresh } = usePriceRefresh();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const {
    identity,
    displayOwner,
    owners: allOwners,
    resolving,
    forbidden,
    saveDisabled,
    setForbidden,
  } = useAlertIdentity();
  const form = useAlertSettingsForm(identity, setForbidden);

  const editable = form.loaded && !saveDisabled && !demoReadOnly;
  const canSave =
    editable &&
    !form.thresholdInvalid &&
    !form.drawdownInvalid &&
    form.status !== 'saving';
  const statusText =
    form.status === 'idle' ? '' : t(`alertSettings.status.${form.status}`);

  return (
    <div style={{ padding: '1rem' }}>
      <AppHeader lastRefresh={lastRefresh} />
      <div style={{ maxWidth: 600 }}>
        <TabbedPageHeading mode="alertsettings" />
        <AlertTabs tab="settings" />
        <p>{t('alertSettings.description')}</p>
        {resolving && <p>{t('alertSettings.resolving')}</p>}
        {!resolving && !identity && <p>{t('alertSettings.signInNotice')}</p>}
        {!resolving && identity && !forbidden && (
          <p>{t('alertSettings.managingFor', { owner: displayOwner })}</p>
        )}
        {!resolving && identity && forbidden && (
          <p>{t('alertSettings.forbiddenNotice', { owner: identity })}</p>
        )}
        {!forbidden && <AppliesTo owners={form.owners} all={allOwners} />}
        {form.loadError && <p role="alert">{t('alertSettings.loadError')}</p>}
        <h2>{t('alertSettings.costBasis.title')}</h2>
        <PercentField
          id="alert-threshold"
          label={t('alertSettings.threshold')}
          help={t('alertSettings.costBasis.help')}
          value={form.thresholdText}
          onChange={form.setThresholdText}
          disabled={!editable}
          max={100}
          error={
            form.loaded && form.thresholdInvalid
              ? t('alertSettings.thresholdInvalid')
              : null
          }
        />
        <h2>{t('alertSettings.drawdown.title')}</h2>
        <PercentField
          id="alert-drawdown"
          label={t('alertSettings.drawdown.label')}
          help={t('alertSettings.drawdown.help')}
          value={form.drawdownText}
          onChange={form.setDrawdownText}
          disabled={!editable}
          max={90}
          error={
            form.loaded && form.drawdownInvalid
              ? t('alertSettings.drawdown.invalid')
              : null
          }
        />
        <p style={{ marginTop: '1rem' }}>
          <button
            type="button"
            // save() reports its own failures through form.status, so there is nothing to await here.
            onClick={() => void form.save()}
            disabled={!canSave}
            title={demoReadOnly ? reason() : undefined}
          >
            {t('alertSettings.save')}
          </button>{' '}
          <span role="status">{statusText}</span>
        </p>
        {!resolving && identity && !forbidden && (
          <PriceTriggersPanel
            identity={identity}
            disabled={demoReadOnly}
            disabledReason={reason()}
          />
        )}
        <OtherAlerts />
        <div style={{ marginTop: '2rem' }}>
          <h2>{t('alertSettings.push.title')}</h2>
          {/* Push notifications have no implementation anywhere in this app
              (no PushManager/service-worker subscription code exists) -- this
              is not a browser capability check, so the copy says so plainly
              rather than implying an unsupported-browser state. Alerts remain
              reachable via the "View recent alerts" link above (#7207). */}
          <p>{t('alertSettings.push.notSupported')}</p>
        </div>
      </div>
    </div>
  );
}
