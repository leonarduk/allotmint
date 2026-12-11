/** A ledger row `GET /tax/allowances` counted towards an allowance (#12098). */
export type CountedLedgerRow = {
  date: string;
  account: string;
  type: string;
  /** The ledger's cash kind, e.g. "isa_subscription" or "tax_relief". */
  kind: string;
  amount_gbp: number;
  comments?: string | null;
};

export type AllowanceInfo = {
  used: number;
  limit: number;
  remaining: number;
  child_limit?: boolean;
  limit_source?: string;
  /** The tax year's figure is not confirmed; the last known one is used. */
  limit_assumed?: boolean;
  /** Absent when the allowance engine is too old to list them. */
  counted_rows?: CountedLedgerRow[];
  /** `used` comes from the allowances override file, not the ledger. */
  manual_override?: boolean;
};

export type AllowanceMap = Record<string, AllowanceInfo>;

export type AllowanceTotals = {
  used: number;
  limit: number;
  /** Over-used allowances count as nothing left, not as less than nothing. */
  remaining: number;
};

/** The "used of limit" figure on Tax & Cash: every allowance added together. */
export function allowanceTotals(allowances: AllowanceMap): AllowanceTotals {
  return Object.values(allowances).reduce(
    (acc, info) => ({
      used: acc.used + info.used,
      limit: acc.limit + info.limit,
      remaining: acc.remaining + Math.max(info.remaining, 0),
    }),
    { used: 0, limit: 0, remaining: 0 }
  );
}
