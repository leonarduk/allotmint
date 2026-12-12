# AllotMint User Guide

## Overview
AllotMint helps families track and manage investments like tending an allotment. The app enforces compliance rules (30‑day minimum holding period and monthly trade limits) and presents portfolios and research tools through a web UI backed by a FastAPI backend and React frontend.

### Portfolio URLs

The web UI uses one merged portfolio page. Open `/` for the whole family,
`/?owner=alex` for one owner, or `/?owner=alex&account=isa` for a single
account type. Existing `/portfolio/alex` bookmarks remain supported and are
redirected to `/?owner=alex`; they are not a separate portfolio page.

## Installation
1. **Clone the repository** and move into the project directory.
2. **Backend dependencies**: `pip install -r requirements.txt -r requirements-dev.txt` (installs
   `moviepy`, `gTTS`, and other development tools)
3. **Frontend dependencies**: change into the `frontend/` folder and run `npm install`

## Configuration
Runtime options live in `config.yaml`:

- `app_env`: `local` for local development or `aws` for Lambda.
- `uvicorn_host`: host interface for the local FastAPI server.
- `uvicorn_port`: port for the local FastAPI server.
- `reload`: enables auto-reload for development.
- `ui.tabs`: enable or disable optional frontend tabs.
- `offline_mode`: load FX data from local parquet files.
- `alpha_vantage_enabled`: set to `false` to skip Alpha Vantage API calls.

Additional runtime settings are supplied via environment variables. Copy
`.env.example` to `.env` and fill in values such as:

- `ALPHA_VANTAGE_KEY`: API key for Alpha Vantage data. Leave unset to skip Alpha Vantage for news (Yahoo and Google are used instead); the public `demo` key only returns data for `IBM`.
- `SNS_TOPIC_ARN`: publish alerts to an AWS SNS topic (e.g.
  `arn:aws:sns:us-east-1:123456789012:allotmint`).
- `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`: forward alerts to Telegram;
  set these only in an untracked `.env` file or the deployment secret store; never commit their values.
- `DATA_BUCKET`: S3 bucket containing account data when running in AWS.
- `METADATA_BUCKET` and `METADATA_PREFIX`: S3 bucket and key prefix for instrument metadata.


## Authentication
Sensitive endpoints such as portfolio or transaction data can be secured with a simple API token.

1. Generate a token:

   ```bash
   python -c "import secrets; print(secrets.token_urlsafe(32))"
   ```

2. Export the token before starting the backend:

   ```bash
   export API_TOKEN="<token-from-step-1>"
   ```

3. Include the token in requests using the `X-API-Token` header:

   ```bash
   curl -H "X-API-Token: $API_TOKEN" http://localhost:6468/portfolio/alex
   ```

   Another example fetching the list of owners:

   ```bash
   curl -H "X-API-Token: $API_TOKEN" http://localhost:6468/owners
   ```

   Omitting the header when `API_TOKEN` is set will result in `401 Unauthorized`.

If `API_TOKEN` is unset, the API remains open which is convenient for local development and tests.

## Using a remote backend
If the backend API is not running on `http://localhost:6468`, configure the
frontend to use the correct base URL.

1. Set `VITE_ALLOTMINT_API_BASE` before starting the frontend:

   ```bash
   export VITE_ALLOTMINT_API_BASE="https://api.example.com"
   cd frontend && npm run dev
   ```

2. Or create a `.env` file inside `frontend/` with:

   ```
   VITE_ALLOTMINT_API_BASE=https://api.example.com
   ```

If the variable is unset the UI defaults to `http://localhost:6468` (or
`VITE_API_URL` if defined).

## Common workflows
- **Start the backend**: `uvicorn app:app --reload --port 6468 --host 0.0.0.0`
- **Start the frontend**: `cd frontend && npm run dev`
- **Run tests**:
  - Backend: `pytest`
  - Frontend: `cd frontend && npm test`
  - Sample account data under `data/accounts/` (e.g.,
    `data/accounts/alice/savings.json`) allows tests to run without extra
    setup.
- **Get trading agent signals**: `curl http://localhost:6468/trading-agent/signals` or invoke the `price_refresh` Lambda
- **Run trend watch for an owner** (weekly review list of held positions whose trend has newly turned down,
  shown in the "Trend watch" panel on the Trading page): `curl -X POST http://localhost:6468/trend-watch/<owner>/run`,
  then `curl http://localhost:6468/trend-watch/<owner>/latest`. On AWS the `TrendWatchLambda` runs it every Saturday.
  Thresholds live under `trend_watch:` in `config.yaml`. With `mcp_server_url` set, flagged holdings are investigated
  by the configured chat model (Ollama locally) using read-only tools; without it, verdicts come from the benchmark
  comparison alone. It is a review list, not trade instructions.
