import { useEffect, useRef, useState } from 'react';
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

interface ConfirmProps {
  name: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Saving the override switches the signed-in user, so it is confirmed first (#11625). */
function ConfirmSwitch({ name, onConfirm, onCancel }: ConfirmProps) {
  const { t } = useTranslation();
  return (
    <div
      role="group"
      aria-label={t('support.localLogin.confirmTitle')}
      className="mt-2 space-y-2 rounded border p-2"
    >
      <p className="text-sm">
        {name
          ? t('support.localLogin.confirmSwitch', { name })
          : t('support.localLogin.confirmClear')}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          className="rounded bg-blue-600 px-3 py-1 text-sm text-white"
        >
          {t('support.localLogin.confirm')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded border px-3 py-1 text-sm"
        >
          {t('support.localLogin.cancel')}
        </button>
      </div>
    </div>
  );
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
  // The choice waiting for confirmation; null when nothing is pending.
  const [pending, setPending] = useState<string | null>(null);
  const shown = pending ?? login.selected;
  const listed = login.options.some((item) => item.value === shown);
  const pendingName =
    login.options.find((item) => item.value === pending)?.label ??
    pending ??
    '';
  const choose = (value: string) =>
    setPending(value.trim() === login.selected ? null : value.trim());
  const confirm = () => {
    if (pending === null) return;
    setPending(null);
    void login.select(pending);
  };
  return (
    <div id={LOCAL_LOGIN_ANCHOR} ref={ref}>
      <label htmlFor="support-local-login-select" className="block font-medium">
        {t('support.localLogin.label')}
      </label>
      <SettingHelp settingKey={settingKey} meta={meta} />
      <select
        id="support-local-login-select"
        aria-describedby={describedBy}
        value={shown}
        onChange={(event) => choose(event.target.value)}
        disabled={login.status === 'saving' || login.options.length === 0}
        className="w-full rounded border p-2 text-sm sm:w-auto"
      >
        <option value="">{t('support.localLogin.none')}</option>
        {shown && !listed && <option value={shown}>{shown}</option>}
        {login.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <p className="text-xs opacity-80">{t('support.settings.savesAtOnce')}</p>
      {pending !== null && (
        <ConfirmSwitch
          name={pendingName}
          onConfirm={confirm}
          onCancel={() => setPending(null)}
        />
      )}
      {login.options.length === 0 && (
        <p className="text-sm">{t('support.localLogin.noOwners')}</p>
      )}
      <StatusText status={login.status} />
    </div>
  );
}
