import * as api from "../api";
import type { Alert } from "../types";
import { useFetch } from "../hooks/useFetch";
import { useEffect, useState, useRef } from "react";
import { toast } from "react-toastify";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertsTicker } from "./AlertsTicker";

export function AlertsPanel({ user = "default" }: { user?: string }) {
  const { t } = useTranslation();
  const { data: alerts, loading, error } = useFetch<Alert[]>(api.getAlerts, []);
  const [threshold, setThreshold] = useState<number>();
  const [settingsError, setSettingsError] = useState(false);
  const displayed = useRef(new Set<string>());

  useEffect(() => {
    if (api.getAlertSettings) {
      api
        .getAlertSettings(user)
        .then((r) => setThreshold(r.threshold))
        .catch(() => setSettingsError(true));
    }
  }, [user]);

  const save = () => {
    if (threshold !== undefined && api.setAlertSettings) {
      api.setAlertSettings(user, { threshold });
    }
  };

  const importAlert = alerts?.find((a) => a.ticker === "IMPORT");
  const otherAlerts = alerts?.filter((a) => a.ticker !== "IMPORT") ?? [];

  const lowPriorityAlerts =
    threshold !== undefined
      ? otherAlerts.filter((a) => a.change_pct < threshold)
      : [];
  const highPriorityAlerts =
    threshold !== undefined
      ? otherAlerts.filter((a) => a.change_pct >= threshold)
      : otherAlerts;

  // Must be called unconditionally — keep above any early returns.
  useEffect(() => {
    if (loading || error || settingsError) return;
    highPriorityAlerts.forEach((a) => {
      const key = `${a.ticker}-${a.message}-${a.timestamp}`;
      if (!displayed.current.has(key)) {
        toast(
          <span>
            <strong>{a.ticker}</strong>: {a.message}
          </span>
        );
        displayed.current.add(key);
      }
    });
  }, [highPriorityAlerts, loading, error, settingsError]);

  if (loading) return null;

  if (error || settingsError) {
    return (
      <div style={{ border: "1px solid #ccc", padding: "0.5rem", marginBottom: "1rem" }}>
        {t("alertsPanel.cannotReachServer")}
      </div>
    );
  }

  if (!importAlert && otherAlerts.length === 0) return null;

  return (
    <div style={{ border: "1px solid #ccc", padding: "0.5rem", marginBottom: "1rem" }}>
      <strong>{t("alertsPanel.title")}</strong>
      {importAlert && (
        <div data-testid="import-status" style={{ marginTop: "0.5rem" }}>
          {importAlert.message}
        </div>
      )}
      {otherAlerts.length > 0 && (
        <>
          <div style={{ marginTop: "0.5rem" }}>
            <label>
              {t("alertsPanel.threshold")}{" "}
              <input
                type="number"
                value={threshold ?? ""}
                onChange={(e) => setThreshold(parseFloat(e.target.value))}
                style={{ width: "4rem" }}
              />
            </label>
            <button onClick={save} style={{ marginLeft: "0.5rem" }}>
              {t("alertsPanel.save")}
            </button>
          </div>
          <div style={{ marginTop: "0.5rem" }}>
            <Link to="/alerts">{t("alertsPanel.viewAll")}</Link>
          </div>
          {lowPriorityAlerts.length > 0 && (
            <AlertsTicker alerts={lowPriorityAlerts} speed={30} pauseOnHover />
          )}
        </>
      )}
    </div>
  );
}
