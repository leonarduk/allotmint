"""Bots digest email (#10485), following ``weekly_report.py`` / ``pension_report.py``.

Renders a stored :class:`~backend.bots.digest_models.Digest`. Money amounts in
the opener and item lines are hidden unless ``include_balances`` is set.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Dict, List

from jinja2 import Environment, FileSystemLoader, select_autoescape

from backend.bots.digest_delivery import redact_amounts
from backend.bots.digest_models import Digest, DigestEntry
from backend.emails.bots_digest_transport import deliver

logger = logging.getLogger(__name__)

# Directory containing HTML templates
_TEMPLATES_DIR = Path(__file__).resolve().parent.parent / "templates"

# Jinja2 environment for rendering email templates
_env = Environment(
    loader=FileSystemLoader(_TEMPLATES_DIR),
    autoescape=select_autoescape(["html", "xml"]),
)

_STATUS_LABELS = {"new": "New", "still_open": "Still open", "resolved": "Resolved"}


def app_url() -> str:
    """The app's base URL from ``BOTS_DIGEST_APP_URL`` (http/https only), or ``""``."""

    url = os.getenv("BOTS_DIGEST_APP_URL", "").strip().rstrip("/")
    return url if url.startswith(("https://", "http://")) else ""


def _safe_link(link: str | None, base: str = "") -> str:
    """Only app-relative or https links are rendered (no ``javascript:`` etc.).

    An app-relative link is made absolute with ``base`` when there is one.
    """

    if link and link.startswith("https://"):
        return link
    if link and link.startswith("/") and not link.startswith("//"):
        return f"{base}{link}"
    return ""


def _row(entry: DigestEntry, include_balances: bool, base: str = "") -> Dict[str, str]:
    return {
        "severity": entry.severity.value,
        "status": _STATUS_LABELS[entry.status],
        "title": redact_amounts(entry.title, include_balances),
        "summary": redact_amounts(entry.summary, include_balances),
        "bot": entry.bot,
        "link": _safe_link(entry.link, base),
        "action": "Action needed" if entry.action_required else "",
    }


def render_bots_digest(digest: Digest, include_balances: bool = False) -> str:
    """Render the digest email HTML from a template."""

    base = app_url()
    items: List[Dict[str, str]] = [_row(entry, include_balances, base) for entry in digest.items]
    resolved: List[Dict[str, str]] = [_row(entry, include_balances, base) for entry in digest.resolved]
    template = _env.get_template("bots_digest.html")
    return template.render(
        owner=digest.owner,
        date=digest.generated_at.date().isoformat(),
        opener=redact_amounts(digest.opener, include_balances),
        items=items,
        resolved=resolved,
        not_run=[bot.name for bot in digest.bots if bot.state == "not_run_yet"],
        truncated=sum(digest.truncated.values()),
        login_url=f"{base}/bots" if base else "",
    )


def send_bots_digest_email(user_email: str, digest: Digest, include_balances: bool = False) -> str:
    """Send the digest email over the configured transport; return the transport used.

    ``BOTS_DIGEST_RECIPIENT`` replaces ``user_email`` when set.
    """

    body_html = render_bots_digest(digest, include_balances)
    count = len(digest.items)
    subject = f"Bots digest - {count} item{'s' if count != 1 else ''} need you" if count else "Bots digest - all clear"
    recipient = os.getenv("BOTS_DIGEST_RECIPIENT", "").strip() or user_email
    return deliver(recipient, subject, body_html)
