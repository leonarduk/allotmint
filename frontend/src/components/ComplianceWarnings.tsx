import { useCallback, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCompliance, getTransactionsWithCompliance } from "../api";
import type { ComplianceResult } from "../types";
import { useFetch } from "../hooks/useFetch";
import { useConfig } from "../ConfigContext";
import {
  ageLabelYears,
  groupWarnings,
  isApprovalWarning,
  recentCutoff,
  type DatesByOwner,
  type WarningGroup,
} from "./complianceGrouping";

interface Props {
  owners: string[];
  /** Optional `{owner id: display name}`; falls back to the raw id. */
  ownerNames?: Record<string, string>;
}

// Holds the signature of the last warning set the user dismissed. A new or
// changed warning produces a different signature, so the banner comes back.
export const DISMISSED_STORAGE_KEY = "complianceWarningsDismissed";

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED_STORAGE_KEY);
  } catch (err) {
    console.warn("Unable to read dismissed compliance warnings", err);
    return null;
  }
}

function writeDismissed(signature: string) {
  try {
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, signature);
  } catch (err) {
    // Dismissal still applies for this session via component state.
    console.warn("Unable to persist dismissed compliance warnings", err);
  }
}

export function ComplianceWarnings({ owners, ownerNames }: Props) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const [dismissed, setDismissed] = useState<string | null>(readDismissed);
  const [expanded, setExpanded] = useState(false);
  const [showHistoric, setShowHistoric] = useState(false);
  const detailsId = useId();
  const complianceEnabled =
    tabs["trade-compliance"] && !(disabledTabs ?? []).includes("trade-compliance");

  const fetchCompliance = useCallback(async () => {
    const entries = new Map<string, ComplianceResult>();
    const dates: DatesByOwner = new Map();
    await Promise.all(
      owners.map(async (o) => {
        try {
          entries.set(o, await getCompliance(o));
        } catch {
          // A fetch failure here almost always means the compliance route
          // 402'd (allotmint-pro not installed) rather than a real warning,
          // so drop the owner instead of manufacturing a fake warning entry.
          return;
        }
        // Trade dates are only used to show how old a warning is; without
        // them the warning still shows (and is never treated as historic).
        try {
          const { transactions } = await getTransactionsWithCompliance(o);
          const byText = new Map<string, string[]>();
          for (const tx of transactions) {
            if (!tx.date) continue;
            for (const w of tx.warnings ?? []) {
              byText.set(w, [...(byText.get(w) ?? []), tx.date]);
            }
          }
          dates.set(o, byText);
        } catch {
          dates.set(o, new Map());
        }
      })
    );
    return {
      compliance: Object.fromEntries(entries) as Record<string, ComplianceResult>,
      dates,
    };
  }, [owners]);

  const { data, loading, error } = useFetch<{
    compliance: Record<string, ComplianceResult>;
    dates: DatesByOwner;
  }>(
    fetchCompliance,
    [owners],
    complianceEnabled && owners.length > 0,
    // One `/compliance/{owner}` call per owner, re-fanned out on every mount of
    // the overview. Keyed on the owner set, which is what `fetchCompliance`
    // varies on.
    { cacheKey: `compliance:${[...owners].sort().join(",")}` }
  );

  if (!complianceEnabled || !owners.length || loading || error) return null;

  const ownersWithWarnings = owners.filter(
    (o) => (data?.compliance?.[o]?.warnings ?? []).length,
  );

  if (!ownersWithWarnings.length) return null;

  const totalWarnings = ownersWithWarnings.reduce(
    (n, o) => n + (data?.compliance?.[o]?.warnings ?? []).length,
    0,
  );

  const signature = JSON.stringify(
    [...ownersWithWarnings].sort().map((o) => [o, data?.compliance?.[o]?.warnings ?? []]),
  );
  if (dismissed === signature) return null;

  const warningsByOwner = Object.fromEntries(
    ownersWithWarnings.map((o) => [o, data?.compliance?.[o]?.warnings ?? []]),
  );
  const groups = groupWarnings(
    ownersWithWarnings,
    warningsByOwner,
    data?.dates ?? new Map(),
    recentCutoff(),
  );
  const recent = groups.filter((g) => !g.historic);
  const historic = groups.filter((g) => g.historic);
  const hasApproval = groups.some((g) => isApprovalWarning(g.text));
  // Every flag is a record-keeping one: say so in the collapsed summary, so a
  // bare count is not read as a problem with holdings.
  const allApproval = groups.every((g) => isApprovalWarning(g.text));

  const dismiss = () => {
    writeDismissed(signature);
    setDismissed(signature);
  };

  return (
    <div
      role="region"
      aria-label={t("complianceWarnings.title")}
      style={{
        position: "relative",
        background: "#fff4e5",
        border: "1px solid #f0ad4e",
        color: "#333",
        padding: "0.5rem 2.5rem 0.5rem 1rem",
        marginBottom: "1rem",
      }}
    >
      <button
        type="button"
        onClick={dismiss}
        aria-label={t("complianceWarnings.dismiss")}
        title={t("complianceWarnings.dismiss")}
        style={{
          position: "absolute",
          top: "0.25rem",
          right: "0.5rem",
          background: "none",
          border: "none",
          color: "#333",
          fontSize: "1.25rem",
          lineHeight: 1,
          cursor: "pointer",
        }}
      >
        ×
      </button>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        style={{
          background: "none",
          border: "none",
          color: "inherit",
          cursor: "pointer",
          padding: 0,
          textAlign: "left",
          font: "inherit",
        }}
      >
        <span aria-hidden="true">{expanded ? "▾" : "▸"} </span>
        <strong>
          {t(
            allApproval
              ? "complianceWarnings.summaryRecordKeeping"
              : "complianceWarnings.summary",
            { count: totalWarnings, owners: ownersWithWarnings.length },
          )}
        </strong>{" "}
        <span>
          {expanded
            ? t("complianceWarnings.hideDetails")
            : t("complianceWarnings.showDetails")}
        </span>
      </button>
      {expanded && (
        <div id={detailsId} style={{ marginTop: "0.5rem" }}>
          {hasApproval && (
            <p style={{ margin: "0 0 0.5rem" }}>
              {t("complianceWarnings.approvalExplainer")}
            </p>
          )}
          <GroupList groups={recent} ownerNames={ownerNames} />
          {historic.length > 0 && (
            <div style={{ marginTop: "0.5rem" }}>
              <button
                type="button"
                onClick={() => setShowHistoric((v) => !v)}
                aria-expanded={showHistoric}
                style={{
                  background: "none",
                  border: "none",
                  color: "inherit",
                  cursor: "pointer",
                  padding: 0,
                  font: "inherit",
                  textDecoration: "underline",
                }}
              >
                {showHistoric
                  ? t("complianceWarnings.hideHistoric", { count: historic.length })
                  : t("complianceWarnings.showHistoric", { count: historic.length })}
              </button>
              {showHistoric && (
                <GroupList groups={historic} ownerNames={ownerNames} />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GroupList({
  groups,
  ownerNames,
}: {
  groups: WarningGroup[];
  ownerNames?: Record<string, string>;
}) {
  const { t } = useTranslation();
  return (
    <ul style={{ margin: "0.25rem 0 0 1.25rem" }}>
      {groups.map((g) => {
        const age = ageLabelYears(g);
        const who = g.owners.map((o) => ownerNames?.[o]?.trim() || o).join(", ");
        return (
          <li key={g.text}>
            {g.text}
            {g.count > 1 ? ` ×${g.count}` : ""}{" "}
            <span style={{ opacity: 0.75 }}>
              ({who}
              {age ? `; ${t("complianceWarnings.from", { year: age })}` : ""})
            </span>
          </li>
        );
      })}
    </ul>
  );
}
