"""Keep provider credentials out of log lines and exception messages (#11629).

``requests`` puts the full URL, query string included, in its error messages,
and some providers echo the key back in the body of a refusal.
"""

from __future__ import annotations

import re
from contextlib import contextmanager
from typing import Iterator, Optional

import requests

REDACTED = "***"
# Shorter values are not credentials, and replacing them would garble messages.
_MIN_SECRET_CHARS = 4
# Catches a key by its parameter name, e.g. when the URL holds it percent-encoded.
_KEY_PARAM_RE = re.compile(r"(\bapi_?key=)[^&\s'\")]+", re.IGNORECASE)


def redact_secrets(value: object, *secrets: Optional[str]) -> str:
    """``str(value)`` with each of ``secrets`` and any API key query parameter masked."""
    text = str(value)
    for secret in secrets:
        if secret and len(secret) >= _MIN_SECRET_CHARS:
            text = text.replace(secret, REDACTED)
    return _KEY_PARAM_RE.sub(rf"\g<1>{REDACTED}", text)


@contextmanager
def redacted_request_errors(*secrets: Optional[str]) -> Iterator[None]:
    """Re-raise a ``requests`` error from the block with ``secrets`` masked in its message.

    The type and ``response`` are kept; the original is dropped from the
    traceback. Wrap only the request and ``raise_for_status``: the JSON decode
    error of ``requests`` cannot be rebuilt this way.
    """
    try:
        yield
    except requests.RequestException as exc:
        raise type(exc)(redact_secrets(exc, *secrets), response=exc.response) from None
