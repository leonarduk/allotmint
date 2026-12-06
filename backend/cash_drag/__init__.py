"""Cash-drag and rate monitor (#11671).

Compares each account's idle cash and recorded interest rate with a
hand-maintained, cited and dated rate list, within what the account's wrapper
allows. Information and arithmetic only: nothing here recommends a product or
writes to a ledger or account. See ``docs/cash-drag.md``.
"""