- **Try Plot mode**: open **Plot Mode** from the Dashboard menu (or go to
  `/plot`). It is a garden-themed view of the same portfolio and never places
  a trade. Its **Guide** link explains every garden term and the real figure
  behind it (`/metrics-explained#plot-guide`).
- **Deploy to AWS**:
  1. `cd frontend && npm run build`
  2. `npm ci`
  3. `cd cdk && DEPLOY_BACKEND=false npx cdk deploy StaticSiteStack`
  4. To include the backend: `DEPLOY_BACKEND=true npx cdk deploy BackendLambdaStack StaticSiteStack`

## Holding several ISAs

An owner can have any number of cash ISAs and stocks and shares ISAs. Use
**Account management** (`/accounts`, in the Settings menu) to add one: choose
**ISA**, pick the kind and optionally give it a name, or call the API:

```bash
curl -X POST http://localhost:6468/accounts -H "Content-Type: application/json" \
  -d '{"owner": "alex", "account_type": "isa", "isa_kind": "cash", "display_name": "Rainy day"}'
```

The response's `account` is the new account's id. The first ISA is `isa`;
further ones are `isa-2`, `isa-3`, and so on. The id names the account's files
(`accounts/<owner>/isa-2.json` and `isa-2_transactions.json`) and is what
`POST /transactions` takes as `account`. All of an owner's ISAs share one annual
allowance; mark money moved between them as a transfer (`kind`
`isa_transfer_in`) so it is not counted twice. A request without `isa_kind` for
an account that already exists is rejected with 409. Account files written
before this need no changes.

To name an account that already exists, or say which kind an older ISA is, use
**Edit account** on the owner's portfolio, or call the API:

```bash
curl -X PATCH http://localhost:6468/accounts/alex/isa -H "Content-Type: application/json" \
  -d '{"isa_kind": "stocks_and_shares", "display_name": "Old broker ISA"}'
```

Only those two fields of `accounts/<owner>/<id>.json` change; the id, holdings
and ledger stay as they are. An omitted field is left alone, a blank
`display_name` removes the name (an ISA with a kind gets the default name
instead), a name another account uses is rejected with 422 and `isa_kind` on an
account that is not an ISA with 400. A cash ISA cannot become
`stocks_and_shares` (400): its ledger takes cash movements only, so the kind
select shows `cash` alone.

## Cash-only cash ISAs

A cash ISA accepts cash movements only (deposits, withdrawals, interest and
fees). Posting a `BUY`, `SELL` or `DIVIDEND` transaction, or a non-cash manual
holding, to an account whose `isa_kind` is `cash` is rejected with 400, and the
SPA's transaction editor offers no trade or dividend entry for those accounts.
CSV and Moneyhub imports skip such rows and report them, a holdings CSV with
investments is refused, and an ISA that holds or has traded investments cannot be
marked `cash`.

## Account management

`/accounts` lists household users, each user's accounts, and each account's
transactions. It is the only place the app creates accounts.

- **Users** — `POST /owners` adds one (its `person.json` records the name and
  email that admit the identity at login); `DELETE /owners/{owner}` removes one
  and is refused with 409 while that owner still holds accounts or transactions.
- **Accounts** — add, rename and remove. `DELETE /accounts/{owner}/{account}`
  is refused with 409 while the ledger still has transactions; `force=true`
  deletes those transactions with the account.
- **Closing an account** — `POST /accounts/{owner}/{account}/close` (optional
  `closed_date`, default today) and `/reopen`. Closing keeps the file, ledger
  and history; the account is hidden from lists and pickers, and can be shown
  again on this page. It still counts in past performance, transactions and the
  ISA allowance. A date before the account's last transaction is refused (400). Only an empty account can be closed (409 otherwise), so closing
  never changes a total, and no interest is generated on a closed account.
- **Balance check** — `POST /accounts/{owner}/{account}/balance-check`
  (optional `checked_date`, default today) stores `balance_checked` on the
  account, from "Balance checked today" in the Dashboard's Data as of table. It
  clears that account's out-of-date and never-reconciled flags, the former
  until the date is older than `data_stale_after_days`.
