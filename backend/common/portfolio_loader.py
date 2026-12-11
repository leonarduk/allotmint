# backend/common/portfolio_loader.py
from __future__ import annotations

"""
Build rich "portfolio" dictionaries that the rest of the backend expects.

- list_portfolios()           -> [{ owner, person, accounts:[...] }, ...]
- load_portfolio(owner)       -> { ... }   (single owner helper, not used elsewhere)
"""

import json
import logging
import re
from pathlib import Path
from typing import Any, Mapping, cast

_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

from backend.common import holdings_rebuild
from backend.common.account_models import OwnerSummaryRecord
from backend.common.data_loader import (
    list_plots,  # owner -> ["isa", "sipp", ...]
    load_account,  # (owner, account) -> parsed JSON
    load_person_meta,  # (owner) -> {dob, ...}
    resolve_paths,
)
from backend.common.path_utils import safe_join
from backend.config import config
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

# Private key carrying each account's file stem (``isa`` for ``<owner>/isa.json``)
# so callers can find its ``<stem>_transactions.json`` even when the JSON's
# ``account_type`` differs from the filename.  Not part of any API contract:
# consumers that serialise account dicts must drop it first.
ACCOUNT_STEM_KEY = "_account_stem"


def strip_account_stem(account: Mapping[str, Any]) -> dict[str, Any]:
    """Return a shallow copy of ``account`` without :data:`ACCOUNT_STEM_KEY`.

    Call this at the API boundary -- after reading anything that needs the
    stem -- so the input (e.g. ``list_portfolios()`` data) is never mutated.
    """
    stripped = dict(account)
    stripped.pop(ACCOUNT_STEM_KEY, None)
    return stripped


# ────────────────────────────────────────────────────────────────
# Private helpers
# ────────────────────────────────────────────────────────────────
def _load_accounts_for_owner(owner: str, acct_names: list[str]) -> list[dict]:
    """Load every <owner>/<account>.json and return the parsed dicts.

    Each dict is a shallow copy tagged with its file stem under
    :data:`ACCOUNT_STEM_KEY`.
    """
    accounts: list[dict] = []
    for name in acct_names:
        try:
            acct = load_account(owner, name)
            accounts.append({**acct, ACCOUNT_STEM_KEY: name})
        except FileNotFoundError:
            logger.warning("Account file missing: %s/%s.json", sanitise_log_value(owner), sanitise_log_value(name))
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            logger.warning(
                "Failed to parse %s/%s.json -> %s",
                sanitise_log_value(owner),
                sanitise_log_value(name),
                sanitise_log_value(exc),
            )
    return accounts


def _build_owner_portfolio(owner_summary: OwnerSummaryRecord) -> dict:
    """
    owner_summary ≅ OwnerSummaryRecord(owner='alex', accounts=['isa', 'sipp'])
    returns        ≅ {
                        'owner'   : 'alex',
                        'person'  : {...},          # person.json (may be {})
                        'accounts': [ {...}, ... ]  # parsed account JSON
                      }
    """
    owner = owner_summary.owner
    names = owner_summary.accounts

    return {
        "owner": owner,
        "person": load_person_meta(owner),
        "accounts": _load_accounts_for_owner(owner, names),
    }


# ────────────────────────────────────────────────────────────────
# Public API
# ────────────────────────────────────────────────────────────────
def list_portfolios(current_user: str | None = None) -> list[dict]:
    """Build a portfolio tree for every owner ``list_plots`` lists for ``current_user``.

    ``current_user`` is passed straight to :func:`list_plots`, so the caller
    sees the same owners as in ``/owners`` (#11355). ``None`` keeps the old
    behaviour, which is what system jobs need.
    """
    portfolios: list[dict] = []
    for owner_row in list_plots(current_user=current_user):
        portfolios.append(_build_owner_portfolio(owner_row))
    return portfolios


# (Optional) convenience helper - not used by the current backend, but handy.
def load_portfolio(owner: str) -> dict | None:
    """Return a single owner's portfolio tree, or None if owner not found."""
    for pf in list_portfolios():
        if pf["owner"].lower() == owner.lower():
            return pf
    return None


