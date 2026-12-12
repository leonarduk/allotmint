import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import * as api from "../api";
import type { Alert } from "../types";
import EmptyState from "../components/EmptyState";
import { useVirtualizer } from "@tanstack/react-virtual";
import errorToast from "../utils/errorToast";
import ListSkeleton from "../components/skeletons/ListSkeleton";
import AlertTabs from "../components/AlertTabs";
import TabbedPageHeading from "../components/TabbedPageHeading";

const ACK_STORAGE_KEY = "allotmint.alerts.acknowledged";

function alertKey(a: Alert): string {
  // Prefer a server-supplied stable id, matching the React row key below.
  const id = (a as { id?: unknown }).id;
  if (typeof id === "string" && id) return `id:${id}`;
  return `${a.ticker}|${a.message}|${a.timestamp}`;
}

function loadAcknowledged(): Set<string> {
  try {
    const raw = window.localStorage.getItem(ACK_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

function saveAcknowledged(keys: Set<string>): void {
  try {
    window.localStorage.setItem(ACK_STORAGE_KEY, JSON.stringify([...keys]));
  } catch {
    // Storage unavailable (private mode / quota): acknowledgement lasts for this session only.
  }
}

function formatRaised(timestamp: string): string {
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? timestamp : d.toLocaleDateString();
}

export default function Alerts() {
  const { t } = useTranslation();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [loading, setLoading] = useState(true);
  const parentRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<"timeout" | "offline" | null>(null);
  const [acknowledged, setAcknowledged] = useState<Set<string>>(loadAcknowledged);
  const [showAcknowledged, setShowAcknowledged] = useState(false);

  const acknowledge = (a: Alert) => {
    setAcknowledged((prev) => {
      const next = new Set(prev).add(alertKey(a));
      saveAcknowledged(next);
      return next;
    });
  };

  const visibleAlerts = showAcknowledged
    ? alerts
    : alerts.filter((a) => !acknowledged.has(alertKey(a)));

  useEffect(() => {
    let cancelled = false;
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), 5000),
    );

    Promise.race([api.getAlerts(), timeout])
      .then((res) => {
        if (!cancelled) setAlerts(res);
      })
      .catch((e) => {
        if (!cancelled) {
          setAlerts([]);
          setError(navigator.onLine ? "timeout" : "offline");
          errorToast(e);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const rowVirtualizer = useVirtualizer({
    count: visibleAlerts.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 32,
    overscan: 5,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const paddingTop = virtualRows.length ? virtualRows[0].start : 0;
  const paddingBottom = virtualRows.length
    ? rowVirtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end
    : 0;

  // Fallback items before measurement so we still render something
  const items = virtualRows.length
    ? virtualRows
    : visibleAlerts.map((_, index) => ({ index, start: index * 32, end: (index + 1) * 32 }));

  const heading = (
    <>
      <TabbedPageHeading mode="alerts" />
      <AlertTabs tab="recent" />
    </>
  );
  const marker = <span data-testid="alerts-page-marker" hidden />;

  if (loading) {
    return (
      <Fragment>
        {heading}
        {marker}
        <div role="status" aria-live="polite">
          <span className="sr-only">{t("app.loading")}</span>
          <ListSkeleton rows={5} label={t("app.loading")} wrap={false} />
        </div>
      </Fragment>
    );
  }

  if (error) {
    return (
      <Fragment>
        {heading}
        {marker}
        <div role="alert" aria-live="assertive">
          {error === "timeout" ? t("alerts.timedOut") : t("alerts.offline")}
        </div>
      </Fragment>
    );
  }

  if (alerts.length === 0) {
    return (
      <Fragment>
        {heading}
        {marker}
        <EmptyState message={t("alerts.empty")} role="status" aria-live="polite" />
      </Fragment>
    );
  }

  return (
    <Fragment>
      {heading}
      {marker}
      <p>
        <label>
          <input
            type="checkbox"
            checked={showAcknowledged}
            onChange={(e) => setShowAcknowledged(e.target.checked)}
          />{" "}
          {t("alerts.showAcknowledged")}
        </label>
      </p>
      <div
        ref={parentRef}
        style={{ maxHeight: "60vh", overflowY: "auto", overflowX: "hidden" }}
        aria-live="polite"
      >
        {visibleAlerts.length === 0 && (
          <p role="status">{t("alerts.allAcknowledged")}</p>
        )}
        <ul style={{ margin: 0, paddingLeft: "1.2rem" }}>
          {paddingTop > 0 && <li style={{ height: paddingTop }} />}
          {items.map((virtualRow) => {
            const a = visibleAlerts[virtualRow.index];
            const alertLabel =
              typeof a.ticker === "string" && a.ticker.trim().length > 0 ? a.ticker.trim() : t("alerts.fallbackLabel");
            // Prefer a server-supplied stable id; fall back to content+position composite.
            // timestamp is required by the Alert type so will never be undefined.
            const key = (a as { id?: string }).id ?? `${alertLabel}-${a.message}-${a.timestamp}-${virtualRow.index}`;
            return (
              <li key={key} style={{ height: 32, display: "flex", alignItems: "center" }}>
                <time dateTime={a.timestamp} style={{ marginRight: "0.5rem" }}>
                  {formatRaised(a.timestamp)}
                </time>
                {alertLabel === a.ticker?.trim() ? (
                  <Link to={`/research/${encodeURIComponent(alertLabel)}`}>
                    <strong>{alertLabel}</strong>
                  </Link>
                ) : (
                  <strong>{alertLabel}</strong>
                )}
                : {a.message}{" "}
                <Link to="/alert-settings" style={{ marginLeft: "0.5rem" }}>
                  {t("alerts.rule")}
                </Link>
                {acknowledged.has(alertKey(a)) ? (
                  <span style={{ marginLeft: "0.5rem" }}>{t("alerts.acknowledged")}</span>
                ) : (
                  <button
                    type="button"
                    style={{ marginLeft: "0.5rem" }}
                    onClick={() => acknowledge(a)}
                    aria-label={t("alerts.acknowledgeLabel", { ticker: alertLabel })}
                  >
                    {t("alerts.acknowledge")}
                  </button>
                )}
              </li>
            );
          })}
          {paddingBottom > 0 && <li style={{ height: paddingBottom }} />}
        </ul>
      </div>
    </Fragment>
  );
}