- **Transactions** — add, edit and delete cash rows on any account; trades can
  be added, edited and deleted on accounts that are not cash ISAs.
- **Providers** — the bank, platform or pension company holding an account. The
  add and edit forms offer the existing ones or take a new name (`provider` on
  `POST /accounts` and `PATCH /accounts/{owner}/{account}`; blank removes it).
  One list is shared by all users, in `accounts/providers.json`
  (`writable-accounts/providers.json` in S3), and accounts refer to it by
  `provider_id`, so a rename applies everywhere. Managing the list
  (`POST`/`PATCH`/`DELETE /account-providers`) is for the deployment admin. A
  provider may have an `http`/`https` website, which its name then links to.
  Removing one that any account uses is refused with 409. Accounts without a
  provider, including those naming one in their display name, are unchanged.

## Account currency

An account is held in GBP (the default, and what a file with no `currency`
means), USD or EUR, chosen on the add and edit forms or as `currency` on
`POST /accounts` and `PATCH /accounts/{owner}/{account}`. An ISA must be GBP,
because UK ISA rules require its cash to be in sterling
([ISA Regulations 1998 reg. 6(4)](https://www.legislation.gov.uk/uksi/1998/1870/regulation/6)).
The currency can only be changed while the account has no holdings and no
transactions (409 otherwise): nothing converts existing amounts.

The ledger records pounds only, so a USD or EUR account does not take
transactions yet. Its cash balance is set on the account instead:

```bash
curl -X PATCH http://localhost:6468/accounts/alex/sipp -H "Content-Type: application/json"   -d '{"currency": "USD", "cash_balance": 1000}'
```

It is stored as a `CASH.USD` or `CASH.EUR` holding and converted to GBP in
totals at the cached FX rate; with no cached rate an approximate constant is
used and marked as such, and with neither the balance is left unvalued. Adding
or moving a transaction onto such an account, CSV and holdings imports, manual
holdings and cost-basis entries are refused, and interest generation is skipped
(`skip_reason: non_sterling_account`).

## Account interest

An account can carry its own annual rate and the day of the month interest is
booked, as two more fields of `accounts/<owner>/<id>.json`:

```bash
curl -X PATCH http://localhost:6468/accounts/alex/isa -H "Content-Type: application/json" \
  -d '{"interest_rate": 4.25, "interest_day": 5}'
```

Both are optional and independent: an omitted field keeps its stored value, and
`null` clears it. The rate is a percentage above 0 and at most 25; the day is a
whole day from 1 to 28, so every month has it. Accounts without them behave
exactly as before.

Interest is then generated for a period, either from **Generate interest** on
the account form or:

```bash
curl -X POST http://localhost:6468/accounts/alex/isa/interest/generate \
  -H "Content-Type: application/json" -d '{"date": "2026-12-05", "rate": 4.25}'
```

The booking is simple interest on the account's cash balance over a 365-day year
(`balance x rate x days / 365`), and it is written as an ordinary `INTEREST`
cash row, so it counts as income everywhere statement interest does. The row
also carries `generated_interest: true` with the rate and period it came from,
which is what marks it as generated in the ledger. Those fields are set only by
the generator: `POST /transactions` and `PUT /transactions/{id}` reject them, so
a manual entry cannot claim to be generated and an edit cannot strip the mark.

Booking is once per account and period. A second call reports
`already_booked`; a period your statement interest already covers is `skipped`
with `skip_reason: interest_already_recorded`; a period with no cash earns
`no_cash_balance`. The balance comes from the account's transactions: a
`CASH.GBP` holding that no transaction accounts for is `skipped` with
`cash_not_in_ledger` (record the opening deposit first). `dry_run: true` returns the amount without writing it. The
**interest-generator** bot runs this daily for every account whose chosen day is
today. An account with a rate but no chosen day is never booked by the bot; use
**Generate interest**, which books the calendar month to date.

## Filtering group instrument holdings

The group instruments endpoint aggregates holdings across the members of a
portfolio group:

```bash
curl http://localhost:6468/portfolio-group/all/instruments
```

Use optional `owner` and `account_type` query parameters to narrow the
aggregation to specific accounts. `account_type` matches one account id exactly,
so `ISA` does not include `isa-2`. Repeat a parameter to match multiple values:

```bash
curl "http://localhost:6468/portfolio-group/all/instruments?owner=alex&account_type=ISA&account_type=SIPP"
```

The response continues to include the standard grouping metadata while limiting
the holdings considered by the request.
