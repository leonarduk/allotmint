"""Interest an account earns on its own cash, and its generated transactions (#11617).

* :mod:`backend.interest.accrual` -- the pure rules: an account's rate/day
  settings, the period a booking covers, the amount, and the shape of a
  generated ledger row.
* :mod:`backend.interest.generate` -- books one period against a store, with
  the guards that keep it idempotent and clear of real statement interest.
* :mod:`backend.interest.bot` -- the daily scheduled run over every account
  whose chosen day is today.
"""
