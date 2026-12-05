export type ConfigValue = string | boolean | Record<string, unknown>;
export type ConfigState = Record<string, ConfigValue>;

/** Form values: objects and booleans as loaded, everything else as text. */
export function toConfigState(cfg: Record<string, unknown>): ConfigState {
  const entries: ConfigState = {};
  Object.entries(cfg).forEach(([k, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries[k] = v as Record<string, unknown>;
    } else {
      entries[k] = typeof v === 'boolean' ? v : v == null ? '' : String(v);
    }
  });
  return entries;
}

/** Keys the backend returned as strings, so an edit must stay a string. */
export function textKeys(cfg: Record<string, unknown>): Set<string> {
  return new Set(
    Object.keys(cfg).filter((key) => typeof cfg[key] === 'string')
  );
}

/**
 * Turn an edited form value back into what PUT /config expects. Text settings
 * are sent as typed ("null" still clears them); other inputs are read as JSON
 * so numbers and lists keep their type. The backend validates the result.
 */
export function toPayloadValue(value: ConfigValue, isText: boolean): unknown {
  if (typeof value !== 'string') return value;
  if (isText) return value.trim() === 'null' ? null : value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export interface ConfigSaveError {
  message: string;
  /** Config key the backend rejected, e.g. "trading_agent" for "trading_agent.rsi_buy". */
  key: string | null;
  /** The full rejected name, dotted for an entry of an object setting. */
  field: string | null;
}

export function toConfigSaveError(err: unknown): ConfigSaveError {
  const field = (err as { body?: { field?: unknown } } | null)?.body?.field;
  return {
    message: err instanceof Error ? err.message : String(err),
    key: typeof field === 'string' ? field.split('.')[0] : null,
    field: typeof field === 'string' ? field : null,
  };
}
