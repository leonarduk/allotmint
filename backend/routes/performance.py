"""API endpoints exposing portfolio performance metrics."""

from __future__ import annotations

import datetime as dt
import re
from functools import wraps
from typing import Any, Callable, Optional, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Request

from backend.auth import get_owner_check_identity
from backend.common import portfolio_utils, risk_return
from backend.common.authz import ensure_owner_access
from backend.common.errors import handle_owner_not_found, raise_owner_not_found
from backend.common.portfolio_cache import sharing_performance_inputs
from backend.config import config
from backend.routes._accounts import resolve_accounts_root, resolve_owner_directory
from backend.routes._group_errors import raise_group_not_found
from backend.timeseries.cache import cache_only
from backend.utils.pricing_dates import PricingDateCalculator

router = APIRouter(tags=["performance"])

_OWNER_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_BENCHMARK_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")
# Benchmark tickers on the risk/return chart may be Yahoo index symbols (^FTSE).
_RISK_BENCHMARK_RE = re.compile(r"^\^?[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")
_MAX_RISK_RETURN_DAYS = 365 * 10

_F = TypeVar("_F", bound=Callable[..., Any])


def _shares_performance_inputs(func: _F) -> _F:
    """Run the route with the owner portfolio, value series and ledger rebuild shared (#10755).

    The Performance page requests these metrics in parallel and each rebuilt
    the same inputs; inside :func:`sharing_performance_inputs` concurrent
    requests wait for one build instead (see ``portfolio_cache.memoised``).
    """

    @wraps(func)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        with sharing_performance_inputs():
            return func(*args, **kwargs)

    return wrapper  # type: ignore[return-value]


def _validate_owner_slug(value: str, field_name: str) -> str:
    candidate = (value or "").strip()
    if (
        not candidate
        or "/" in candidate
        or "\\" in candidate
        or ".." in candidate
        or not _OWNER_SLUG_RE.fullmatch(candidate)
    ):
        raise HTTPException(status_code=400, detail=f"Invalid {field_name}")
    return candidate


def _authorised_owner(owner: str, request: Request, identity: Optional[str]) -> str:
    """Validate ``owner`` and check the caller may read it (#11351).

    The check runs on the canonical owner directory name when one exists, so a
    differently-cased slug is matched against the right ``person.json``.
    Returns the validated slug unchanged for the metric computation.
    """
    slug = _validate_owner_slug(owner, "owner")
    accounts_root = resolve_accounts_root(request)
    owner_dir = resolve_owner_directory(accounts_root, slug)
    ensure_owner_access(identity, owner_dir.name if owner_dir else slug, accounts_root)
    return slug


def _validate_benchmark(value: str) -> str:
    candidate = (value or "").strip().upper()
    if (
        not candidate
        or "/" in candidate
        or "\\" in candidate
        or ".." in candidate
        or not _BENCHMARK_RE.fullmatch(candidate)
    ):
        raise HTTPException(status_code=400, detail="Invalid benchmark")
    return candidate


def _resolve_as_of(as_of: str | None) -> dt.date | None:
    if not as_of:
        return None
    try:
        candidate = dt.date.fromisoformat(as_of)
    except ValueError as exc:  # pragma: no cover - validation guard
        raise HTTPException(status_code=400, detail="Invalid as_of date") from exc
    if candidate > dt.date.today():
        raise HTTPException(status_code=400, detail="Date cannot be in the future")
    calc = PricingDateCalculator()
    return calc.resolve_weekday(candidate, forward=False)


@router.get("/performance/{owner}/alpha")
@handle_owner_not_found
@_shares_performance_inputs
def owner_alpha(
    owner: str,
    request: Request,
    identity: Optional[str] = Depends(get_owner_check_identity),
    benchmark: str = "VWRL.L",
    days: int = 365,
    as_of: str | None = None,
):
    """Return portfolio alpha vs. benchmark for ``owner``."""
    owner = _authorised_owner(owner, request, identity)
    benchmark = _validate_benchmark(benchmark)
    try:
        val, breakdown = portfolio_utils.compute_alpha_vs_benchmark(
            owner,
            benchmark,
            days,
            include_breakdown=True,
            pricing_date=_resolve_as_of(as_of),
        )
        response = {"owner": owner, "benchmark": benchmark, "alpha_vs_benchmark": val}
        response.update(breakdown)
        return response
    except FileNotFoundError:
        raise_owner_not_found(owner, benchmark=benchmark)


