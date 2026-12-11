# Pension forecast: price basis

Every figure on the Pension Forecast page, its CSV downloads, the scheduled
pension report and the retirement readiness projection is stated on one basis.

- **Inflation above zero (the page uses `DEFAULT_INFLATION_PCT`, 2%)**: *today's
  money*. Nominal growth is deflated, and inputs that are already in today's
  money (State Pension, defined benefit income, spending, salary, contributions,
  lump sums) are held constant rather than inflated.
- **Inflation of zero**: every figure is nominal and nothing is deflated.

`forecast_pension()` returns `price_basis` (`"today"` or `"nominal"`) next to
`inflation_pct`; the CSV downloads carry a `price_basis` column / row.

| Figure | Basis |
|---|---|
| `projected_pot_gbp`, `pot_path`, DC drawdown, `earliest_retirement_age` | today's money (`projected_pot_nominal_gbp` keeps the undeflated pot) |
| Contributions | today's money, rising with inflation (flat nominal at 0%) |
| State Pension, defined benefit pensions | today's money, assumed to rise with inflation |
| Salary, spending, lump sums | today's money; real pay rises not modelled |
| Mortgage balance | recorded nominal balance, deflated to today's money |
| ISA/savings balance | today's money, zero real return by default. A chosen `savings_growth_pct` is a rate before inflation (deflated like pot growth), applied after each year's money in and out; a balance below zero does not grow. Like the investment growth rate, the selected owner's saved choice applies to a combined plan and the partner's own is ignored |
