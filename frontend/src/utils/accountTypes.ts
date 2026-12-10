/**
 * Central place for turning a raw `account_type` slug (e.g. "isa", "sipp") into
 * a human-readable label, and for classifying which account types actually
 * count toward the pension forecast calculation.
 *
 * `account_type` values coming from the backend (see the per-account JSON
 * files under `data/accounts/`) are lowercase internal slugs, not display
 * text -- see issue #7211, where the Pension Forecast page was rendering
 * `isa` / `sipp` verbatim instead of "ISA" / "SIPP". Anywhere the UI needs
 * to show an account type to a user it should go through this module rather
 * than rendering the raw slug or inventing another mapping.
 *
 * The known account types mirror `gamified/plotModel.ts`'s `BED_ICONS` map,
 * which is the other place account types are enumerated in the frontend --
 * kept in sync deliberately so a type added there also gets a sensible label
 * here.
 */
const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  isa: "ISA",
  "stocks-isa": "Stocks & Shares ISA",
  sipp: "SIPP",
  pension: "Pension",
  gia: "GIA",
  general: "General",
  ltd: "Ltd company",
  jisa: "JISA",
  lisa: "LISA",
  cash: "Cash",
  savings: "Savings",
};

/**
 * Lower-case account_type tokens that mark a defined contribution pension, so
 * its value belongs in the pot the forecast projects.
 *
 * This MUST mirror `DEFINED_CONTRIBUTION_ACCOUNT_TOKENS` in
 * `backend/common/pension.py`, including the token (not exact) match: the
 * backend's `dc_pension_pot_gbp` is what actually builds `pension_pot_gbp`, so
 * a drift here would show the owner a pot the forecast does not use. Tokens are
 * words of the slug split on punctuation, so "sipp", "kz:sipp",
 * "workplace-sipp" and "personal-pension" all count while "visa" does not.
 *
 * A workplace or personal pension typed "pension" is a defined contribution
 * pot, so it counts (#11572). It used to be left out and the pot started at £0.
 */
const DEFINED_CONTRIBUTION_ACCOUNT_TOKENS = ['sipp', 'ssas', 'pension'];

/**
 * Phrases and tokens that mark a defined benefit scheme. Its value is an income
 * promise, not a pot, so it must never be counted as pot value (#11572).
 * Mirrors `DEFINED_BENEFIT_ACCOUNT_MARKERS` / `DEFINED_BENEFIT_ACCOUNT_TOKENS`
 * in `backend/common/pension.py`.
 */
const DEFINED_BENEFIT_ACCOUNT_MARKERS = [
  'defined-benefit',
  'defined benefit',
  'final-salary',
  'final salary',
];
const DEFINED_BENEFIT_ACCOUNT_TOKENS = ['db'];

