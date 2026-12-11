import type { Holding } from '../types';

/**
 * A holding whose day change may come from a live quote (#12074). The base is
 * set only then, by the frontend: it is not part of the API's holding.
 */
export type DayChangeHolding = Holding & {
  /** Value `day_change_gbp` is measured from. */
  day_change_base_gbp?: number | null;
};

/**
 * What to take off a holding's value to get the value its day change is
 * measured from. For a stored price that is the day change itself. A live day
 * change sits beside a stored value, so it carries its own base.
 */
export function dayChangeShift(holding: DayChangeHolding): number {
  const { market_value_gbp: value, day_change_base_gbp: base } = holding;
  if (base != null && value != null) return value - base;
  return holding.day_change_gbp ?? 0;
}
