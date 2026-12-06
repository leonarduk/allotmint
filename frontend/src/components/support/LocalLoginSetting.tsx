import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingHelp, type FieldProps } from './SettingParts';
import { useDescribedBy } from './useDescribedBy';
import { LOCAL_LOGIN_ANCHOR } from './localLoginPath';
import { useLocalLogin, type LocalLoginStatus } from './useLocalLogin';

export { LOCAL_LOGIN_ANCHOR };

function StatusText({ status }: { status: LocalLoginStatus }) {
  const { t } = useTranslation();
  const text = {
    idle: '',
    saving: t('support.status.saving'),
    saved: t('support.status.saved'),
    error: t('support.status.error'),
  }[status];
  return (
    <p
      role="status"
      className={`text-sm ${status === 'error' ? 'text-red-600' : ''}`}
    >
      {text}
    </p>
  );
}

/** Brings the setting into view for `/support#local-login-override`. */
function useAnchorScroll() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.location.hash !== `#${LOCAL_LOGIN_ANCHOR}`) return;
    ref.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  return ref;
}

export default function LocalLoginSetting({
  settingKey,
  meta,
  form,
}: FieldProps) {
  const { t } = useTranslation();
  const describedBy = useDescribedBy(settingKey, meta);
  const ref = useAnchorScroll();
  const saved = String(form.loaded?.saved[settingKey] ?? '');
  const login = useLocalLogin(saved, (value) =>
    form.markSaved(settingKey, value)
  );
  const listed = login.options.some((item) => item.value === login.selected);
  return (
    <div id={LOCAL_LOGIN_ANCHOR} ref={ref}>
      <label htmlFor="support-local-login-select" className="block font-medium">
        {t('support.localLogin.label')}
      </label>
      <SettingHelp settingKey={settingKey} meta={meta} />
      <select
        id="support-local-login-select"
        aria-describedby={describedBy}
        value={login.selected}
        onChange={(event) => void login.select(event.target.value)}
        disabled={login.status === 'saving' || login.options.length === 0}
        className="w-full rounded border p-2 text-sm sm:w-auto"
      >
        <option value="">{t('support.localLogin.none')}</option>
        {login.selected && !listed && (
          <option value={login.selected}>{login.selected}</option>
        )}
        {login.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <p className="text-xs opacity-80">{t('support.settings.savesAtOnce')}</p>
      {login.options.length === 0 && (
        <p className="text-sm">{t('support.localLogin.noOwners')}</p>
      )}
      <StatusText status={login.status} />
    </div>
  );
}
