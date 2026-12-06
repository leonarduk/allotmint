# Property valuation history (#11812)

Houses and mortgages (`property.json`, see `backend/common/property.py`) keep a
**manual** history of dated figures. Automatic estimates are out of scope (#11813).

## Data

- `Property.valuations`: `[{date, value_gbp}]`, oldest first. `value_gbp`/`value_date` are always the latest entry.
- `Mortgage.balances`: `[{date, balance_gbp}]`, oldest first. `balance_gbp`/`balance_date` are the latest.
- The purchase price/date seed the earliest valuation when present (a value recorded on the same date wins).
- Files written before this feature load unchanged and gain history lazily: it is built when read and stored on the next save.

## API

| Route | Purpose |
|---|---|
| `POST /property/{id}/valuations` `{date, value_gbp}` | Append a value, or replace the one on that date. |
| `POST /property/{id}/mortgages/{mortgage_id}/balances` `{date, balance_gbp}` | Same for a mortgage balance. |
| `PUT /property/{id}` | Full edit; stored history is kept (merged by date, mortgages matched by id), so an edit never drops earlier entries. |
| `GET /property/history?owner=...` | Step series `[{date, value_gbp, mortgage_gbp, net_gbp}]` for the owners. |

Writes keep the existing conditional-write behaviour (retry on a concurrent change, never overwrite an unreadable file).

## Series rule

For each date where any value or balance changes, a property counts at its most
recent valuation on or before that date (nothing before its first), weighted by
the owners' share, less each mortgage's most recent balance on or before it,
weighted by liability share. No interpolation.

## UI

- Accounts page, Property card: **Update value** / **Update balance**, a step sparkline and an expandable history list.
- Group page: with "Include property" on, a worth-over-time view appears; the headline total still uses the latest values. With the toggle off nothing is fetched.
