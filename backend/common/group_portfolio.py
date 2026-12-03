# backend/common/group_portfolio.py
from __future__ import annotations

"""
Virtual "group portfolio" builder.

- list_groups()                -> synthetic list generated from owners
- build_group_portfolio(slug)  -> merge owners -> one portfolio dict
"""

import datetime as dt
import logging
import time
from datetime import date
from typing import Any, Dict, List

from backend.common import data_loader
from backend.common import portfolio as owner_portfolio
from backend.common.account_identity import account_type_group
from backend.common.account_models import OwnerSummaryRecord
from backend.common.approvals import load_approvals
from backend.common.constants import (
    ACCOUNTS,
    HOLDINGS,
    OWNER,
)
from backend.common.holding_utils import enrich_holding
from backend.common.portfolio_cache import access_scope
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY, strip_account_stem
from backend.common.user_config import load_user_config
from backend.config import config
from backend.config import demo_identity as get_demo_identity
from backend.timeseries.cache import cache_only
from backend.utils.pricing_dates import PricingDateCalculator

logger = logging.getLogger(__name__)


def _normalise_account_currency(value: object) -> str:
    """Return a non-empty account currency suitable for the SPA contract."""

    if isinstance(value, str) and value.strip():
        return value.strip().upper()
    return "GBP"


def _account_file_name(account: Dict[str, Any]) -> str:
    """Return the name that locates ``account``'s ``<name>_transactions.json``.

    Prefers the account's file stem (``isa`` for ``<owner>/isa.json``), which is
    what ``build_owner_portfolio`` uses, and falls back to ``account_type`` when
    the loader supplied no stem.  An ``account_type`` such as ``Stocks ISA``
    need not match the filename, so using it alone silently skipped derived
    costs and total returns on the group view.
    """
    stem = account.get(ACCOUNT_STEM_KEY)
    if isinstance(stem, str) and stem.strip():
        return stem.strip()
    return str(account.get("account_type") or "").strip()


def _holdings_with_derived_costs(owner: str, account: Dict[str, Any], account_name: str) -> List[Any]:
    """Return copies of ``account``'s holdings with transaction-derived costs filled.

    Mirrors ``build_owner_portfolio`` so a zero-cost holding shows the same cost
    on group and owner views (#8473).  The holdings are copied first so the
    fill never mutates the ``list_portfolios()`` data it was given.  The
    account's transactions file is located by ``account_name`` (see
    :func:`_account_file_name`), matching case-insensitively.
    """
    holdings = [dict(h) if isinstance(h, dict) else h for h in account.get(HOLDINGS) or []]
    if account_name and holdings:
        owner_portfolio.fill_missing_costs(owner, account_name, holdings)
    return holdings


def _trade_counts_for_owner(owner: str, today: dt.date) -> tuple[int, int]:
    """Return (trades_this_month, trades_remaining) for an owner."""

    trades_this_month = owner_portfolio.count_trades_in_month(owner, today)

    try:
        user_cfg = load_user_config(owner)
        if isinstance(user_cfg, dict):
            max_monthly = int(user_cfg.get("max_trades_per_month") or 0)
        else:
            max_monthly = int(getattr(user_cfg, "max_trades_per_month", 0) or 0)
    except (FileNotFoundError, ValueError, TypeError):
        max_monthly = 0

    trades_remaining = max(0, max_monthly - trades_this_month)
    return trades_this_month, trades_remaining


def _visible_owner_rows() -> List[OwnerSummaryRecord]:
    """List the owners the current caller may see, by the ``/owners`` rule.

    The user comes from :func:`data_loader.request_listing_user`: the signed-in
    identity with auth enabled, otherwise ``None`` and ``list_plots`` applies
    its own rule for the mode (#10531).
    """

    user = data_loader.request_listing_user()
    if user is None:
        return data_loader.list_plots()
    return data_loader.list_plots(current_user=user)


