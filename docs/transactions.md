# Transactions API

The `POST /transactions` endpoint records a new trade and updates the
associated portfolio. After a transaction is accepted, the server
recomputes holdings for the specified owner and account so subsequent
calls to [`GET /portfolio/{owner}`](../README.md) reflect the new
state.

## Endpoint

```
POST /transactions
Content-Type: application/json
```

## Required fields

| Field       | Type   | Description |
| ----------- | ------ | ----------- |
| `owner`     | string | Portfolio owner the transaction belongs to. |
| `account`   | string | Account identifier within the owner's portfolio. Case-insensitive: `ISA` and `isa` are the same account, recorded in its existing transactions file (a new account's file is lower-case). The response's `account` and `id` use that file's spelling, so posting `ISA` to a new account returns `isa`. |
| `ticker`    | string | Instrument symbol being traded. |
| `date`      | string | Trade date, `YYYY-MM-DD`. |
| `price_gbp` | number | Price per unit in GBP; must be greater than 0. |
| `units`     | number | Quantity traded; must be greater than 0 (use `type` for direction). |
| `reason`    | string | Rationale for the trade; stored for audit and compliance purposes. |

### Optional fields

| Field         | Type   | Description |
| ------------- | ------ | ----------- |
| `type`        | string | `BUY` (default) or `SELL`. A `SELL` reduces the holding and records a realised gain. |
| `fees`        | number | Dealing fees in GBP: added to a purchase's cost, deducted from a sale's proceeds. |
| `comments`    | string | Free-text note. |
| `external_id` | string | Caller-supplied identifier, e.g. a broker reference. |

Only `BUY` and `SELL` are accepted here; other types (dividends, transfers,
cash movements) come in through `POST /transactions/import`.

`PUT /transactions/{id}` takes the same body. On update `type` has no
default: omit it to keep the stored type, so editing an imported row of
another type (e.g. `DIVIDEND`) does not change it.

The update is type-aware. A row is edited as a trade when the body sets
`type`, or its stored type is `BUY`, `SELL` or missing (legacy untyped
entries): `ticker`, `date`, `price_gbp` and `units` are then required (422
if any is absent) and the body replaces the stored row's fields. Any other
stored type (`DIVIDEND`, `TRANSFER_IN`, ...) keeps its stored `ticker`,
`price_gbp` and `units` whatever the body carries, and its `date` unless
the body gives one, so a body of just `owner`, `account`, `reason` and the
fields being changed (`date`, `fees`, `comments`, `external_id`) is enough.

## Example request

```bash
curl -X POST https://api.example.com/transactions \
  -H 'Content-Type: application/json' \
  -d '{
        "owner": "alex",
        "account": "isa",
        "ticker": "PFE",
        "type": "SELL",
        "date": "2024-03-25",
        "price_gbp": 17.0,
        "units": 10,
        "fees": 5.0,
        "reason": "Take profit"
      }'
```

## Example response

On success the API responds `201` with the stored transaction and its `id`.
The account's holdings are rebuilt from its transactions, so a later
`GET /portfolio/alex` reflects the sale:

```json
{
  "owner": "alex",
  "account": "isa",
  "ticker": "PFE",
  "type": "SELL",
  "date": "2024-03-25",
  "price_gbp": 17.0,
  "units": 10.0,
  "fees": 5.0,
  "comments": null,
  "reason": "Take profit",
  "external_id": null,
  "id": "alex:isa:3"
}
```

## Setting a holding (`POST /holdings/manual`)

Holdings are rebuilt from an account's transactions on every transaction
write, so the holdings input page (`/input`) does not write a holding
directly. It records the transaction that brings the account to the units
entered:

- more units than the transactions add up to: a `TRANSFER_IN` of the
  difference, dated at the account's oldest transaction (today if it has
  none), so it reads as a balance held from the start;
- fewer: a `TRANSFER_OUT` of the difference, dated today (dated earlier it
  could exceed the units held on that date);
- the same: nothing is recorded (`"transaction": null`).

