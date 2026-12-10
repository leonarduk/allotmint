# Trading-cost analyser

What each trade in an owner's ledger cost, and the same trades priced under
other platforms' published tariffs (#11670). Page: the Trading costs tab of Portfolio performance, `/trading-costs`
(`?owner=` or `?group=` picks whose; every owner by default). API:
`GET /trading-costs/{owner}`. Read-only: no ledger row, cost basis or `fees`
value is changed. It is information and arithmetic, not advice.

## What is reported

- **Recorded costs** per trade, year and account: dealing, stamp duty, FX charge,
  total, and total as a % of the trade value. `fees` is the total charge, counted
  once; `stamp_duty` and `fx_charge` are parts of it.
- **Unknown is never 0.** A trade without `fees` has an unknown cost. A stamp duty
  or FX charge that was not broken out is unknown and stays inside dealing.
  Coverage counts are shown first.
- **Spread is not measured.** The ledger has no execution time and stored prices
  are daily with no bid/ask. It is in no total.
- Rows the app wrote itself (`synthetic`, `cost_estimate`) are not trades. Accounts
  not in GBP are excluded and listed.

## The comparison

Each platform is priced twice: with the tariff in force on each trade date, and
with today's tariff. Only dealing and FX charges are compared; stamp duty and
levies are the same everywhere. A difference is taken only over trades where
both the tariff figure and the recorded figure are known. A recorded figure is
comparable when stamp duty can be separated: it is recorded (0 counts), or none
was due because the trade is a sale, a fund deal or a US share.

Platform fees are shown as **one year on today's holdings** under today's tariff.
Past platform fees are not replayed; `FEES` rows already in the ledger are listed
by year. The annual figure reads unknown if any holding is unvalued or
unclassified, or sits in an account type no tariff covers.

A trade is not priced, with the reason shown, when there is no sourced tariff for
its date, the instrument record has no `instrumentType` (an asset class alone does
not say fund or exchange-traded), the market cannot be told from the ticker
suffix, or an FX charge has no trade value to apply to.

Not covered: whether a platform offers an instrument; regular-investing and
dividend-reinvestment rates; fund share classes; phone dealing, large-trade
surcharges, transfers, withdrawals and other administration charges.

Assumptions: value-dependent plans are chosen by today's portfolio value;
frequent-dealer tiers count the ledger's share deals in the previous calendar
month per account; monthly free trades go to the first priced trades of the month.

## Tariff file

`data/reference/platform_tariffs.json`, edited by hand. A copy at
`<data root>/reference/platform_tariffs.json` replaces it entirely; a broken copy
is an error, not a fallback.

| Field | Meaning |
|---|---|
| `id`, `platform_id`, `platform` | Entry and platform |
| `provider_names` | Account-provider names that mean this platform (for "what did I pay") |
| `account_types` | Any of `ISA`, `SIPP`, `GIA` (a `brokerage` account counts as `GIA`) |
| `effective_from`, `effective_to` | Inclusive dates; `null` end means open. Entries for one platform, plan and account type must not overlap |
| `effective_from_basis` | Why that start date |
| `plan`, `portfolio_value_up_to_gbp`, `portfolio_value_above_gbp` | Value-dependent plans |
| `dealing` | `fund`, `uk`, `us`, `other`: lists of `{min_prior_month_deals, fee_gbp}`; optional `free_trades_per_month` |
| `fx` | `{bands: [{up_to_gbp, rate_pct}]}`, each rate on its slice of the trade; ceilings rise and the last is `null` (the same applies to every band table). `null` if not sourced |
| `platform_fee` | `basis` of `per_account`, `owner_flat` or `owner_total_value`; `null` if not sourced |
| `source_url`, `supporting_sources`, `as_of`, `verified_by` | Where and when the figures were read, and by whom |

`stale_after_days` (default 180) flags entries whose `as_of` is older.

### Updating a tariff

Read the platform's own published page. Do not copy figures from comparison sites
or memory, and do not scrape. When charges change, give the old entry an
`effective_to` and add a new entry; do not overwrite. Leave out (`null`) anything
the page does not state.

### Limits of the bundled figures

Read on 2026-12-05 by a Claude Code agent and **not yet checked by a person**.

- Hargreaves Lansdown: from 1 March 2026 the start date is stated. Earlier
  entries start at the date of the oldest Internet Archive copy read (27 January
  2022 for ISA, 21 June 2025 for SIPP and GIA and for any FX charge). Before
  that, the answer is "unknown". The ISA entry from January 2022 assumes nothing
  changed between the copies read.
- AJ Bell and Fidelity: no start date was found, so they apply only from the day
  read; earlier trades show them under "today's tariffs" only.
- interactive investor: from its charges PDF's "last updated" date, 1 October
  2026. The Premium plan is not included. Surcharges on very large trades are not.
- Fidelity's flat fee under £25,000 assumes there is no regular savings plan.

## Demo on synthetic data

`tests/fixtures/trading_costs_demo/` is a self-contained data root with an
invented owner, instruments, trades and prices. Copy and price it somewhere
disposable (the app writes caches into its data root), then start the backend
with `DATA_ROOT` set to the copy:

```powershell
python scripts/seed_trading_costs_demo.py "$env:TEMP/trading-costs-demo"
```

```powershell
$env:DATA_ROOT = "$env:TEMP/trading-costs-demo"; bash scripts/bash/run-local-api.sh
```