def _drop_groups_without_visible_members(groups: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Leave out every group but ``all`` that has no member the caller may see.

    Only while access is scoped to the caller (auth enabled, a demo token, or
    ``ENFORCE_OWNER_ACCESS``; :func:`portfolio_cache.access_scope` is not
    ``None``). Such a group is then unknown to the caller: every group route
    answers 404 "Group not found", as for a slug that does not exist, so
    neither its existence nor its members leak (#10531). ``all`` always stays:
    it is "everyone you may see" and names nobody else. With ``disable_auth``
    and the flag off the list is unchanged.
    """

    if access_scope() is None:
        return groups
    return [g for g in groups if g["slug"] == "all" or g["members"]]


# ───────────────────────── groups list ──────────────────────────
def list_groups() -> List[Dict[str, Any]]:
    """
    Build a default set of groups based on the owners that exist.
    - "all"      - every owner
    - "adults"   - lucy + steve
    - "children" - alex + joe

    Members are only the owners the caller may see (#10531): the same owners
    as ``/owners``, by the owner/``email``/``viewers`` rule. A group the caller
    can partly see lists only the visible members; one with none is left out
    (see :func:`_drop_groups_without_visible_members`).
    """
    started_at = time.perf_counter()
    owner_rows = _visible_owner_rows()
    owners = sorted({row.owner for row in owner_rows})

    # Exclude the shareable-demo-link owner (config.demo_link_owner, #7402)
    # from every real user's group view -- it exists only so a demo-scoped
    # token can read one owner's data (see backend/auth.py's
    # _resolve_demo_request), not as a member of any real family/household.
    # Without this, it was showing up in the "All positions" group dashboard
    # alongside real family members (#7676).
    #
    # Not for the demo-scoped request itself, though: `list_plots` above has
    # already narrowed that caller to exactly the demo owner (#7408), so
    # excluding it here as well left every group empty and the demo link
    # showing a blank dashboard -- the one visitor the owner exists for. The
    # local import mirrors `data_loader`'s: `backend.auth` imports back into
    # `backend.common`.
    from backend.auth import is_demo_request

    demo_link_owner = (config.demo_link_owner or "").strip().lower()
    if demo_link_owner and not is_demo_request():
        owners = [o for o in owners if (o or "").lower() != demo_link_owner]

    owner_discovery_ms = (time.perf_counter() - started_at) * 1000

    groups = [
        {
            "slug": "all",
            "name": "At a glance",
            "members": owners,
        },
        {
            "slug": "adults",
            "name": "Adults",
            "members": [o for o in owners if (o or "").lower() in {"lucy", "steve"}],
        },
        {
            "slug": "children",
            "name": "Children",
            "members": [o for o in owners if (o or "").lower() in {"alex", "joe"}],
        },
    ]

    demo_identity = get_demo_identity()
    demo_lower = demo_identity.lower()
    demo_members = [o for o in owners if (o or "").lower() == demo_lower]
    if demo_lower == "demo" and demo_members:
        groups.append(
            {
                "slug": f"{demo_lower}-slug",
                "name": demo_identity.title(),
                "members": demo_members,
            }
        )

    groups = _drop_groups_without_visible_members(groups)

    logger.info(
        "group_portfolio.list_groups_complete",
        extra={
            "event": "group_portfolio.list_groups_complete",
            "owner_count": len(owners),
            "group_count": len(groups),
            "owner_discovery_ms": round(owner_discovery_ms, 2),
            "duration_ms": round((time.perf_counter() - started_at) * 1000, 2),
        },
    )
    return groups


def group_members(slug: str) -> List[str]:
    """Return the member owner slugs for group ``slug``.

    Raises ``ValueError`` if ``slug`` does not match a known group -- the
    same failure mode :func:`build_group_portfolio` uses for an unknown
    slug, so callers can treat the two interchangeably.
    """
    groups = {g["slug"]: g for g in list_groups()}
    grp = groups.get(slug)
    if not grp:
        raise ValueError(f"Unknown group slug: {slug!r}")
    return list(grp.get("members", []))


# ───────────────────────── core builder ─────────────────────────
def build_group_portfolio(slug: str, *, pricing_date: date | None = None) -> Dict[str, Any]:
    groups = {g["slug"]: g for g in list_groups()}
    grp = groups.get(slug)
    if not grp:
        raise ValueError(f"Unknown group slug: {slug!r}")

    wanted = {o.lower() for o in grp["members"]}

    # Get portfolios to merge (raw portfolios; we will enrich here)
    from backend.common.portfolio_loader import list_portfolios  # local import avoids cycles

    # Built as the caller, like the member list: with auth enabled
    # ``list_portfolios()`` with no user would build nobody.
    user = data_loader.request_listing_user()
    all_portfolios = list_portfolios() if user is None else list_portfolios(current_user=user)
    portfolios_to_merge = [pf for pf in all_portfolios if (pf.get(OWNER, "") or "").lower() in wanted]
    portfolios_by_owner = {str(pf.get(OWNER, "")).lower(): pf for pf in portfolios_to_merge if pf.get(OWNER)}

    approvals_map: Dict[str, Dict[str, dt.date]] = {}
    user_cfg_map: Dict[str, Any] = {}
    for pf in portfolios_to_merge:
        owner = pf[OWNER]
        try:
            approvals_map[owner] = load_approvals(owner)
        except FileNotFoundError:
            approvals_map[owner] = {}
        try:
            user_cfg_map[owner] = load_user_config(owner)
        except FileNotFoundError:
            user_cfg_map[owner] = None

    calc = PricingDateCalculator(reporting_date=pricing_date)
    today = calc.today
    pricing_date = calc.reporting_date
    price_cache: dict[str, float] = {}

    merged_accounts: List[Dict[str, Any]] = []

    for pf in portfolios_to_merge:
        for acct in pf.get(ACCOUNTS, []):
            owner = pf[OWNER]
            account_name = _account_file_name(acct)
            # The stem is loader-internal; AccountContract forbids extra keys.
            acct_copy = strip_account_stem(acct)
            acct_copy[OWNER] = owner
            acct_copy["currency"] = _normalise_account_currency(acct_copy.get("currency"))

            holdings = _holdings_with_derived_costs(owner, acct_copy, account_name)
            # Page request: price from the timeseries cache only; the
            # background snapshot refresh does the live fetching (#7898).
            with cache_only():
                acct_copy[HOLDINGS] = [
                    enrich_holding(
                        h,
                        today,
                        price_cache,
                        approvals_map.get(owner),
                        user_cfg_map.get(owner),
                        calc=calc,
                    )
                    for h in holdings
                ]
            if account_name:
                owner_portfolio.add_total_returns(owner, account_name, acct_copy[HOLDINGS])

            # compute account value in GBP for summary totals
            val_gbp = sum(float(h.get("market_value_gbp") or 0.0) for h in acct_copy[HOLDINGS])
            acct_copy["value_estimate_gbp"] = val_gbp

            merged_accounts.append(acct_copy)

    # Place accounts with actual holdings first to keep downstream consumers
    # (and tests) simple. Some metadata-only accounts like pension forecasts
    # contain no holdings which previously surfaced as the first account and
    # triggered index errors.
    merged_accounts.sort(key=lambda a: len(a.get(HOLDINGS, [])), reverse=True)

    total_value = sum(float(a.get("value_estimate_gbp") or 0.0) for a in merged_accounts)

    subtotals_by_account_type: Dict[str, float] = {}
    for account in merged_accounts:
        account_type = account_type_group(str(account.get("account_type") or "").strip())
        if not account_type:
            continue
        subtotals_by_account_type[account_type] = subtotals_by_account_type.get(account_type, 0.0) + float(
            account.get("value_estimate_gbp") or 0.0
        )

    members_summary: List[Dict[str, Any]] = []
    for owner in grp.get("members", []):
        owner_key = str(owner or "").lower()
        owner_pf = portfolios_by_owner.get(owner_key)
        if owner_pf is None:
            members_summary.append(
                {
                    "owner": owner,
                    "total_value_estimate_gbp": 0.0,
                    "total_value_estimate_currency": None,
                    "trades_this_month": 0,
                    "trades_remaining": 0,
                }
            )
            continue

        try:
            owner_details = owner_portfolio.build_owner_portfolio(owner, pricing_date=pricing_date)
        except FileNotFoundError:
            trades_this_month, trades_remaining = _trade_counts_for_owner(owner, today)
            owner_total = sum(
                float(account.get("value_estimate_gbp") or 0.0)
                for account in merged_accounts
                if str(account.get(OWNER) or "").lower() == owner_key
            )
            owner_details = {
                "total_value_estimate_gbp": owner_total,
                "total_value_estimate_currency": "GBP" if owner_total else None,
                "trades_this_month": trades_this_month,
                "trades_remaining": trades_remaining,
            }

        members_summary.append(
            {
                "owner": owner,
                "total_value_estimate_gbp": float(owner_details.get("total_value_estimate_gbp") or 0.0),
                "total_value_estimate_currency": owner_details.get("total_value_estimate_currency"),
                "trades_this_month": int(owner_details.get("trades_this_month") or 0),
                "trades_remaining": int(owner_details.get("trades_remaining") or 0),
            }
        )

    return {
        "slug": slug,
        "name": grp["name"],
        "members": grp.get("members", []),
        "as_of": pricing_date.isoformat(),
        "total_value_estimate_gbp": total_value,
        "members_summary": members_summary,
        "subtotals_by_account_type": subtotals_by_account_type,
        ACCOUNTS: merged_accounts,
    }


def aggregate_group_exposure(portfolio: Dict[str, Any]) -> Dict[str, Any]:
    """Return combined GBP value and per-ticker exposure rows sorted by value."""

    def _safe_float(value: Any) -> float:
        try:
            return float(value or 0.0)
        except (TypeError, ValueError):
            return 0.0

    by_ticker: Dict[str, float] = {}
    total_value = 0.0

    for account in portfolio.get(ACCOUNTS, []):
        for holding in account.get(HOLDINGS, []) or []:
            ticker = str(holding.get("ticker") or "").strip().upper()
            if not ticker:
                continue
            market_value = _safe_float(holding.get("market_value_gbp"))
            total_value += market_value
            by_ticker[ticker] = by_ticker.get(ticker, 0.0) + market_value

    rows: List[Dict[str, Any]] = []
    for ticker, market_value in by_ticker.items():
        percentage = (market_value / total_value * 100.0) if total_value else 0.0
        rows.append(
            {
                "ticker": ticker,
                "total_value_gbp": market_value,
                "percentage_of_portfolio": percentage,
            }
        )

    rows.sort(key=lambda row: row["total_value_gbp"], reverse=True)
    return {
        "total_portfolio_value_gbp": total_value,
        "holdings": rows,
    }
