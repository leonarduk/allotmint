import { useTranslation } from "react-i18next";
import type { PensionPlanChange } from "../api";
import type { OwnerSummary } from "../types";
import type { usePensionSettings } from "../hooks/usePensionSettings";

type Plan = ReturnType<typeof usePensionSettings>;
type NamedPlan = { name: string; plan: Plan };

const MUTED = "text-xs text-[var(--surface-muted-color)]";

/** Changes made this close together are one edit, saved on two people. */
const SAME_EDIT_MS = 100;

/** Values the server stores as codes, shown in words. */
const CODED_FIELDS = new Set([
  "household",
  "career_path",
  "pension_method",
  "savings_basis",
  "employer_basis",
  "frequency",
  "tax_free_cash",
  "order",
  "band_surplus",
  "increase",
]);

/** A "lock plan" switch for each person on the form. */
export function PlanLockSwitches({ plans }: { plans: NamedPlan[] }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      {plans.map(({ name, plan }) => (
        <label
          key={name}
          className="flex items-center gap-2 text-sm font-medium text-[var(--surface-muted-color)]"
        >
          <input
            type="checkbox"
            role="switch"
            checked={plan.locked}
            disabled={!plan.history}
            onChange={(event) => void plan.setLocked(event.target.checked)}
          />
          {plans.length > 1
            ? t("pensionForecast.history.lockFor", { name })
            : t("pensionForecast.history.lock")}
        </label>
      ))}
      {plans.some(({ plan }) => plan.locked) && (
        <p role="status" className={MUTED}>
          {t("pensionForecast.history.lockedNotice")}
        </p>
      )}
    </div>
  );
}

/** "Saved · Undo" after a save, otherwise the note that saving is automatic. */
export function PlanSaveStatus({
  plans,
  readOnly,
}: {
  plans: NamedPlan[];
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const latest = Math.max(
    0,
    ...plans.map(({ plan }) => plan.savedChange?.changedAt ?? 0),
  );
  // One edit to the shared budget saves on both people, and is undone on both.
  const undoable = plans.filter(
    ({ plan }) =>
      plan.savedChange && latest - plan.savedChange.changedAt < SAME_EDIT_MS,
  );
  const undo = async () => {
    await Promise.all(undoable.map(({ plan }) => plan.undo()));
    // Undoing a partner link rewrites the other person's plan too.
    plans
      .filter((entry) => !undoable.includes(entry))
      .forEach(({ plan }) => plan.reload());
  };
  if (readOnly) return <p className={MUTED} />;
  if (undoable.length === 0)
    return <p className={MUTED}>{t("pensionForecast.settings.autoSaved")}</p>;
  return (
    <p role="status" className={MUTED}>
      {t("pensionForecast.history.saved")}
      {" · "}
      <button
        type="button"
        className="font-semibold underline"
        onClick={() => void undo()}
      >
        {t("pensionForecast.history.undo")}
      </button>
    </p>
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One side of a change as text. Lists and grouped settings show only what
 * differs from the other side.
 */
function useValueFormatter(owners: OwnerSummary[]) {
  const { t, i18n } = useTranslation();

  const scalar = (field: string, value: unknown): string => {
    if (value === null || value === undefined)
      return t("pensionForecast.history.notSet");
    if (field.endsWith("year") || typeof value !== "number") {
      const text = String(value);
      if (field === "partner")
        return owners.find((o) => o.owner === text)?.full_name?.trim() || text;
      return CODED_FIELDS.has(field)
        ? t(`pensionForecast.history.values.${text}`, { defaultValue: text })
        : text;
    }
    return value.toLocaleString(i18n.language);
  };

  const record = (value: Record<string, unknown>, keys: string[]) =>
    keys
      .map(
        (key) =>
          `${t(`pensionForecast.history.fields.${key}`, { defaultValue: key })} ${scalar(key, value[key])}`,
      )
      .join(", ");

  return (change: PensionPlanChange, side: "old" | "new"): string => {
    const value = change[side];
    const other = change[side === "old" ? "new" : "old"];
    if (Array.isArray(value)) {
      const kept = new Set(
        (Array.isArray(other) ? other : []).map((item) => JSON.stringify(item)),
      );
      const items = value
        .filter((item) => !kept.has(JSON.stringify(item)))
        .map((item) => (isRecord(item) ? record(item, Object.keys(item)) : ""));
      return items.length ? items.join("; ") : "—";
    }
    if (isRecord(value)) {
      const keys = Object.keys(value).filter(
        (key) => !isRecord(other) || other[key] !== value[key],
      );
      return keys.length ? record(value, keys) : "—";
    }
    return scalar(change.field, value);
  };
}

/** What changed in each person's saved plan, newest first. */
export function PlanChangeLog({
  plans,
  owners,
}: {
  plans: NamedPlan[];
  owners: OwnerSummary[];
}) {
  const { t, i18n } = useTranslation();
  const formatValue = useValueFormatter(owners);
  const logged = plans.filter(({ plan }) => plan.history?.entries.length);
  if (logged.length === 0) return null;
  const formatDate = (at: string) =>
    new Date(at).toLocaleString(i18n.language, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  return (
    <details className="rounded-3xl border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-6">
      <summary className="cursor-pointer text-lg font-semibold text-[var(--surface-card-color)]">
        {t("pensionForecast.history.title")}
      </summary>
      {logged.map(({ name, plan }) => (
        <div key={name} className="mt-3 space-y-2">
          {plans.length > 1 && (
            <h3 className="text-sm font-semibold text-[var(--surface-card-color)]">
              {name}
            </h3>
          )}
          <ul className="space-y-2">
            {plan.history?.entries.map((entry) => (
              <li key={entry.id} className={MUTED}>
                <time dateTime={entry.at} className="font-semibold">
                  {formatDate(entry.at)}
                </time>
                {entry.undone && ` (${t("pensionForecast.history.undone")})`}
                <ul className={entry.undone ? "line-through" : undefined}>
                  {entry.changes.map((change) => (
                    <li key={change.field}>
                      {t(`pensionForecast.history.fields.${change.field}`, {
                        defaultValue: change.field,
                      })}
                      {": "}
                      {formatValue(change, "old")} → {formatValue(change, "new")}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </details>
  );
}
