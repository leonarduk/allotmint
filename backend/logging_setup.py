"""Central logging configuration utilities.

This module provides :func:`setup_logging` which configures the root logger
using the path specified in :mod:`backend.config`. It is safe to call multiple
 times; if logging is already configured the function does nothing.
"""

from __future__ import annotations

import logging
import logging.config
import re
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

from pythonjsonlogger.json import JsonFormatter

from backend.config import config


def sanitise_log_value(value: object) -> str:
    """Return a single-line string safe for plain-text logs.

    Strips ``\\r`` and ``\\n`` so an attacker cannot inject fake log lines
    via CWE-117 (log injection).
    """
    return str(value).replace("\r", "").replace("\n", "")


# A secret-ish key: the keyword must not be followed by more letters, so ``tokenizer``,
# ``secretary`` and ``passwordless`` are left alone while ``access_token``, ``db_password``,
# ``secret_key`` and ``authorization_code`` (a single-use OAuth credential) are masked.
_SECRET_KEY = r"[a-z0-9_]*(?:token|secret|password|passwd|api[_-]?key|authorization)(?![a-z])[a-z0-9_]*"
_AUTH_SCHEME = r"(?:bearer|basic)\s+"
# Three shapes, tried in this order. Only the first two have a safe end for the value
# (a credential after an auth scheme or in a URL query has no spaces); a generic unquoted
# ``key=value`` can be a secret containing spaces, so it fails closed up to the next
# ``,`` ``;`` quote ``}`` or end of line.
_SECRET = re.compile(
    r"(?i)(?:"
    rf"(?P<scheme>\b{_AUTH_SCHEME})(?P<scheme_value>[^\s,;'\"}}]+)"
    rf"|(?P<query>(?<=[?&]){_SECRET_KEY}\s*=\s*)(?P<query_value>[^\s&#,;'\"}}]+)"
    rf"|(?P<kv>\b{_SECRET_KEY}['\"]?\s*[=:](?!\s*['\"]?{_AUTH_SCHEME})\s*['\"]?)"
    r"(?P<kv_value>(?<=\")[^\"]*|(?<=')[^']*|[^,;'\"}]+)"
    r")"
)
SECRET_MASK = "***"


def _mask_secret(match: "re.Match[str]") -> str:
    return f"{match.group('scheme') or match.group('query') or match.group('kv')}{SECRET_MASK}"


def mask_secrets(value: str) -> str:
    """Return ``value`` as one log-safe line with credentials masked as ``***``.

    Applies, in order: :func:`backend.utils.telegram_utils.redact_token` (the
    configured Telegram token), :func:`sanitise_log_value` (single line), then
    generic credential masking, which keeps the key and masks the value of:

    - an auth scheme: ``Bearer abc`` / ``Basic abc`` -> ``Bearer ***``;
    - a URL query parameter: ``?access_token=abc&b=2`` -> ``?access_token=***&b=2``;
    - a ``key=value`` / ``key: value`` / JSON ``"key": "value"`` pair whose key
      contains ``token``, ``secret``, ``password``, ``passwd``, ``api_key`` /
      ``api-key`` / ``apikey`` or ``authorization`` as a whole word part
      (``access_token``, ``aws_secret_access_key``, ``authorization_code``).

    Words that merely start with a keyword (``tokenizer=``, ``secretary=``,
    ``passwordless=``) and prose without a separator ("token bucket exhausted",
    "authorization header missing") are left alone. A quoted value is masked
    up to its closing quote; an unquoted ``key=value`` value may contain
    spaces, so it fails closed and is masked up to the next ``,`` ``;`` quote
    ``}`` or the end of the line. Idempotent: already-masked text is
    returned unchanged.
    """
    # Imported here: backend.utils.telegram_utils imports this module.
    from backend.utils.telegram_utils import redact_token

    return _SECRET.sub(_mask_secret, sanitise_log_value(redact_token(str(value))))


def sanitise_exception_traceback(exc: BaseException) -> str:
    """Return ``exc`` and its traceback as one log-safe line."""
    return sanitise_log_value("".join(traceback.format_exception(type(exc), exc, exc.__traceback__)))


class JSONFormatter(JsonFormatter):
    """JSON formatter emitting ``timestamp``, ``level``, ``logger`` and ``message`` fields."""

    def add_fields(
        self,
        log_record: Dict[str, Any],
        record: logging.LogRecord,
        message_dict: Dict[str, Any],
    ) -> None:
        super().add_fields(log_record, record, message_dict)
        log_record["level"] = log_record.pop("levelname", record.levelname)
        log_record["logger"] = log_record.pop("name", record.name)
        log_record["timestamp"] = datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat()


def _switch_console_handler_to_json(root_logger: logging.Logger) -> None:
    """Switch the console handler's formatter to JSON output.

    ``consoleHandler`` is a single instance shared by the root and uvicorn
    loggers (``fileConfig`` builds one handler per ini key and reuses it
    across every logger section that references it), so mutating its
    formatter here switches every logger to JSON at once.
    """
    formatter = JSONFormatter("%(levelname)s %(name)s %(message)s")
    for handler in root_logger.handlers:
        if isinstance(handler, logging.StreamHandler) and not isinstance(handler, logging.FileHandler):
            handler.setFormatter(formatter)


def _attach_redact_token_filter(root_logger: logging.Logger) -> None:
    """Attach ``RedactTokenFilter`` to every handler on the root logger.

    ``logging.config.fileConfig`` (used to load ``backend/logging.ini``) has
    no support for the ini's ``filters=`` handler directive -- that key is a
    ``dictConfig``-only feature -- so the ini's ``filters=redactToken`` lines
    on ``consoleHandler``/``fileHandler``/``telegramHandler`` are silently
    ignored and the Telegram token is never redacted from emitted log output.
    Attach the filter here in code instead, once per handler.
    """
    from backend.utils.telegram_utils import RedactTokenFilter

    for handler in root_logger.handlers:
        if not any(isinstance(f, RedactTokenFilter) for f in handler.filters):
            handler.addFilter(RedactTokenFilter())


def setup_logging() -> None:
    """Configure application logging from configuration file.

    If the root logger already has handlers -- e.g. because uvicorn configured
    logging itself via ``--log-config`` before importing the app -- the
    ``fileConfig`` step is skipped to avoid overriding that configuration.
    The ``LOG_FORMAT=json`` switch still applies in that case, since it acts
    on whichever console handler is already installed.
    """
    root_logger = logging.getLogger()

    if not root_logger.handlers:
        log_config = config.log_config
        if log_config:
            base = config.repo_root or Path.cwd()
            config_path = Path(log_config)
            if not config_path.is_absolute():
                config_path = base / config_path

            if config_path.exists():
                try:
                    (base / "logs").mkdir(parents=True, exist_ok=True)
                except OSError:
                    # Best-effort: read-only deployment targets (e.g. Lambda)
                    # cannot create logs/. fileConfig is attempted below and
                    # its failure will surface if the fileHandler also can't
                    # open logs/backend.log.
                    pass
                logging.config.fileConfig(config_path, disable_existing_loggers=False)

    _attach_redact_token_filter(root_logger)

    if config.log_format == "json":
        _switch_console_handler_to_json(root_logger)
