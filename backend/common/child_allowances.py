"""Junior ISA / child pension limits for owners under 18 (#11695).

The allowance engine (``allotmint_pro.allowances``) only knows the adult
figures. For an owner who is a child, the adult ISA and pension limits would
show headroom that does not exist, so ``/tax/allowances`` swaps in the child
limits below and labels them with their source.

The figures and their source links live in ``backend/common/tax_rules.py``.
Sources (checked 2026-12):
- Junior ISA: GOV.UK "Junior Individual Savings Accounts (ISA)" -
  https://www.gov.uk/junior-individual-savings-accounts/overview - £9,000
  total across all of a child's Junior ISAs per tax year.
- Child pension: Finance Act 2004 s.190 "basic amount" -
  https://www.legislation.gov.uk/ukpga/2004/12/section/190 - tax relief on
  contributions for someone with no relevant UK earnings (including a child)
  is capped at £3,600 gross a year (£2,880 paid in, £720 relief at source).

Information only; not advice. Figures are not indexed, so they apply to every
tax year here; revisit if the government changes them.
"""

from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Mapping

from backend.common.tax_rules import CURRENT_RULES as _RULES

logger = logging.getLogger(__name__)

JUNIOR_ISA_LIMIT_GBP = float(_RULES.junior_isa_limit_gbp.value)
CHILD_PENSION_LIMIT_GBP = float(_RULES.child_pension_limit_gbp.value)
ADULT_AGE = 18

JUNIOR_ISA_SOURCE = _RULES.junior_isa_limit_gbp.source
CHILD_PENSION_SOURCE = _RULES.child_pension_limit_gbp.source

# allowance key (case-insensitive) -> (child limit, source URL)
_CHILD_LIMITS: dict[str, tuple[float, str]] = {
    "isa": (JUNIOR_ISA_LIMIT_GBP, JUNIOR_ISA_SOURCE),
    "pension": (CHILD_PENSION_LIMIT_GBP, CHILD_PENSION_SOURCE),
}


def _tax_year_start_date(tax_year: Any) -> dt.date | None:
    """6 April starting ``tax_year`` (``"2026-2027"`` or ``2026``); ``None`` if unparsable."""
    head = str(tax_year).partition("-")[0]
    if head.isdigit() and len(head) == 4:
        return dt.date(int(head), 4, 6)
    return None


def is_child(dob: str | None, tax_year: Any) -> bool:
    """True when the owner is under 18 on the first day of ``tax_year``.

    "Under 18 at the start" means a child who turns 18 part-way through the year
    still gets the junior limits for that whole year (the stricter, lower cap),
    never the adult ones. A missing or malformed ``dob`` or an unparsable
    ``tax_year`` fails closed to adult limits (deterministic, logged).
    """
    if not dob:
        return False
    try:
        born = dt.date.fromisoformat(dob)
    except ValueError:
        logger.warning("Ignoring unparsable dob when choosing allowance limits")
        return False
    start = _tax_year_start_date(tax_year)
    if start is None:
        logger.warning("Ignoring unparsable tax year when choosing allowance limits")
        return False
    age = start.year - born.year - ((start.month, start.day) < (born.month, born.day))
    return age < ADULT_AGE


def is_child_today(dob: str | None, today: dt.date | None = None) -> bool:
    """:func:`is_child` for the tax year ``today`` falls in, so every screen agrees on who is a child."""
    today = today or dt.date.today()
    start_year = today.year if (today.month, today.day) >= (4, 6) else today.year - 1
    return is_child(dob, start_year)


def apply_child_limits(allowances: Mapping[str, Any], dob: str | None, tax_year: Any) -> dict[str, Any]:
    """Return ``allowances`` with child limits substituted when the owner is a child.

    Adult results are returned unchanged (as a copy). For a child, ISA and
    pension entries get the junior limit, a recomputed ``remaining``, and
    ``child_limit: True`` plus ``limit_source`` so the UI can cite the rule.
    """
    # Non-mapping entries are passed through untouched.
    result = {key: dict(info) if isinstance(info, Mapping) else info for key, info in allowances.items()}
    if not is_child(dob, tax_year):
        return result
    for key, info in result.items():
        rule = _CHILD_LIMITS.get(str(key).lower())
        if rule is None or not isinstance(info, dict):
            continue
        limit, source = rule
        used = float(info.get("used", 0.0))
        info["limit"] = limit
        info["remaining"] = round(max(0.0, limit - used), 2)
        info["child_limit"] = True
        info["limit_source"] = source
        info.pop("limit_assumed", None)
    return result
