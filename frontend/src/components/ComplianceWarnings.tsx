import { useCallback, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCompliance } from "../api";
import type { ComplianceResult } from "../types";
import { useFetch } from "../hooks/useFetch";
import { useConfig } from "../ConfigContext";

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
  const detailsId = useId();
  const complianceEnabled =
    tabs["trade-compliance"] && !(disabledTabs ?? []).includes("trade-compliance");

  const fetchCompliance = useCallback(async () => {
    const entries = new Map<string, ComplianceResult>();
    await Promise.all(
      owners.map(async (o) => {
        try {
          entries.set(o, await getCompliance(o));
        } catch {
          // A fetch failure here almost always means the compliance route
          // 402'd (allotmint-pro not installed) rather than a real warning,
          // so drop the owner instead of manufacturing a fake warning entry.
        }
      })
    );
    return Object.fromEntries(entries) as Record<string, ComplianceResult>;
  }, [owners]);

  const { data, loading, error } = useFetch<Record<string, ComplianceResult>>(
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
    (o) => (data?.[o]?.warnings ?? []).length,
  );

  if (!ownersWithWarnings.length) return null;

  const totalWarnings = ownersWithWarnings.reduce(
    (n, o) => n + (data?.[o]?.warnings ?? []).length,
    0,
  );

  const signature = JSON.stringify(
    [...ownersWithWarnings].sort().map((o) => [o, data?.[o]?.warnings ?? []]),
  );
  if (dismissed === signature) return null;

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
          {t("complianceWarnings.summary", {
            count: totalWarnings,
            owners: ownersWithWarnings.length,
          })}
        </strong>{" "}
        <span>
          {expanded
            ? t("complianceWarnings.hideDetails")
            : t("complianceWarnings.showDetails")}
        </span>
      </button>
      {expanded && (
        <div id={detailsId} style={{ marginTop: "0.5rem" }}>
          {ownersWithWarnings.map((o) => (
            <div key={o} style={{ marginBottom: "0.5rem" }}>
              <strong>{ownerNames?.[o]?.trim() || o}</strong>
              <ul style={{ margin: "0.25rem 0 0 1.25rem" }}>
                {(data?.[o]?.warnings ?? []).map((w, i) => (
                  <li key={`${o}-${i}`}>{w}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