# ---------------------------------------------------------------------------
# Holdings rebuild helpers
# ---------------------------------------------------------------------------
def rebuild_account_holdings(
    owner: str,
    account: str,
    accounts_root: Path | None = None,
    *,
    keep_last_updated: bool = False,
) -> dict[str, object]:
    """Recreate ``<account>.json`` from its ``*_transactions.json`` file.

    The implementation mirrors the logic from
    :func:`backend.utils.positions.extract_holdings_from_transactions` but
    operates on the normalised JSON transaction files used by the API.
    Positions and cost basis come from a Section 104 replay of the
    transactions; fields they cannot reproduce are carried forward from the
    existing ``<account>.json`` (see :func:`compute_holdings_from_transactions`).

    Parameters
    ----------
    owner:
        Portfolio owner slug.
    account:
        Account name, e.g. ``"isa"`` or ``"sipp"`` (case-insensitive).
    accounts_root:
        Optional override for the accounts directory; defaults to the
        configured ``config.accounts_root``.
    keep_last_updated:
        Leave the document's ``last_updated`` as it was, for a rebuild the
        owner did not ask for (:func:`holdings_rebuild.keep_last_updated`).

    Returns
    -------
    dict
        The holdings structure that was written to disk.
    """

    paths = resolve_paths(config.repo_root, config.accounts_root)
    root = Path(accounts_root) if accounts_root else paths.accounts_root
    try:
        owner_dir = safe_join(root, owner)
    except ValueError as exc:
        raise FileNotFoundError("invalid owner") from exc

    account_lc = account.lower()
    matches = [
        c for c in owner_dir.glob("*_transactions.json") if c.stem.replace("_transactions", "").lower() == account_lc
    ]
    # An exact spelling wins if an older write left files differing only in case.
    exact = [c for c in matches if c.name == f"{account}_transactions.json"]
    candidates = exact or sorted(matches)
    tx_path = candidates[0] if candidates else None

    if not tx_path:
        logger.error(
            "Transaction file missing: %s",
            sanitise_log_value(owner_dir / f"{account}_transactions.json"),
        )
        return {}

    try:
        tx_data = json.loads(tx_path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        logger.error("Failed to read %s: %s", sanitise_log_value(tx_path), sanitise_log_value(exc))
        return {}

    if not isinstance(tx_data, dict):
        logger.error(
            "Malformed transaction file %s: expected object, got %s",
            sanitise_log_value(tx_path),
            sanitise_log_value(type(tx_data).__name__),
        )
        return {}

    try:
        acct_path = safe_join(owner_dir, f"{account.lower()}.json")
    except ValueError:
        logger.error("Invalid account name: path traversal blocked")
        return compute_holdings_from_transactions(tx_data, owner, account)
    existing = _read_existing_holdings(acct_path)
    out = compute_holdings_from_transactions(tx_data, owner, account, existing)
    if keep_last_updated:
        holdings_rebuild.keep_last_updated(out, existing)
    try:
        acct_path.write_text(json.dumps(out, indent=2))
    except OSError as exc:
        logger.error("Failed to write holdings to %s: %s", sanitise_log_value(acct_path), sanitise_log_value(exc))
    return out


def _read_existing_holdings(acct_path: Path) -> dict[str, Any] | None:
    """Return the current holdings document so the rebuild can carry it forward."""
    if not acct_path.exists():
        return None
    try:
        loaded = json.loads(acct_path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning(
            "Ignoring unreadable holdings %s during rebuild: %s", sanitise_log_value(acct_path), sanitise_log_value(exc)
        )
        return None
    return loaded if isinstance(loaded, dict) else None


def compute_holdings_from_transactions(
    tx_data: dict[str, Any],
    owner: str,
    account: str,
    existing: dict[str, Any] | None = None,
) -> dict[str, object]:
    """Compute holdings from a parsed transactions document.

    This is the core computation shared by the path-based local store and the
    S3-backed store; callers control where the raw data comes from and where
    the result is persisted.  See :mod:`backend.common.holdings_rebuild` for
    the Section 104 cost pooling, cash rules and carry-forward behaviour.

    Parameters
    ----------
    tx_data:
        Parsed transaction document (must have a ``"transactions"`` key whose
        value is a list of transaction dicts).
    owner:
        Portfolio owner slug.
    account:
        Account name, e.g. ``"isa"`` or ``"sipp"``.
    existing:
        The current ``<account>.json`` document, if any.  Fields the
        transactions cannot reproduce (``value_gbp``, names, the cost of units
        with unknown cost) are carried forward from it.

    Returns
    -------
    dict
        Holdings structure with keys ``owner``, ``account_type``, ``currency``,
        ``last_updated``, and ``holdings``.
    """
    return holdings_rebuild.rebuild_holdings_document(tx_data, owner, account, existing)


def get_units_as_of(tx_data: dict[str, Any], ticker: str, as_of: str) -> float:
    """Return units of ``ticker`` held as of ``as_of`` (ISO date, inclusive).

    Replays ``BUY``/``PURCHASE``/``SELL``/``TRANSFER_IN``/``TRANSFER_OUT``/
    ``REMOVAL`` transactions dated on or before ``as_of``, using the same sign
    convention and quantity fields (:func:`holdings_rebuild.transaction_quantity`)
    as :func:`compute_holdings_from_transactions`, but ignores any transaction
    dated after ``as_of``.

    Used by :mod:`backend.common.dividends` to size a dividend by the units
    actually held on its ex-date rather than the (possibly since-changed)
    current holding (#4947).

    Performs a single O(n) scan of ``tx_data["transactions"]`` per call, with
    no memoization across tickers/dates -- callers iterating many tickers or
    dividend declarations against the same ``tx_data`` re-scan the full
    transaction log each time. Fine at typical per-account transaction
    volumes; worth revisiting (e.g. pre-sorting by ticker, or an incremental
    running-total index) if that stops being true for accounts with very
    large transaction histories.
    """
    TYPE_SIGN = {
        "BUY": 1,
        "PURCHASE": 1,
        "SELL": -1,
        "TRANSFER_IN": 1,
        "TRANSFER_OUT": -1,
        "REMOVAL": -1,
    }
    ticker = ticker.upper()
    as_of_str = str(as_of)[:10]

    total = 0.0
    for t in cast("list[dict[str, Any]]", tx_data.get("transactions", [])):
        ttype = (t.get("type") or "").upper()
        if ttype not in TYPE_SIGN:
            continue
        if (t.get("ticker") or "").upper() != ticker:
            continue
        tx_date = str(t.get("date") or "")[:10]
        if not _ISO_DATE_RE.match(tx_date) or tx_date > as_of_str:
            continue
        qty = holdings_rebuild.transaction_quantity(t)
        if qty is None:
            continue
        total += qty * TYPE_SIGN[ttype]
    return total
