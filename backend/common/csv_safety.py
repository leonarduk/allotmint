"""Keep text written to a CSV from being run as a spreadsheet formula."""

from __future__ import annotations

# A spreadsheet treats text starting with one of these as a formula.
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def is_number(value: str) -> bool:
    try:
        float(value)
    except ValueError:
        return False
    return True


def _needs_quote(value: str) -> bool:
    """Whether ``value``, behind any apostrophes it already has, would read as a formula."""
    return value.lstrip("'").startswith(FORMULA_PREFIXES) and not is_number(value)


def escape_cell(value: str) -> str:
    """``value`` with a leading apostrophe where needed; :func:`unescape_cell` undoes it exactly."""
    return "'" + value if _needs_quote(value) else value


def unescape_cell(value: str) -> str:
    return value[1:] if value.startswith("'") and _needs_quote(value[1:]) else value
