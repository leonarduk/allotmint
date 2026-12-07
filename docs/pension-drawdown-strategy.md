# Pension Forecast: drawdown strategy

The cashflow on the Pension Forecast page can model how a household takes tax-free
cash and the order it spends from pensions and savings. It is arithmetic on the
inputs you give it, not tax or investment advice. Settings live in the **How you
take your pension** card and are saved with the forecast settings (`drawdown` in
`pension_forecast`, see `backend/common/pension_settings.py`). They belong to the
household: with a partner, the same values are saved on both people.

| Setting | Values | Default |
|---|---|---|
| `tax_free_cash` | `with_withdrawals`, `staged` | `with_withdrawals` |
| `tax_free_years` | 1 to 30 (staged only) | 1 |
| `order` | `savings_first`, `allowance_first`, `basic_rate_first` | `savings_first` |
| `basic_rate_limit` | taxable pounds a year, per person | 50,270 |
| `band_surplus` | `needed`, `save` (`basic_rate_first` only) | `needed` |
| `personal_allowance` | pounds a year | 12,570 |
| `lump_sum_allowance` | pounds, total per person | 268,275 |

With nothing chosen the cashflow is exactly what it was before these settings.

## Tax-free cash

- **`with_withdrawals`** (default): 25% of every withdrawal from your own pot is tax-free
  until the lump sum allowance is used. The rest is taxed as income.
- **`staged`**: when a pot can first be drawn (retired and past the pension access age),
  tax-free cash is set at 25% of the pot's value then, capped at what is left of the lump
  sum allowance, and paid in `tax_free_years` equal yearly instalments. The instalment is
  paid whether or not spending needs it; any surplus goes to the savings balance. Every
  other withdrawal from that pot is fully taxable. One year is a single lump sum.

Simplifications: the instalment total is fixed when the first one is due (later growth is
not tax-free cash); tax-free cash already taken before the forecast is not known; a pot
passed to a surviving partner follows the existing inheritance rule (tax-free if the
owner's plan ended before age 75), not these settings.

## Withdrawal order

- **`savings_first`** (default): savings pay the spending shortfall first, then pension pots.
- **`allowance_first`**: before savings are touched each person draws their pot up to the
  personal allowance not already used by taxable income that year (State Pension, defined
  benefit pensions, earlier taxable draws), so that income is taxed at 0%. Savings then pay
  the rest of the shortfall, and the pension covers anything left once savings run out
  (taxed as income above the allowance).

- **`basic_rate_first`**: from the year a person can access their pension, their pot is
  drawn before savings until their taxable income reaches `basic_rate_limit`. State Pension,
  defined benefit income and any pay count against the limit first. Tax is 20% above the
  personal allowance, and spending is met from income after tax. Savings pay only what is
  left, and more pension (above the limit, at higher rates) is drawn once savings run out.
  Before the access age savings are used as in `savings_first`.
  - `band_surplus: needed` (default): draw only what spending needs. Both people's unused
    personal allowances are used first; the taxed remainder is shared by pot size.
  - `band_surplus: save`: always fill each person's band. The surplus after tax shows as the
    year's net and joins the savings balance; ISA pay-in limits are not applied.

  The limit is on taxable income, so while 25% of each draw is tax-free the withdrawal is
  larger than the room: £50,270 of taxable income is about £67,000 withdrawn.

The allowance draw is capped at the year's spending need, so pension is never taken just to
fill the allowance. Where 25% of each draw is tax-free the withdrawal is grossed up so its
taxable part fills the room (a withdrawal of £16,760 puts £12,570 in tax).

The personal allowance setting also drives the estimated income tax on pension income. It
does not change tax on salary, which uses the standard allowance, and the taper above
£100,000 of income still applies. Tax is the existing model: basic, higher and additional
rates at 2026/27 England, Wales and Northern Ireland bands.

Both together: each year's staged instalment is taken first (its total is 25% of the whole
pot when the first instalment is due, before any allowance draw), then the allowance is
filled with taxable withdrawals, then savings pay the rest. The tax-free and allowance
and basic-rate figures are per person.

## Annuity (optional, per person)

Off unless added. Saved on that person as `annuity` in `pension_forecast`; the amount comes
from your own quote, and the app holds no annuity rates.

| Field | Meaning |
|---|---|
| `price_gbp` | Purchase price, from that person's pension pot |
| `annual_income_gbp` | Paid a year for that price |
| `start_age` | 55 to 100: bought and first paid |
| `increase` | `none`, `fixed` (with `increase_pct`, 0 to 20) or `inflation` |
| `tax_free_cash_gbp` | Optional tax-free cash to take at the same time |

The summary shows the implied rate, which is just amount divided by price.

- **When**: the first year the person is `start_age` or older, retired and past the pension
  access age. A start age already passed means this year. The year pays a full year (the
  current calendar year only the part still to come).
- **Tax-free cash first**: with `with_withdrawals`, the price brings its own 25% (a third of
  the price) as cash, within the lump sum allowance. With `staged`, instalments carry on and
  the unpaid ones are kept back from the purchase.
- **Chosen tax-free amount**: replaces the automatic figure, limited to 25% of the pot and the
  allowance left (staged: limited to the instalments still to come, which shrink to match).
  Cash above a third of the price leaves three times the excess in the pot, drawn first and
  wholly taxable. Entering less gives up the difference on the amount annuitised.
- **Pot too small**: the price is cut to what is left and the yearly amount in proportion; the
  page says so. With nothing to buy with, it says it was not bought.
- **Tax**: annuity income is taxable and uses the personal allowance and basic-rate limit
  before any further pension draw.
- **Price basis**: price, amount and cash are taken as today's money at the purchase date. From
  then, a level annuity is divided by `(1 + inflation)` each year, a fixed one multiplied by
  `(1 + increase) / (1 + inflation)`, and an inflation-linked one stays flat. In a nominal
  forecast (inflation 0) a level one is flat.
- **Death**: paid until the plan-until age, then stops. No survivor's pension, guarantee
  period or value protection, and nothing returns to the pot.
- **Not covered**: the headline summary and retirement-age figures for one person come from
  the pot alone (the page says so and hides the on-track banner). The pension report,
  readiness projection and MCP household plan do not model it (the MCP plan adds a note).

It shows in the summary, the table and chart tooltip, the year-by-year CSV
(`annuity_income`, `annuity_purchase`, only when a plan has one) and the year CSV.

## Price basis

Everything uses the forecast's basis (today's money when inflation is above 0, see
`docs/pension-forecast-basis.md`). The allowances are held flat in that basis, i.e. assumed
to rise with inflation like the existing tax bands.

## Where it shows

- Table: **Pension withdrawn tax-free**, **Pension withdrawn taxable** and **Savings used**
  columns (the first two appear once any pot is drawn).
- Charts: a stacked chart of tax-free withdrawals, taxable withdrawals and savings used, and
  the same figures in the income chart tooltip.
- Year-by-year CSV: `pension_tax_free`, `pension_taxable` (and `savings_used`).
- Year CSV: `DC pot draw - tax-free` and `DC pot draw - taxable` lines, plus summary rows.

The MCP pension tools live in `allotmint-pro` and do not take these settings yet.
