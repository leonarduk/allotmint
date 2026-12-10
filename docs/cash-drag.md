# Cash-drag and rate monitor

Page `/cash-drag` (the Cash Drag tab of the Tax & Cash page, beside
Allowances and Tax Harvest at `/tax-tools`), API `GET /cash-drag/{owner}` (#11671). For each account
holding cash it shows the cash, how long it has been idle, the interest rate
recorded for the account, the entries in a cited rate list that the account's
wrapper allows, and the difference over a year. It is information and
arithmetic, not advice, and it never writes to a ledger or an account file.

## The figures

| Figure | Meaning |
|---|---|
| Cash, days idle | As [`uninvested_cash`](../backend/plan_brief/drift.py) defines them (shared with the plan brief). |
| Amount to compare | Cash, less foreign-currency cash, the reserve you set, and what active [cash deployment schedules](../backend/cash_deployment/schedule.py) for the account have still to invest. |
| Difference a year | `amount x (listed rate - recorded rate)`, gross, before tax and charges, for the highest counted entry. |

* An account with no recorded `interest_rate` is **unknown**: it is listed with
  a prompt to add the rate and adds nothing to the total. Set rates on the
  Accounts page.
* The recorded rate does not say whether it is AER or gross; it is compared with
  the listed figure as an annual rate.
* A product's maximum balance applies across all of an owner's accounts; the
  account gaining most per pound is counted first. Where a product has tiers, the tier reached applies to the whole amount.
* A plan's cash target is shown for the owner as a whole. The plan names no
  account, so no account's amount is reduced by it.
* The Bank of England Bank Rate is a reference line from the stored series, not
  a product.
* `?days=` sets the length of the interest-foregone window (default 365, at most 1830).
* `?as_of=YYYY-MM-DD` applies the rules and rate ages of that date to current
  balances. `?access=` is `instant` (default), `limited`, `notice` or `fixed`.
  `?max_age_days=` overrides the rate list's staleness limit.

## Interest foregone over time (slice 2, #11677)

`history` in the report works out, for each of the `days` complete days before
the report date, what an account's cash would have earned at the highest
listed rate known for that day, less what the recorded rate earns:
`balance x (listed rate - recorded rate) / 365`, never below zero, gross.
Everything not known stays unknown and adds nothing; a figure can therefore
understate, and each account says how many days it covers.

* **Balance.** Worked from the account's own ledger with the same replay the
  holdings rebuild uses, and only when the ledger can account for the cash: it
  records trade settlements in cash (or holds only cash), every cash row has a
  date and an amount, and the replay ends on today's sterling cash to the
  penny. Otherwise the balance is unknown and the reason is given. Days before
  the first cash row, and days the ledger overdraws on, are unknown.
* **Listed rate.** Known for a day only inside a dated `history` period of a
  rate-list entry, or from the day an entry's current rate was read until it
  goes stale (60 days). Today's rate is never applied to earlier days.
* **Recorded rate and reserve.** Both are stored without dates, so each is
  applied to every day; the page says so. An account with no recorded rate has
  no figure.
* Wrapper rules and product maximums apply as in the yearly figure, per day.
* Only accounts holding sterling cash are worked; funds have no yield history.

A `rates` entry takes `history`, a list of `{rate_pct, from_date, to_date,
source_url, as_of}` periods (both dates inclusive, no overlaps). The shipped
NS&I entries carry the "effective from" dates from NS&I's historical interest
rates page, read 5 December 2026; each period ends the day before the next one
starts.

## Money market and cash funds held

`funds` lists holdings classed as cash that are not a cash balance, with their
sterling value, even though they are not literal cash and stay out of the
figures above. A fund is compared with the same wrapper-eligible entries only
when `fund_yields` in the rate list has a fresh figure for its ticker:

| Field | Notes |
|---|---|
| `ticker`, `name` | Matched to the holding's ticker. |
| `yield_pct`, `yield_basis` | The figure and how the source describes it (for example 7-day, net of charges). |
| `source_url`, `as_of` | Where and when it was read. |

A fund with no yield, a stale one (older than `max_age_days`), or no sterling
value is counted where it has a value and otherwise unknown; it is never given
a figure. The shipped list has no fund yields yet: none has been read from a
fund manager's page. Product capacity already counted for cash is not counted
again for funds.

## Reserves

`PUT /cash-drag/{owner}/reserves/{account}` with `{"amount_gbp": 4000}` records
cash held on purpose (`0` removes it). It is stored under `cash_drag` in the
owner's `settings.json`, so it needs a writable accounts folder.

## The rate list

`data/reference/cash_rates.json` ships with the app. It is a short, hand-made
list: there is no feed of the best available rates, comparison sites are not
scraped, and it goes stale. Entries older than `max_age_days` (60) are flagged
and not counted.

To maintain your own, copy it to `<data root>/reference/cash_rates.json`; that
file then replaces the shipped one. In AWS the shipped copy is used unless the
data bucket synced into the image at build time holds `reference/cash_rates.json`.

Every entry needs `source_url` and `as_of` (the day you read the page). Only
enter figures you read on that page. Mark made-up entries `"example": true`;
the page labels them as not real.

`rates` entries are products cash could be compared with:

| Field | Notes |
|---|---|
| `provider`, `provider_aliases`, `product` | Names are matched, ignoring case, against the account's provider. |
| `rate_pct`, `rate_basis`, `rate_type`, `bonus_end_date` | `aer` or `gross`; `variable` or `fixed`. An ended bonus is not counted. |
| `eligible_wrappers` | `isa_cash`, `sipp_cash`, `unwrapped`. |
| `access`, `access_note` | `instant`, `limited`, `notice`, `fixed`. |
| `min_balance_gbp`, `max_balance_gbp`, `tiers` | |
| `accepts_transfers_in` | For cash ISAs. Another provider's ISA is counted only when this is `true`. |

`platform_rates` entries are what a platform publishes it pays on cash in its own
accounts. They are shown beside an account with that provider, with any
disagreement with the recorded rate, and are never offered as somewhere to move.
Mark a rate paid only on a pension in drawdown `"drawdown_only": true`. Accounts
do not record whether they are in drawdown, so such a rate is shown but never used
to estimate what left-out cash could earn. A list of your own needs the flag too.

## Wrapper rules

| Account | Compared with |
|---|---|
| ISA | Cash ISA products only; another provider must accept transfers in. |
| Pension (SIPP) | Pension cash products from the same provider. Others are listed separately as needing a pension transfer and are never counted. |
| No wrapper | Non-wrapper savings products. Tax on interest is not calculated. |
| Lifetime ISA, Junior ISA, defined benefit pension | Not compared. |
| Not held in GBP | Not compared (no rate list for the currency yet). |

`data/reference/cash_wrapper_rules.json` holds the rules as effective-dated,
sourced text; the report shows those in force and those still to come. A rule
with `"effect": "restrict_transfer_to_cash_isa"` stops cash ISA products being
counted for the wrappers it names. It can be overridden in the same way as the
rate list.

### 6 April 2027

The HMRC policy paper of 17 September 2026 (read 5 December 2026) cuts the cash
ISA subscription limit to GBP 12,000 for under-65s, restricts "certain" transfers
from stocks and shares ISAs into cash ISAs, charges 22% on interest on cash in
non-cash ISAs and adds money market fund rules. It does not set out which
transfers are restricted or link final regulations, so from that date the report
counts **no** cash ISA product for a stocks and shares ISA (or an ISA with no
type recorded). Re-check the regulations and update the rules file when they are
published. The 22% charge is stated but not deducted.

## Bot and digest items

The `cash-drag` bot ([`bot.py`](../backend/cash_drag/bot.py), #11678) is
read-only and reports [digest items](BOTS_DIGEST.md). It runs from the Bots
page, and daily at 05:00 UTC on a local server that lists it in
`local_bot_schedule`. There is no EventBridge rule for it yet.

| Item | Seen by | When |
|---|---|---|
| Idle cash in N accounts | The owner | The amount to compare is at least GBP 1 and the cash has a known arrival date `min_idle_days` (30) or more days ago. |
| Rate list entries out of date | Admins | Any entry is older than the list's `max_age_days`. |
| Rate data cannot be read | Admins | The rate list or rules file is missing or invalid. |
| Bonus rate ends / ended | Admins | A listed entry's `bonus_end_date` is within `bonus_notice_days` (30), or past. |

Items and the stored run report carry counts and dates, never balances, and no
advice. Cash with no known arrival date produces no idle item. Accounts do not
record which product they hold, so a bonus item is about the list entry, not
about anyone's account. The bot reads the rate list from the data root, so a
`?max_age_days=` used on the page does not apply to it.

## Not covered yet

* Yield history for funds, and rate history for products other than the shipped
  NS&I ones.
* Flexible ISAs, tax on interest, deposit-protection exposure, and non-GBP rates.