const accountTokens = (accountType: string): string[] =>
  accountType.trim().toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * The type a numbered account id belongs to: "ISA-2" -> "isa" (#11551). Other
 * values come back lower-cased and otherwise unchanged.
 */
export function baseAccountType(accountType: string): string {
  return accountType.trim().toLowerCase().replace(/^isa-\d+$/, "isa");
}

/** Render a raw account_type slug as a human label, e.g. "isa" -> "ISA". */
export function accountTypeLabel(accountType: string): string {
  const key = accountType.trim().toLowerCase();
  const known = ACCOUNT_TYPE_LABELS[key];
  if (known) return known;
  const numbered = /^isa-(\d+)$/.exec(key);
  if (numbered) return `${ACCOUNT_TYPE_LABELS.isa} ${numbered[1]}`;

  // Unknown account type: fall back to a title-cased version of the slug
  // rather than the raw lowercase string, so it still reads as a label.
  return key
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** An account's own display name, else the label for its type. */
export function accountLabel(account: {
  account_type: string;
  display_name?: string | null;
}): string {
  return account.display_name?.trim() || accountTypeLabel(account.account_type);
}

/** `{account_type: display_name}` for the accounts that have a name of their own. */
export function accountDisplayNames(
  accounts: ReadonlyArray<{ account_type: string; display_name?: string | null }>,
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const account of accounts) {
    const name = account.display_name?.trim();
    if (name) names[account.account_type] = name;
  }
  return names;
}

/**
 * The display name recorded for `account` in `names`, ignoring case (listings,
 * ledgers and portfolios spell the same id differently), or undefined.
 */
export function findDisplayName(
  names: Record<string, string> | null | undefined,
  account: string,
): string | undefined {
  const wanted = account.toLowerCase();
  return Object.entries(names ?? {}).find(([id]) => id.toLowerCase() === wanted)?.[1];
}

/**
 * Labels for account ids filtered across every owner (#11984). Two owners can
 * share an id under different names, and the filter returns both accounts, so
 * the label lists every name. An id nobody has named gets no entry.
 */
export function sharedAccountNames(
  owners: ReadonlyArray<{
    accounts: string[];
    account_labels?: Record<string, string> | null;
  }>,
  accountIds: string[],
): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const id of accountIds) {
    const wanted = id.toLowerCase();
    const names = owners
      .filter((entry) => entry.accounts.some((a) => a.toLowerCase() === wanted))
      .map((entry) => findDisplayName(entry.account_labels, id));
    if (!names.some(Boolean)) continue;
    // An owner without a name of their own shows the type label, not the id.
    labels[id] = [...new Set(names.map((name) => name ?? accountTypeLabel(id)))].join(
      " / ",
    );
  }
  return labels;
}

/**
 * What an account_type is for the pension forecast: a defined contribution
 * pot, a defined benefit scheme (an income promise, never pot value), or
 * something else such as an ISA.
 */
export type PensionAccountKind =
  | 'defined-contribution'
  | 'defined-benefit'
  | 'other';

export function pensionAccountKind(accountType: string): PensionAccountKind {
  const lower = accountType.trim().toLowerCase();
  const tokens = accountTokens(lower);
  if (
    DEFINED_BENEFIT_ACCOUNT_MARKERS.some((marker) => lower.includes(marker)) ||
    tokens.some((token) => DEFINED_BENEFIT_ACCOUNT_TOKENS.includes(token))
  ) {
    return 'defined-benefit';
  }
  return tokens.some((token) =>
    DEFINED_CONTRIBUTION_ACCOUNT_TOKENS.includes(token),
  )
    ? 'defined-contribution'
    : 'other';
}

/**
 * Whether an account_type counts toward the pension forecast calculation --
 * i.e. whether the backend's `dc_pension_pot_gbp` would include it. This is
 * a narrower question than "is this conceptually a pension account": a
 * defined benefit scheme is deliberately excluded, because its value is an
 * income promise rather than money in a pot.
 */
export function countsTowardPensionForecast(accountType: string): boolean {
  return pensionAccountKind(accountType) === 'defined-contribution';
}

/**
 * Account-type tokens for UK tax wrappers whose gains and losses fall outside
 * Capital Gains Tax (ISAs of every flavour and pensions). Matched against the
 * slug split on non-alphanumerics, so "stocks-isa", "workplace-sipp" and
 * "kz:sipp" all count, while an unrelated slug that merely contains the
 * letters (e.g. "visa") does not.
 */
const TAX_SHELTERED_ACCOUNT_TOKENS = new Set([
  "isa",
  "jisa",
  "lisa",
  "sipp",
  "ssas",
  "pension",
]);

/**
 * Whether an account_type is a tax wrapper (ISA/SIPP/pension) where realising a
 * loss has no CGT value -- used to keep such accounts out of the Tax Harvest
 * candidate list (#10760). Unknown types (e.g. "gia", "brokerage") are treated
 * as taxable.
 */
export function isTaxShelteredAccount(accountType: string): boolean {
  return accountType
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((token) => TAX_SHELTERED_ACCOUNT_TOKENS.has(token));
}

/**
 * Whether an account_type is an ISA the holder can draw on as their own
 * savings. A Junior ISA ("jisa") belongs to the child, so it does not count.
 */
export function isAdultIsaAccount(accountType: string): boolean {
  return accountType
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((token) => token === "isa" || token === "lisa");
}
