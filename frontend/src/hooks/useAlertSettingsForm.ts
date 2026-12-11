import { useCallback, useEffect, useState } from 'react';
import {
  getAlertThreshold,
  setAlertThreshold,
  type AlertSettingsResponse,
} from '../api';

const HTTP_FORBIDDEN = 403;
/** The largest portfolio fall from its high that can be asked about (the backend's limit). */
export const MAX_DRAWDOWN_PCT = 90;

export type AlertSettingsStatus = 'idle' | 'saving' | 'saved' | 'error';

/** A fraction (0.075) as the percentage typed in the form ("7.5"). */
export function percentText(fraction: number | null): string {
  return fraction === null ? '' : String(Math.round(fraction * 10000) / 100);
}

/** The holding-from-cost threshold typed as a percentage, as a fraction; `undefined` when not 0–100. */
export function parseThresholdPct(text: string): number | undefined {
  if (text.trim() === '') return undefined;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= 100
    ? value / 100
    : undefined;
}

/**
 * The portfolio fall typed as a percentage, as a fraction; `null` (off) when
 * blank or 0; `undefined` when invalid.
 */
export function parseDrawdownPct(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > MAX_DRAWDOWN_PCT)
    return undefined;
  return value === 0 ? null : value / 100;
}

function errorStatus(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}

/**
 * Load and save the signed-in identity's Alert Settings (#12080): the
 * holding-from-cost threshold, the portfolio fall-from-high threshold, and
 * the owners they apply to. A 403 marks the identity forbidden.
 */
export function useAlertSettingsForm(
  identity: string,
  setForbidden: (value: boolean) => void
) {
  const [thresholdText, setThresholdText] = useState('');
  const [drawdownText, setDrawdownText] = useState('');
  const [owners, setOwners] = useState<string[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [status, setStatus] = useState<AlertSettingsStatus>('idle');

  const apply = useCallback((settings: AlertSettingsResponse) => {
    setThresholdText(percentText(settings.threshold));
    setDrawdownText(percentText(settings.drawdown_threshold));
    setOwners(settings.owners);
  }, []);

  useEffect(() => {
    setForbidden(false);
    setLoaded(false);
    setLoadError(false);
    setStatus('idle');
    setOwners(null);
    if (!identity) return;
    let cancelled = false;
    getAlertThreshold(identity)
      .then((settings) => {
        if (cancelled) return;
        apply(settings);
        setLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        if (errorStatus(err) === HTTP_FORBIDDEN) setForbidden(true);
        else setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [identity, setForbidden, apply]);

  const threshold = parseThresholdPct(thresholdText);
  const drawdown = parseDrawdownPct(drawdownText);

  async function save() {
    if (!identity || threshold === undefined || drawdown === undefined) return;
    setStatus('saving');
    try {
      apply(
        await setAlertThreshold(identity, {
          threshold,
          drawdown_threshold: drawdown,
        })
      );
      setStatus('saved');
    } catch (err) {
      if (errorStatus(err) === HTTP_FORBIDDEN) {
        setForbidden(true);
        setStatus('idle');
      } else {
        setStatus('error');
      }
    }
  }

  function edit(setter: (value: string) => void) {
    return (value: string) => {
      setter(value);
      setStatus('idle');
    };
  }

  return {
    thresholdText,
    setThresholdText: edit(setThresholdText),
    drawdownText,
    setDrawdownText: edit(setDrawdownText),
    thresholdInvalid: threshold === undefined,
    drawdownInvalid: drawdown === undefined,
    owners,
    loaded,
    loadError,
    status,
    save,
  };
}