Those dates apply when the body has no `date`. With `date` (ISO, not in the
future) the transfer is dated then instead, with reason
`Set holding from holdings input`; the portfolio page's **Add position** form
sends today's date by default and offers the opening-balance dating as an
explicit checkbox (#9992). The units are always the *total* held afterwards,
not the size of a trade.

Transfers carry `price_gbp` as their cost and have no cash effect. The body
takes `units` + `price_gbp`, or `value_gbp`, which is converted to units at
`price_gbp` if given, else at the cached last close (400 if none is known).

`"dry_run": true` returns the would-be `transaction`, the `units_before` it
offsets and any `price_warning` without writing anything; the Add position
form shows that as a preview before saving. A save whose `price_gbp` is 50x
or more above (or below) the cached last close is rejected with 422 as a
likely pence/pounds mix-up, unless the body sets `"confirm_price": true`.
The check applies only to this endpoint, not to imports or `POST /transactions`.

A rebuild keeps any holding that no transaction mentions, so holdings entered
before this change, or imported as a snapshot, are not dropped. Such a holding
has nothing behind it to sell, though. To give it an opening balance, run
`python -m scripts.convert_untracked_holdings` (see `scripts/README.md`).

## Bulk import

```
POST /transactions/import
Content-Type: multipart/form-data
```

Upload the provider export in the `file` field and identify its format with
the `provider` field. The optional `owner` and `account` fields provide a
destination when rows in the export do not contain one. Rows without a
resolvable destination, or with an invalid owner or account, are returned in
`skipped` with a `skip_reason`.

The response is an object containing separate arrays for transactions written
and rows skipped; it is not a flat array:

```json
{
  "persisted": [
    {
      "id": "alex:isa:0",
      "owner": "alex",
      "account": "isa",
      "ticker": "PFE",
      "price_gbp": 17.0,
      "units": 10
    }
  ],
  "skipped": [
    {
      "ticker": "MSFT",
      "skip_reason": "missing owner/account"
    }
  ]
}
```

Persistence is atomic for the accepted rows in one request. If any write
fails, transactions already written by that import are removed and affected
portfolios are rebuilt before the error is returned.

### Import run history

`POST /transactions/import`, `POST /transactions/import/moneyhub` and
`POST /holdings/import` each record a summary of the run, including failed
ones, so a later question like "did the file load, and what was dropped?" has
an answer. `GET /import-runs?owner=&account=&source=&limit=` returns an owner's
runs, newest first (read-only; it never re-runs an import):

```json
{
  "owner": "alex",
  "runs": [
    {
      "id": "20250102T030405Z-1a2b3c4d",
      "provider": "hargreaves",
      "source_file": "statement.csv",
      "accounts": ["isa"],
      "started_at": "2025-01-02T03:04:05Z",
      "finished_at": "2025-01-02T03:04:06Z",
      "status": "partial",
      "error": null,
      "rows_read": 3,
      "rows_accepted": 1,
      "rows_rejected": 2,
      "rows_duplicate": 0,
      "rejects": [{"reason": "missing date", "ticker": null, "name": "Mystery Fund", "date": null}],
      "unmapped_symbols": ["Mystery Fund"]
    }
  ]
}
```

- `status` is `succeeded`, `partial` (some rows rejected) or `failed` (the file
  could not be parsed or written; `error` says why).
- A row is *rejected* when it is skipped (the `skipped` list above, or a
  holdings row with no ticker). A row already stored is counted in
  `rows_duplicate`, not as a reject.
- `unmapped_symbols` lists instruments named in a row that has no ticker.
  Importers do not look tickers up, so this is "the export named it but gave no
  usable code", not a failed lookup.
- `source` matches the provider or the file name, case-insensitively. Only the
  file *name* is stored, never its contents.
- Runs are stored with the bot run records (`BOTS_STORAGE_URI`,
  `import_runs/<owner>.json`), not in the account directory. Each owner keeps
  the latest 50 runs, 50 rejects and 50 unmapped symbols per run; the counts
  stay exact.
- A run whose rows name several owners is filed once per owner, with only that
  owner's rows. A failed run that names no owner is filed under the signed-in
  caller, or not recorded (and a warning is logged) when there is neither.

## Account CSV export and import

The Account management page (`/accounts`) exports and imports one account's
ledger. Format and rules: `backend/common/ledger_csv.py`.

- `GET /accounts/{owner}/{account}/transactions.csv` downloads the ledger.
- `POST /accounts/{owner}/{account}/transactions/import-csv` (multipart `file`,
  `dry_run`, default `true`) reports every row as `new`, `duplicate` or
  `error`; with `dry_run=false` the new rows are appended and holdings and cash
  are rebuilt.

Columns: `date` and `type` are required; the others are `ticker`, `units`,
`price_gbp`, `amount_gbp` (the cash amount in pounds, e.g. `3.30`; the ledger
stores it as `amount_minor` pence), `fees` (total charge), `stamp_duty` and
`fx_charge` (parts of `fees`), `reason`, `comments`, `external_id`, `kind`,
`currency`, `price`, `shares`, `security_ref` and `extra` (JSON holding any
other stored field). Every money column is in pounds, as the page shows it.
A file from before this change has an `amount_minor` (pence) column; it is
rejected with a message rather than guessed at (export again, or rename the
column to `amount_gbp` and divide its values by 100).

- A row is a duplicate if the account already holds a row with the same
  `external_id`, or with the same date, type, instrument, quantity, price,
  amount and fees (notes are ignored; repeats are counted, so two identical
  rows in the file match only as many as the account holds). An `external_id`
  on another of the owner's accounts also counts. Rows whose external ids both
  exist and differ are not matched; to import a second, otherwise identical
  transaction alongside one that has an id, give it its own `external_id`.
- `synthetic` (the balancing rows AllotMint writes) is accepted only on a row
  of that shape: `date`, `type` `BUY` or `SELL`, `ticker` and `units`.
- Rows the app marks `estimated`, `attribution_only`, `attributed_sweep` or
  `cost_estimate` are exported but cannot be imported.
- A cash ISA rejects instrument rows; future-dated rows are rejected.
- Text a spreadsheet would run as a formula is exported with a leading
  apostrophe, which import removes.
- Ledger-level settings such as `trade_cash_effects` are not in the file.