@router.get("/performance/{owner}/tracking-error")
@handle_owner_not_found
@_shares_performance_inputs
def owner_tracking_error(
    owner: str,
    request: Request,
    identity: Optional[str] = Depends(get_owner_check_identity),
    benchmark: str = "VWRL.L",
    days: int = 365,
    as_of: str | None = None,
):
    """Return tracking error vs. benchmark for ``owner``."""
    owner = _authorised_owner(owner, request, identity)
    benchmark = _validate_benchmark(benchmark)
    try:
        val, breakdown = portfolio_utils.compute_tracking_error(
            owner,
            benchmark,
            days,
            include_breakdown=True,
            pricing_date=_resolve_as_of(as_of),
        )
        response = {"owner": owner, "benchmark": benchmark, "tracking_error": val}
        response.update(breakdown)
        return response
    except FileNotFoundError:
        raise_owner_not_found(owner, benchmark=benchmark)


@router.get("/performance/{owner}/max-drawdown")
@handle_owner_not_found
@_shares_performance_inputs
def owner_max_drawdown(
    owner: str,
    request: Request,
    days: int = 365,
    as_of: str | None = None,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Return max drawdown for ``owner``."""
    owner = _authorised_owner(owner, request, identity)
    try:
        val, breakdown = portfolio_utils.compute_max_drawdown(
            owner,
            days,
            include_breakdown=True,
            pricing_date=_resolve_as_of(as_of),
        )
        response = {"owner": owner, "max_drawdown": val}
        response.update(breakdown)
        return response
    except FileNotFoundError:
        raise_owner_not_found(owner)


@router.get("/performance/{owner}/twr")
@handle_owner_not_found
@_shares_performance_inputs
def owner_twr(
    owner: str,
    request: Request,
    days: int = 365,
    as_of: str | None = None,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Return time-weighted return for ``owner``."""
    owner = _authorised_owner(owner, request, identity)
    try:
        val = portfolio_utils.compute_time_weighted_return(owner, days, pricing_date=_resolve_as_of(as_of))
        return {"owner": owner, "time_weighted_return": val}
    except FileNotFoundError:
        raise_owner_not_found(owner)


@router.get("/performance/{owner}/total-return")
@handle_owner_not_found
@_shares_performance_inputs
def owner_total_return(
    owner: str,
    request: Request,
    days: int = 365,
    as_of: str | None = None,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Return ``owner``'s total return (price plus income, net of deposits) over ``days`` (#10763).

    Both figures are ``None`` when the owner has no transaction ledger.
    The ``period_gain_*`` fields are :func:`portfolio_utils.compute_period_gain`.
    """
    owner = _authorised_owner(owner, request, identity)
    try:
        pricing_date = _resolve_as_of(as_of)
        result = portfolio_utils.compute_total_return(owner, days, pricing_date=pricing_date)
        with cache_only():
            gain = portfolio_utils.compute_period_gain(owner, days, pricing_date=pricing_date)
    except FileNotFoundError:
        raise_owner_not_found(owner)
    return {
        "owner": owner,
        "days": days,
        "total_return_gbp": result["total_return_gbp"] if result else None,
        "total_return_pct": result["total_return_pct"] if result else None,
        **gain,
    }


@router.get("/performance/{owner}/total-return/accounts")
@handle_owner_not_found
@_shares_performance_inputs
def owner_account_total_returns(
    owner: str,
    request: Request,
    days: int = 365,
    as_of: str | None = None,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Return each of ``owner``'s accounts' total return over ``days`` (#11663).

    Accounts without a transaction ledger are not listed.
    """
    owner = _authorised_owner(owner, request, identity)
    try:
        accounts = portfolio_utils.compute_account_total_returns(owner, days, pricing_date=_resolve_as_of(as_of))
    except FileNotFoundError:
        raise_owner_not_found(owner)
    return {"owner": owner, "days": days, "accounts": accounts}


@router.get("/performance/{owner}/xirr")
@handle_owner_not_found
@_shares_performance_inputs
def owner_xirr(
    owner: str,
    request: Request,
    days: int = 365,
    as_of: str | None = None,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Return XIRR for ``owner``.

    ``xirr`` is ``null`` when it cannot be calculated, and
    ``xirr_unavailable_reason`` then says why (``insufficient_cash_flows`` or
    ``no_solution``, see :func:`portfolio_utils.compute_xirr_result`, #7214).
    """
    owner = _authorised_owner(owner, request, identity)
    try:
        result = portfolio_utils.compute_xirr_result(owner, days, pricing_date=_resolve_as_of(as_of))
        return {
            "owner": owner,
            "xirr": result["xirr"],
            "xirr_unavailable_reason": result["xirr_unavailable_reason"],
        }
    except FileNotFoundError:
        raise_owner_not_found(owner)


@router.get("/performance/{owner}/fx-attribution")
@handle_owner_not_found
def owner_fx_attribution(
    owner: str,
    request: Request,
    days: int = 365,
    as_of: str | None = None,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Split ``owner``'s ledger P&L over the window into local, FX, income and other (#9804).

    The window matches ``/performance/{owner}/twr``. ``fx_attribution`` is
    ``None`` when the owner has no transaction ledger to rebuild. Cash is not
    attributed: the ledger books every cash amount in GBP, so FX on foreign
    cash balances is not modelled (``cash_fx_modelled: false``).
    """
    owner = _authorised_owner(owner, request, identity)
    try:
        result = portfolio_utils.compute_fx_attribution(owner, days, pricing_date=_resolve_as_of(as_of))
        return {"owner": owner, "fx_attribution": result}
    except FileNotFoundError:
        raise_owner_not_found(owner)


@router.get("/performance/{owner}/holdings")
@handle_owner_not_found
def owner_holdings(
    owner: str,
    date: str,
    request: Request,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Return holding values for ``owner`` on a specific date."""
    owner = _authorised_owner(owner, request, identity)
    try:
        rows = portfolio_utils.portfolio_value_breakdown(owner, date)
        return {"owner": owner, "date": date, "holdings": rows}
    except FileNotFoundError:
        raise_owner_not_found(owner)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/performance-group/{slug}/alpha")
@_shares_performance_inputs
def group_alpha(slug: str, benchmark: str = "VWRL.L", days: int = 365, as_of: str | None = None):
    """Return alpha vs. benchmark for a group portfolio."""
    slug = _validate_owner_slug(slug, "slug")
    benchmark = _validate_benchmark(benchmark)
    try:
        result = portfolio_utils.compute_group_alpha_vs_benchmark(
            slug, benchmark, days, include_breakdown=True, pricing_date=_resolve_as_of(as_of)
        )
        if isinstance(result, tuple):
            val, breakdown = result
        else:
            val, breakdown = result, {}
        response = {"group": slug, "benchmark": benchmark, "alpha_vs_benchmark": val}
        response.update(breakdown)
        return response
    except (FileNotFoundError, ValueError) as exc:
        raise_group_not_found(exc)


@router.get("/performance-group/{slug}/tracking-error")
@_shares_performance_inputs
def group_tracking_error(slug: str, benchmark: str = "VWRL.L", days: int = 365, as_of: str | None = None):
    """Return tracking error vs. benchmark for a group portfolio."""
    slug = _validate_owner_slug(slug, "slug")
    benchmark = _validate_benchmark(benchmark)
    try:
        result = portfolio_utils.compute_group_tracking_error(
            slug, benchmark, days, include_breakdown=True, pricing_date=_resolve_as_of(as_of)
        )
        if isinstance(result, tuple):
            val, breakdown = result
        else:
            val, breakdown = result, {}
        response = {"group": slug, "benchmark": benchmark, "tracking_error": val}
        response.update(breakdown)
        return response
    except (FileNotFoundError, ValueError) as exc:
        raise_group_not_found(exc)


@router.get("/performance-group/{slug}/max-drawdown")
@_shares_performance_inputs
def group_max_drawdown(slug: str, days: int = 365, as_of: str | None = None):
    """Return max drawdown for a group portfolio."""
    slug = _validate_owner_slug(slug, "slug")
    try:
        result = portfolio_utils.compute_group_max_drawdown(
            slug, days, include_breakdown=True, pricing_date=_resolve_as_of(as_of)
        )
        if isinstance(result, tuple):
            val, breakdown = result
        else:
            val, breakdown = result, {}
        response = {"group": slug, "max_drawdown": val}
        response.update(breakdown)
        return response
    except (FileNotFoundError, ValueError) as exc:
        raise_group_not_found(exc)


@router.get("/performance-group/{slug}")
@_shares_performance_inputs
def group_performance(
    slug: str,
    days: int = 365,
    exclude_cash: bool = False,
    as_of: str | None = None,
):
    """Return combined portfolio performance metrics for a group of owners.

    Mirrors ``/performance/{owner}`` but aggregates holdings across every
    member of the ``slug`` group (see ``/groups``) instead of a single
    owner. Set ``exclude_cash`` to true to ignore cash holdings when
    reconstructing the return series. ``cumulative_return`` follows the same
    ledger total-return basis as ``/performance/{owner}`` (#10128).
    """
    slug = _validate_owner_slug(slug, "slug")
    try:
        result = portfolio_utils.compute_owner_performance(
            slug,
            days=days,
            include_cash=not exclude_cash,
            pricing_date=_resolve_as_of(as_of),
            group=True,
            ledger_cumulative_return=True,
        )
    except (FileNotFoundError, ValueError) as exc:
        raise_group_not_found(exc)
    return {"group": slug, **result}


def _validate_risk_window(days: int) -> int:
    if days < 30 or days > _MAX_RISK_RETURN_DAYS:
        raise HTTPException(status_code=400, detail="days must be between 30 and 3650")
    return days


@router.get("/performance-group/{slug}/risk-return")
def group_risk_return(slug: str, days: int = 365, as_of: str | None = None):
    """Return and volatility for the group, each member and each of their accounts.

    Feeds the "Returns vs Volatility" dashboard chart. Figures are rebuilt
    from the transaction ledgers (see ``backend.common.risk_return``);
    members without a ledger are listed in ``missing_members``.
    ``risk_free_rate`` is the configured rate the chart's average (Sharpe)
    line starts from, the same one the reports' Sharpe ratio uses.
    """
    slug = _validate_owner_slug(slug, "slug")
    days = _validate_risk_window(days)
    try:
        result = risk_return.compute_group_risk_return(slug, days, pricing_date=_resolve_as_of(as_of))
    except ValueError as exc:
        raise_group_not_found(exc)
    return {**result, "risk_free_rate": config.risk_free_rate or 0.0}


@router.get("/risk-return/benchmark")
def benchmark_risk_return(ticker: str, days: int = 365, as_of: str | None = None):
    """Return and volatility of a benchmark index or ticker over ``days``."""
    candidate = (ticker or "").strip().upper()
    if ".." in candidate or not _RISK_BENCHMARK_RE.fullmatch(candidate):
        raise HTTPException(status_code=400, detail="Invalid ticker")
    days = _validate_risk_window(days)
    result = risk_return.compute_benchmark_risk_return(candidate, days, pricing_date=_resolve_as_of(as_of))
    if result is None:
        raise HTTPException(status_code=404, detail="No price history for ticker")
    return result


@router.get("/performance-group/{slug}/twr")
@_shares_performance_inputs
def group_twr(slug: str, days: int = 365, as_of: str | None = None):
    """Return the combined time-weighted return for a group portfolio.

    ``partial`` is true, and ``missing_members`` lists who, when at least
    one member's transaction ledger could not be found. The figure is
    rebuilt from the other members' pooled ledgers, so it leaves those
    members out (#9169); see ``compute_time_weighted_return`` for the
    fallback when no member has a ledger (#7228). The ``period_gain_*`` fields
    are the same window in pounds (:func:`portfolio_utils.compute_period_gain`).
    """
    slug = _validate_owner_slug(slug, "slug")
    try:
        val, missing_members = portfolio_utils.compute_time_weighted_return(
            slug,
            days,
            pricing_date=_resolve_as_of(as_of),
            group=True,
            include_missing_members=True,
        )
        # No cache_only() here: it is part of the shared-input cache key, so it would
        # rebuild what the TWR call above has just built.
        gain = portfolio_utils.compute_period_gain(slug, days, pricing_date=_resolve_as_of(as_of), group=True)
        return {
            **gain,
            "group": slug,
            "time_weighted_return": val,
            "partial": bool(missing_members),
            "missing_members": missing_members,
        }
    except (FileNotFoundError, ValueError) as exc:
        raise_group_not_found(exc)


@router.get("/performance-group/{slug}/xirr")
@_shares_performance_inputs
def group_xirr(slug: str, days: int = 365, as_of: str | None = None):
    """Return the combined XIRR for a group portfolio.

    ``partial`` is true, and ``missing_members`` lists who, when at least
    one member's transaction ledger could not be found. The figure is
    rebuilt from the other members' pooled ledgers, so it leaves those
    members out (#9169); see ``compute_time_weighted_return`` for the
    fallback when no member has a ledger (#7228). ``xirr_unavailable_reason``
    says why ``xirr`` is ``null``, as for ``/performance/{owner}/xirr`` (#7214).
    """
    slug = _validate_owner_slug(slug, "slug")
    try:
        result = portfolio_utils.compute_xirr_result(slug, days, pricing_date=_resolve_as_of(as_of), group=True)
        missing_members = result["missing_members"]
        return {
            "group": slug,
            "xirr": result["xirr"],
            "xirr_unavailable_reason": result["xirr_unavailable_reason"],
            "partial": bool(missing_members),
            "missing_members": missing_members,
        }
    except (FileNotFoundError, ValueError) as exc:
        raise_group_not_found(exc)


@router.get("/performance/{owner}")
@handle_owner_not_found
@_shares_performance_inputs
def performance(
    owner: str,
    request: Request,
    identity: Optional[str] = Depends(get_owner_check_identity),
    days: int = 365,
    exclude_cash: bool = False,
    as_of: str | None = None,
):
    """Return portfolio performance metrics for ``owner``.

    Set ``exclude_cash`` to true to ignore cash holdings when reconstructing the
    return series.

    ``history[].cumulative_return`` is the ledger total return (price moves
    plus dividends and interest, net of deposits and withdrawals), the basis
    of ``/twr``, ``/total-return`` and the reports; it is ``null`` with
    ``cumulative_return_basis: "unavailable"`` when the owner has no ledger
    or ``exclude_cash`` is set. ``history[].price_return`` keeps the old
    price-only return of today's holdings. ``value``, ``drawdown`` and
    ``max_drawdown`` stay on the current-holdings series, matching
    ``/max-drawdown`` (#7786). See
    :func:`portfolio_utils.with_ledger_cumulative_return` (#10128).
    """
    owner = _authorised_owner(owner, request, identity)
    try:
        result = portfolio_utils.compute_owner_performance(
            owner,
            days=days,
            include_cash=not exclude_cash,
            pricing_date=_resolve_as_of(as_of),
            ledger_cumulative_return=True,
        )
    except FileNotFoundError:
        raise_owner_not_found(owner)
    return {"owner": owner, **result}


@router.get("/returns/compare")
@handle_owner_not_found
def compare_returns(
    owner: str,
    request: Request,
    days: int = 365,
    identity: Optional[str] = Depends(get_owner_check_identity),
):
    """Return portfolio CAGR over ``days`` and the recorded cash rate for ``owner``.

    ``cash_apy`` is today's rate, so it does not vary with ``days``; it is
    ``null`` when it cannot be worked out.
    """
    owner = _authorised_owner(owner, request, identity)
    try:
        cagr = portfolio_utils.compute_cagr(owner, days)
        cash_apy = portfolio_utils.compute_cash_rate(owner)
        return {"owner": owner, "cagr": cagr, "cash_apy": cash_apy}
    except FileNotFoundError:
        raise_owner_not_found(owner)
