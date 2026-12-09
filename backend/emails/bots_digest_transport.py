"""Pluggable delivery for the bots digest email (#11864).

``BOTS_DIGEST_EMAIL_TRANSPORT`` picks the mechanism:

* ``ses`` (default): AWS SES, as deployed.
* ``smtp``: any SMTP server, from ``BOTS_DIGEST_SMTP_HOST``, ``_PORT`` (587),
  ``_USER`` and ``_PASSWORD`` (optional), ``_STARTTLS`` (``true``). Credentials
  come from the environment only and are never logged.
* ``dry-run``: renders the message to a file under ``BOTS_DIGEST_DRY_RUN_DIR``
  (default: a temp folder) and sends nothing. Use it to preview and in tests.

The sender is ``BOTS_DIGEST_FROM``. The message body and recipient are never
logged.
"""

from __future__ import annotations

import logging
import os
import smtplib
import tempfile
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Optional

import boto3

from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

TRANSPORT_ENV = "BOTS_DIGEST_EMAIL_TRANSPORT"
TRANSPORTS = ("ses", "smtp", "dry-run")


def transport_name() -> str:
    """The configured transport; an unknown value falls back to ``dry-run`` (never sends by accident)."""

    name = os.getenv(TRANSPORT_ENV, "ses").strip().lower()
    if name not in TRANSPORTS:
        logger.warning("Unknown BOTS_DIGEST_EMAIL_TRANSPORT %s; using dry-run", sanitise_log_value(name))
        return "dry-run"
    return name


def is_dry_run() -> bool:
    return transport_name() == "dry-run"


def _sender() -> str:
    return os.getenv("BOTS_DIGEST_FROM", "no-reply@allotmint.com")


def _send_ses(to: str, subject: str, html: str) -> None:
    ses = boto3.client("ses", region_name=os.getenv("AWS_REGION", "us-east-1"))
    ses.send_email(
        Source=_sender(),
        Destination={"ToAddresses": [to]},
        Message={"Subject": {"Data": subject}, "Body": {"Html": {"Data": html}}},
    )


def _send_smtp(to: str, subject: str, html: str) -> None:
    host = os.getenv("BOTS_DIGEST_SMTP_HOST", "").strip()
    if not host:
        raise RuntimeError("BOTS_DIGEST_SMTP_HOST is not set")
    port = int(os.getenv("BOTS_DIGEST_SMTP_PORT", "587"))
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = _sender(), to, subject
    message.set_content("Your AllotMint digest is best viewed as HTML.")
    message.add_alternative(html, subtype="html")
    with smtplib.SMTP(host, port, timeout=30) as smtp:
        if os.getenv("BOTS_DIGEST_SMTP_STARTTLS", "true").strip().lower() != "false":
            smtp.starttls()
        user = os.getenv("BOTS_DIGEST_SMTP_USER", "")
        if user:
            smtp.login(user, os.getenv("BOTS_DIGEST_SMTP_PASSWORD", ""))
        smtp.send_message(message)


def _write_dry_run(to: str, subject: str, html: str) -> Path:
    folder = Path(os.getenv("BOTS_DIGEST_DRY_RUN_DIR", "").strip() or Path(tempfile.gettempdir()) / "allotmint-digest")
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    path = folder / f"digest-{stamp}.html"
    path.write_text(f"<!-- To: {to}\n     Subject: {subject} -->\n{html}", encoding="utf-8")
    return path


def deliver(to: str, subject: str, html: str, transport: Optional[str] = None) -> str:
    """Send (or, in dry-run, render) one message; return the transport used."""

    name = transport or transport_name()
    if name == "smtp":
        _send_smtp(to, subject, html)
    elif name == "dry-run":
        path = _write_dry_run(to, subject, html)
        logger.info("Digest dry run: rendered to %s, nothing sent", sanitise_log_value(str(path)))
    else:
        _send_ses(to, subject, html)
    return name


__all__ = ["TRANSPORTS", "TRANSPORT_ENV", "deliver", "is_dry_run", "transport_name"]
