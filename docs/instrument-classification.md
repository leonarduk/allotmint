# Instrument classification: asset class and fund sector

Instrument metadata (`<data_root>/instruments/<EXCHANGE>/<SYMBOL>.json`) carries
two fields that portfolio breakdowns, the assistant and the technicals
benchmark choice (#9195) depend on:

- **`asset_class`**: one of `equity`, `bond`, `cash`, `commodity`, `property`,
  `multi-asset` (lowercase). "Fund" or "ETF" is a wrapper, not an asset class.
- **`sector`**: for company shares, the company's sector. For funds, trusts and
  ETCs, the sector of what the fund holds, never the issuer's. An iShares or
  Vanguard ETF is not "Financials" just because its manager is a financial
  company (#9196).

## How values are derived

`backend/common/instrument_classification.py` (`classify_instrument`) holds the
rules:

1. **Manual override.** An entry in
   `<data_root>/instrument_classification_overrides.json` always wins.
2. **Cash**: `CASH.*` tickers and cash or money-market instrument types.
3. **Funds and trusts** (type ETF, ETC, mutual fund or investment trust, or a
   name with UCITS, ETF, Fund or Investment Trust): the name decides first
   ("Gilts", "Bond", "Credit" mean bond; "Physical Gold" or "ETC" mean
   commodity; "Real Estate" means property; "LifeStrategy" or "Multi-Asset"
   mean multi-asset; "MSCI", "FTSE", "Stock" or "Equity" mean equity). Next comes the
   provider's category (Yahoo `category`), then a sector that names an asset
   class ("Fixed Income"). If none of these match, the fund is equity. A bare
   "Gold" in the name does not count, because "Gold Producers" ETFs hold
   mining shares.
4. **Company shares** (type Equity): `equity`. A Yahoo `BOND` quote type is
   `bond`. Index, currency, crypto and derivative quote types are left without
   an asset class; if one is held, the data-quality audit flags it.
5. **Fund sector.** If a fund's sector is missing, belongs to the issuer
   (Financials, Financial Services, Miscellaneous) or contradicts the asset
   class (an equity ETF filed under "Fixed Income"), it is replaced with an
   exposure label: `Multi-sector` (equity), `Fixed Income` (bond), `Cash`,
   `Commodities`, `Real Estate` (property) or `Multi-asset`. On an equity fund
   a real sector is kept, for example "Consumer Staples" on a sector ETF or
   "Utilities" on a renewables trust. On a bond, cash, commodity or property
   product the sector is kept only if it names that asset class ("Government
   Bond", "Commodities - Energy"); anything else, such as "Materials" on a gold
   ETC, is replaced.

The rules run in two places:

- **On ingest**: `_fetch_metadata_from_yahoo` classifies new metadata from Yahoo
  `quoteType`, `category` and `sector`.
- **Backfill**: `python -m scripts.classify_instruments [--write]` reclassifies
  every persisted file. It is a dry run by default and can be run again
  safely.

The read path (`get_instrument_meta`) never reclassifies, so what is on disk
(or in S3) is what callers see.

### Legacy capitalised values

Metadata written before #9196 spells asset classes `Equity`, `Bond`,
`Commodity`. Until a data root is backfilled (or while a stale S3 copy is
served), both spellings are in circulation, so consumers compare
case-insensitively:

- Backend: `canonical_asset_class()` in `instrument_classification.py` maps
  `Equity` and `equity` to the `asset_class` value `equity`. They are used by
  `enrich_holding`, `portfolio_utils.get_security_meta`,
  `prices._resolve_instrument_type` and the report asset-class breakdown
  (which shows `Equity`). An unrecognised label such as `Fund` is kept as is.
- `instrument_type` has one display casing whatever its source (#7788 item 9):
  `resolve_instrument_type()` returns an explicit type through
  `normalise_instrument_type()` (`EQUITY` and `Equity` give `Equity`), and the
  asset-class fallback in the same form (`equity` gives `Equity`,
  `multi-asset` gives `Multi-asset`). Only `asset_class` uses the lowercase
  vocabulary.
- Frontend: `translateInstrumentType` (`src/lib/instrumentType.ts`) and
  `assetClassLabel` (`src/lib/assetClass.ts`) look values up lower-cased.

### Read-time fund sector correction

Until a data root is backfilled, a fund can still carry its issuer's sector
("Financials" on a Vanguard ETF). `exposure_sector()` applies the step 5 rules
when metadata is read, so a fund whose sector is the issuer's, a wrapper or
contradicts its asset class is reported with its exposure label. Company
shares keep their sector. It is used by `enrich_holding`,
`portfolio_utils.get_security_meta`, `aggregate_by_ticker` rows and
`/instrument/search`. The admin instrument listing still shows the stored
value, so what you edit is what is on disk.

Overrides are read once per change of the overrides file (the file's
modification time is checked), so edits take effect without a restart.

## Manual overrides

When the rules get an instrument wrong, add it to
`<data_root>/instrument_classification_overrides.json` instead of editing the
instrument file. If you only edit the file, the next backfill run can revert
it.

```json
{
  "_comment": "Manual asset_class/sector overrides; see allotmint docs/instrument-classification.md",
  "ESIH.L": {"sector": "Health Care"}
}
```

Each entry may set `asset_class`, `sector` or both. Keys starting with `_` are
ignored. An `asset_class` outside the six values above is logged and ignored. Then run `python -m scripts.classify_instruments --write`.

## Sub-asset classes (Equity, Bond, Commodity)

The Target tab of the Asset Mix page (`/strategy`, formerly `/rebalance`) can target Equity, Bond
and Commodity by sub-class (#9543, #9653). Each
held instrument gets a `sub_asset_class` at read time from
`backend/common/sub_asset_class.py`; nothing is written back to disk. The keys
match the asset-class blocks of allotmint-pro's `backtest_portfolio` tool.

| Parent | Sub-class key | Rule (first match wins) |
| --- | --- | --- |
| equity | `low_volatility` | the name or index says "low" or "minimum" volatility or variance (checked first) |
| equity | `equity_income` | the name or index says "dividend", "high yield" or "equity income" |
| equity | `small_cap_value` | the name or index says "small cap ... value" ("Small Cap Value", "Small-Cap 600 Value", "SmallCap Value Weighted") |
| equity | `equity_growth` / `equity_value` / `equity_income` | the name or index says exactly one of "growth", "value" (with a fund word such as ETF, UCITS, fund or trust) or "income" |
| equity | `broad_equity` | every other equity, and any style the policy sets no target for; the backtest calls this sleeve `equity` when it sits beside `small_cap_value` |
| bond | `index_linked` | name/index mentions inflation-linked, index-linked, linkers or TIPS (so a US TIPS fund is index-linked, not overseas government) |
| bond | `short_gilts` | name/index mentions ultrashort |
| bond | `long_gilts` / `intermediate_gilts` / `short_gilts` | a gilt or UK government fund, banded by `fund_facts.effective_duration_years` (under 3 short, 3-10 intermediate, over 10 long); without a duration, the midpoint of `fund_facts.maturity_band` or a maturity range in the name ("0-5yr", "15+ Year") |
| bond | `corporate_bonds` | corporate, credit, investment grade, high yield or loans |
| bond | `overseas_government` | any other government, treasury or bund fund |
| bond | `corporate_bonds` | "income" with no government issuer named (TwentyFour Income Fund); "Global Government Bond Income" stays `overseas_government` |
| commodity | `gold` | the name or index mentions gold |
| commodity | `other_commodities` | every other commodity; the backtest calls this sleeve `commodities` |

To override a sub-class, set `sub_asset_class` on the instrument file or add it
to the override entry, for example `"TFIF.L": {"sub_asset_class": "corporate_bonds"}`.
An override that belongs to a different parent class is logged and ignored.

Before #9718 the other-commodities key was `commodities`, which is also an
alias of the whole Commodity class. Stored data is still read as before: an
override of `commodities` is the sub-class, and a target set (policy, strategy,
plan) that has `commodities` beside `gold` or `other_commodities` reads it as
`other_commodities`. A lone `commodities` target is the whole Commodity class.
Nothing is rewritten on disk; the new key is written on the next save.
A bond with no recognised sub-class stays in Bond. When Bond is targeted by
sub-class, the Strategy page shows it in a "Bond — no sub-class" row and a
note. It counts towards the total but is never traded.

## Commodity producers' shares (`commodity_equity`)

Shares of companies that produce a commodity (gold miners, oil and copper
producers) and funds of those shares (a gold-miners ETF) can be classed
`commodity` with a `gold` or `other_commodities` sub-class, so they fill a
commodity sleeve. Mark them with `commodity_equity: true` as well, on the
override entry (or the instrument file):

```json
"B.N": {"sector": "Materials", "asset_class": "commodity", "sub_asset_class": "gold", "commodity_equity": true}
```

The mark is never derived from a name, sector or ticker, and only counts on an
instrument classed `commodity`. A physical product with `instrumentType: ETC`
(a physical gold or oil ETC) is never treated as a producer's shares, even if
marked. Each holding carries the resolved `commodity_equity` flag
(`backend/common/instrument_classification.py:is_commodity_equity`).

The allocation policy then decides where marked holdings count on the Strategy
page (#11468): `commodity_equities_as_commodity` (default `true`) keeps them in
Commodity, as classified; `false` counts them as Equity (Broad equity when
Equity is targeted by sub-class) in drift rows, class totals, drill-downs,
trades and the new-cash planner. Plan-brief drift, sleeve plans and
cash-deployment tranches follow the same setting, since it describes what the
holdings are rather than a target. The setting is in the target editor
("Count commodity producers' shares as Commodity"). Instrument data is not
changed either way.

## Fund ongoing charges (OCF/TER)

Set `ongoing_charge_pct` on the instrument file to the fund's annual ongoing
charge as a percentage, copied from its own KIID or factsheet, for example
`"ongoing_charge_pct": 0.22` for 0.22%. No third-party OCF feed is used, so
there is no data-licensing dependency (#7834).

The instrument detail panel shows the charge, and the portfolio view shows a
value-weighted average charge and an estimated annual cost. A missing,
non-numeric, negative or implausible (over 10%) value is shown as unknown,
never as 0%. Holdings with no fee data are left out of the average and the
cost estimate, and the portfolio view says how many were left out.

### Fund data upkeep bot (#10482)

`POST /fund-upkeep/{owner}/run` (or `backend.fund_upkeep.bot.run`) runs the
upkeep bot for one owner. It refreshes look-through blocks for held funds
older than `max_age_days` (the same rule as `scripts/refresh_look_through.py`).
A block imported from an iShares holdings CSV is never refreshed this way;
see below.
It reports concentration against the owner's thresholds
(`PUT /fund-upkeep/{owner}/settings`). For held funds with a missing
`ongoing_charge_pct`, or one whose source document is over a year old, an LLM
agent with read-only tools looks for the fund's public KIID or factsheet. It
proposes the charge with that document's URL and date. The agent reads one
public document per fund; it uses no feed and no logins. A hand-entered
charge with no recorded source is left alone. Offline mode skips every
network step.

Proposals wait on the Instrument Admin page. Approving one writes
`ongoing_charge_pct` and `ongoing_charge_source` (`url`, `document_date`)
through the instrument admin update. It also adds an audit entry, and you can
undo the change. A value over the 10% plausibility cap, or one without a
fetched source and date, is never queued.

The portfolio view also shows the **all-in annual cost**: fund charges plus
the trade `fees` and `FEES`/`FEES_REFUND` account charges of the last 12
months. Stamp duty and FX charges count only where the import puts them in
`fees`, because no separate field records them. Holdings with no charge data
and trades with no recorded fee are listed as not included, never counted as
£0.

## Declared price adjustments (unrecorded splits)

Sometimes a provider changes the share basis without reporting a split. The
stored history then shows a fake crash. `JEGI.L` is an example: Yahoo's raw
closes step from 177.75 (2010-12-31) to 44.56 (2011-01-04), about 1/4, and
`Ticker.splits` is empty (#10024, #10040). To fix it, declare the event in
the instrument file (`instruments/<EX>/<SYM>.json`):

```json
"price_adjustments": [
  {
    "before": "2011-01-04",
    "factor": 0.25,
    "dividends_before": "2021-06-01",
    "rationale": "4-for-1 sub-division Yahoo never recorded (RNS ...)",
    "reviewed": "2026-10-11"
  }
]
```

- `before`: the first date on the new basis. Rows dated earlier have
  Open/High/Low/Close multiplied by `factor` and Volume divided by it.
- `factor`: new basis ÷ old basis. Use `0.25` for a 4-for-1 split and `10` for
  a 1-for-10 consolidation. It must be a finite number > 0 and not 1.
- `kind` (optional, defaults to `"split"`): use `"units"` when only the price
  unit changed and the share count did not, e.g. Yahoo switching a line from
  pence to pounds (`BCG.L`, `CLDN.L`). OHLC are still multiplied by `factor`,
  but Volume is left as stored (#10734).
- `dividends_before` (optional, defaults to `before`): the first stored
  dividend on the new basis. Dividends dated earlier are multiplied by `factor`
  when total return reinvests them. Stored dividends can switch basis on a
  different date from the closes, so check the RNS rather than assuming.
- `rationale` and `reviewed` (an ISO date) are required. Entries compound.

An invalid block is logged and ignored, never partly applied.

The adjustment is applied when prices are **read**
(`backend/timeseries/price_adjustments.py`, called from `cache.py`). The
stored parquet stays raw provider data. This is deliberate, because a
data-only repair does not survive an all-history refresh. That refresh
refetches the raw rows, and either re-adds truncated dates or overwrites
rescaled ones as corrections. Leaving the store raw means a refetch compares
raw with raw, so the restated series is the same after every refresh. The
raw diagnostics and edit routes (`load_cached_meta_timeseries_full`, the
timeseries edit endpoints) still see the stored rows.

Never declare an adjustment from the shape of the price chart alone, because
a real 75% one-day fall is possible. Confirm the event date and ratio from an
RNS first. Instrument entries live in allotmint-data.

## Declared dividend currency

Total return adds each stored dividend to the closes, which only works when
the dividend is in the closes' currency. Some companies declare dividends in a
different currency from the one their listing trades in. `BCG.L` trades in
sterling, but its dividends are stored as EUR amounts (#10742). Yahoo's own
`Currency` tag can't settle this, because it labels BCG.L `EUR` even for rows
when the closes were in pence. Declare the currency instead:

```json
"dividend_currency": {
  "currency": "EUR",
  "rationale": "Dividends declared in euro cents; the LSE line trades in GBP",
  "reviewed": "2026-10-11"
}
```

Total return converts each dividend into the instrument's `currency` at the
stored FX rate in force on its ex-date (`GBX` gets pence). It uses the same
gap-fill rule as historical prices. If any dividend has no rate, that
instrument falls back to price return rather than using a guessed amount. An
invalid block is logged and ignored.

## Gaps

The data-quality page (`/data-quality`, Issues and Holdings tabs) reports a
`MISSING_ASSET_CLASS` issue for each held instrument whose `asset_class` is
missing or is not one of the values above. Fix it by running the backfill or
adding an override.

### iShares holdings CSV import (#11492)

iShares serves no holdings file to scripted clients, so iShares funds are not
fetched from the provider. To store a deep holdings list instead of the
Morningstar/justETF top 10, download the holdings CSV from the fund's product
page ("Holdings" tab, "Download") and import it:

```bash
python -m scripts.import_ishares_holdings --ticker IEFV.L --csv IEFV_holdings.csv          # dry run
python -m scripts.import_ishares_holdings --ticker IEFV.L --csv IEFV_holdings.csv --write
```

The block is stored with `source: "ishares"` and `imported_from: <file name>`.
Scheduled refreshes (the refresh script without `--force`, and the upkeep bot)
leave an imported block alone, so re-import to update it. The CSV does not
name the fund, so check the dry-run summary before writing.
