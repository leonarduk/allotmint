# Bots digest (#10485)

One ranked daily, weekly or monthly summary of what every bot found that needs the
owner. It replaces one alert per bot.

## Contract for bots: `digest_items`

A registered bot (`backend/bots/registry.py`, #10477) reports digest items in
its run report: `RunResult(report={"digest_items": [...], ...})`. The runner
stores the report with the run record, and the digest only ever restates these
items. The model lives in `backend/bots/digest_models.py` (`DigestItem`):

| Field | Meaning |
|---|---|
| `id` | Unique within the run |
| `bot` | Bot id (the composer overwrites it with the id of the bot whose run reported the item) |
| `owner` | Owner the item is about; `null` for a system-wide item (admins only) |
| `severity` | `high` / `medium` / `low` / `info` |
| `title`, `summary` | The bot's own factual wording. No advice. |
| `link` | App-relative (`/...`) or `https://` link to the report or action; anything else is dropped |
| `action_required` | `true` when the owner has to do something |
| `created` | ISO timestamp (naive timestamps are treated as UTC) |
| `dedupe_key` | Stable id for "the same finding" across runs: drives new / still open / resolved |

`RegistryRunRecordSource` (`backend/bots/run_records.py`) lists the registry's
bots and reads each bot's latest *finished* run (a run still `running` is
skipped) from the registry's run store. A malformed item is skipped with a
warning. A run with `status: "failed"` becomes a high-severity item on its own:
system-wide for a system bot; for an owner-scoped bot it belongs to the owner
the run was for (the run record's `owner`), or to every owner for a run over
all owners.

Build items with `digest_item()` in `backend/bots/run_records.py`. It fills in
`id` and `dedupe_key` (`<bot>:<key>`, or `<bot>:<owner>:<key>` for an
owner-scoped item) and rounds `created` to whole seconds.

### What each bot reports (#10502)

| Bot | Items |
|---|---|
| `price-refresh` | System: tickers with no price (medium) |
| `dividend-refresh` | System: no accounts with holdings found (medium) |
| `pension-report` | System: reports not sent, counts only (high when none sent, else medium) |
| `trading-agent` | System: one low item per BUY/SELL signal, restating the alert |
| `data-steward` | System: issues with a fix available (medium) |
| `trend-watch` | Per owner: holdings to review (medium); the owner's check failed (high) |
| `cash-deployment` | Per owner: tranches overdue (high) and due now (medium); the owner's check failed (high) |
| `cash-drag` | Per owner: accounts with idle cash (medium); the owner's check failed (high). System: rate list entries out of date (medium), rate data unreadable (high), bonus rates ending or ended (low) |
| `decision-journal` | Per owner: trades not yet logged (low); reviews ready (info) |

Every bot also gets the failed-run item above. Owner-scoped items name the
owner in the stored run report, so the Bots page API (`backend/routes/bots.py`)
serves each owner's items only to callers with access to that owner, as the
digest does.

## Composer

`backend/bots/digest.py` is deterministic. It ranks by severity, then
`action_required`, then age (oldest first), and caps the number of items per
bot (the count of dropped items is shown). It compares items by `dedupe_key`
with the previous stored digest to label them **new** or **still open**.
Previously open items that are gone appear once as **resolved**. A bot with no
run is listed as "not run yet". An optional opener function (e.g. an LLM) is
used only when every number in its text comes from the items. Otherwise the
plain opener is used.

## Storage, settings and delivery

| Env var | Default | Holds |
|---|---|---|
| `BOTS_STORAGE_URI` | `file://<repo>/data/bots` | The registry's base; run records are read from it, and the defaults below sit under it |
| `BOTS_DIGESTS_URI` | `<BOTS_STORAGE_URI>/digests` | `<owner>/<date>.json`, `latest.json`, `index.json`, `alerted.json` |
| `BOTS_DIGEST_SETTINGS_URI` | `<BOTS_STORAGE_URI>/digest_settings.json` | Per-owner settings, keyed by owner |
| `BOTS_DIGEST_OWNERS` | all owners | Comma-separated owners for the Lambda |
| `BOTS_DIGEST_FROM` | `no-reply@allotmint.com` | SES sender |

Per-owner settings (`backend/bots/digest_settings.py`) and their defaults. They
belong to the owner, not to a bot, so they are not in the registry's admin-only
`PUT /bots/{id}/settings`: the owner edits them on the Bots page or through
`PUT /bots/digest/{owner}/settings` (#10502).

- `period`: `weekly`. Can be `daily` or `monthly` (#11864).
- `send_weekday`: `0` (Monday), for `weekly`; `send_day`: `1` (1-28), for `monthly`. The digest is due from that day and is sent **once per period** (date, ISO week or month): a run later in the same week or month catches up a missed day, and a restart or second invocation never sends it twice. The period is recorded (`last_sent.json`) only after delivery, so a failed send is retried on the next run. A dry run records nothing.
- `email_enabled`: `true`.
- `telegram_enabled`: `false`.
- `include_balances`: `false`. Amounts with a currency marker (`£5,000`, `5,000 GBP`, `GBP 5,000`, and the same for $/€/USD/EUR/GBX) are hidden in email and Telegram unless this is `true`. Bare numbers are kept, because counts, dates and percentages are what most items say ("3 holdings flagged"). So bots must write money with a currency marker.
- `send_when_empty`: `false`.
- `per_bot_cap`: `5`.
- `alert_immediately_for`: `{}`, e.g. `{"allowance-guardian": ["high"]}`. Matching items alert straight away through the trading-agent transports (`send_trade_alert`), once per open `dedupe_key`, and still appear in the digest.

`backend/lambda_api/bots_digest.py` runs daily. It always sends immediate
alerts. Once the owner's digest is due (or with `{"force": true}`) it also saves
and delivers the digest.

## Reminder digest: delivery and running it locally (#11864)

The email is a short reminder: an "Open AllotMint" link (`BOTS_DIGEST_APP_URL`),
then the ranked items with severity and a deep link each, or "nothing needs you"
when empty (set `send_when_empty` to be reminded anyway). It contains no amounts
unless `include_balances` is on, and no advice. Highlights come only from the
other bots' `digest_items` (data quality, allowances, trading rules, failed
refreshes, reconciliation, ...); to add a signal, make its bot report an item.

| Env var | Default | Meaning |
|---|---|---|
| `BOTS_DIGEST_EMAIL_TRANSPORT` | `ses` | `ses`, `smtp` or `dry-run` (an unknown value is treated as `dry-run`) |
| `BOTS_DIGEST_APP_URL` | unset | Base URL for the login link and relative item links, e.g. `https://allotmint.example.invalid` |
| `BOTS_DIGEST_RECIPIENT` | the owner's email | Recipient override; pair with `BOTS_DIGEST_OWNERS` for a single-user install |
| `BOTS_DIGEST_FROM` | `no-reply@allotmint.com` | Sender |
| `BOTS_DIGEST_SMTP_HOST` / `_PORT` / `_USER` / `_PASSWORD` / `_STARTTLS` | - / `587` / - / - / `true` | SMTP server (smtp transport); keep these in your environment or secrets store, never in the repo |
| `BOTS_DIGEST_DRY_RUN_DIR` | temp folder | Where `dry-run` writes `digest-<timestamp>.html` |
| `BOTS_DIGEST_SEND_HOUR` | `7` | UTC hour the `bots-digest` bot fires |

**Try it without sending:** set `BOTS_DIGEST_EMAIL_TRANSPORT=dry-run`, then run
the `bots-digest` bot from the Bots page (Run now). The rendered email is written
to the dry-run folder and nothing is sent.

**Turn it on locally:** the `bots-digest` bot is registered like the others, so
its last run and next run show on the Bots page, but it is not in the default
local schedule. Add it explicitly in the config:

```yaml
local_bot_schedule: [price-refresh, dividend-refresh, bots-digest]
```

set the transport variables above (for SMTP, your provider's host and
credentials) and `BOTS_DIGEST_APP_URL`, and choose each owner's period on the
Bots page. If the server was off at the send time, the missed run is caught up on
the next start. On AWS the existing daily `BotsDigestLambda` is the scheduler and
SES is the default transport; SMTP secrets and `BOTS_DIGEST_APP_URL` are not yet
wired into CDK (follow-up).

The bot's run record holds counts only (owners, emails sent, failures, transport),
never addresses, items or amounts.

## API

- `GET /bots/digest/{owner}/latest`: the latest stored digest, or 404 if there is none yet.
- `GET /bots/digest/{owner}/history?limit=8`: stored digests, newest first.
- `GET /bots/digest/{owner}/preview`: the digest as it would be composed now. Nothing is saved or sent.
- `GET /bots/digest/{owner}/settings`: the owner's settings (the defaults until any are saved).
- `PUT /bots/digest/{owner}/settings`: saves the given fields merged over the current ones. Unknown fields, unregistered bot ids in `alert_immediately_for` and out-of-range values are a 422 and nothing is saved. Other owners' settings are untouched.

All of them check owner access; the settings routes need no admin. System-wide items are returned to admins only.

## Bots page

The Bots page (`frontend/src/pages/Bots.tsx`) shows the digest at the top
(`frontend/src/components/BotsDigest.tsx`): the latest stored digest, a
"Preview now" button and the history. It opens on the selected owner (the
signed-in user's own owner by default) and has an owner picker when the caller
can see more than one. A collapsed "Digest settings" panel
(`frontend/src/components/BotsDigestSettings.tsx`) edits that owner's settings,
including which severities of each bot alert straight away.
