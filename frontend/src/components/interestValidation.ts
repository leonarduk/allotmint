/** A rate/day box: blank means "not set", which the API takes as a clear. */
export function numberOrNull(value: string): number | null {
  const text = value.trim();
  return text === '' ? null : Number(text);
}

/**
 * Rates are percents up to 25, days are whole days 1-28 (see backend
 * interest/accrual.py): validated here so a typo is not a round trip.
 */
export function interestValidity(rate: string, day: string) {
  const rateInvalid =
    rate.trim() !== '' &&
    (!Number.isFinite(Number(rate)) || Number(rate) <= 0 || Number(rate) > 25);
  const dayInvalid =
    day.trim() !== '' && (!/^\d+$/.test(day.trim()) || Number(day) < 1 || Number(day) > 28);
  return { rateInvalid, dayInvalid, invalid: rateInvalid || dayInvalid };
}
