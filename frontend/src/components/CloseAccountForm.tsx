import { useState } from "react";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { FIELD_CLASS } from "./accountFormFields";

type Props = {
  name: string;
  /** Closes the account on the chosen ISO date. */
  onConfirm: (closedDate: string) => Promise<unknown>;
  onClosed: () => void;
  onCancel: () => void;
};

// The local date: a UTC one is yesterday just after midnight in British summer time.
const today = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

/** Ask when an account was closed (#12161). Its history is kept. */
export function CloseAccountForm({ name, onConfirm, onClosed, onCancel }: Props) {
  const { t } = useTranslation();
  const [closedDate, setClosedDate] = useState(today);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onConfirm(closedDate);
      onClosed();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-2">
      <p className="text-sm text-[var(--surface-muted-color)]">{t("closeAccountForm.explain", { account: name })}</p>
      <label htmlFor="close-account-date" className="block text-sm text-[var(--surface-muted-color)]">
        {t("closeAccountForm.date")}
      </label>
      <input
        id="close-account-date"
        type="date"
        required
        max={today()}
        value={closedDate}
        onChange={(event) => setClosedDate(event.target.value)}
        className={FIELD_CLASS}
      />
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {t("closeAccountForm.failed", { error })}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" disabled={saving} className="rounded btn-outline px-3 py-1 text-sm disabled:opacity-50">
          {t("closeAccountForm.confirm")}
        </button>
        <button type="button" onClick={onCancel} className="rounded btn-outline px-3 py-1 text-sm">
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}
