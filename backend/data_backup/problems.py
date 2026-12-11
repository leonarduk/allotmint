"""Why a backup document is not valid, in words that never come from an exception (#12101).

Problem texts reach API responses (the summary, the preview, a refused archive),
so they are built only from the document's own values and the models' own field
names, never from exception text (CodeQL ``py/stack-trace-exposure``). The
exception's own message goes to the log instead, for whoever has to look into it.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Optional

from pydantic import BaseModel, ValidationError

from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

NOT_AN_OBJECT = "expected a JSON object"


def model_problem(model: type[BaseModel], data: Any) -> Optional[str]:
    """``None`` when ``data`` is a valid ``model``, else which field is not valid."""
    try:
        model.model_validate(data)
    except ValidationError as exc:
        return _first_bad_field(model, exc)
    return None


def _first_bad_field(model: type[BaseModel], exc: ValidationError) -> str:
    """The first field ``exc`` complains about, named from ``model`` itself."""
    errors = exc.errors()
    location = errors[0]["loc"] if errors else ()
    first = str(location[0]) if location else ""
    for name, field in model.model_fields.items():
        if first in (name, field.alias):
            return f"{field.alias or name} is missing or not valid"
    return "is not in the expected format"


def parse_problem(parse: Callable[[], Any], what: str) -> Optional[str]:
    """``None`` when ``parse()`` accepts the document, else that it is not a valid ``what``."""
    try:
        parse()
    except (ValueError, TypeError) as exc:  # pydantic's ValidationError is a ValueError
        logger.info("Backup check: not a valid %s: %s", sanitise_log_value(what), sanitise_log_value(exc))
        return f"is not a valid {what}"
    return None


def owner_mismatch(owner: str, stored: Any) -> Optional[str]:
    """``None`` when ``stored`` (a document's ``owner``) is absent or names ``owner``, in any case."""
    if stored is None or (isinstance(stored, str) and stored.strip().casefold() == owner.casefold()):
        return None
    return f"owner is {stored!r}, not {owner!r}"


__all__ = ["NOT_AN_OBJECT", "model_problem", "owner_mismatch", "parse_problem"]
