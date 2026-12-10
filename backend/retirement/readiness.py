"""Retirement readiness monitor: the bot's ``run(owner)`` (#10484).

One run:

1. re-runs the pension forecast with ``/pension/forecast``'s own code
   (:func:`backend.routes.pension.forecast_for_owner`) for the current pot,
   dob, ages and projected pot;
2. converts the projected pot at retirement to today's money at the assumed
   inflation rate and replays it through every historical window of the
   owner's plan mix (:mod:`backend.retirement.drawdown`);
3. compares the result with the previous stored run and attributes the change
   (:mod:`backend.retirement.history`);
4. flags changed assumptions and states current market facts;
5. asks the narrative step (:mod:`backend.retirement.agent`) to describe the
   deterministic results, and stores the run.

Settings not passed in are taken from what the owner has saved on the Pension
Forecast page (:mod:`backend.retirement.saved_forecast`, #11566), then from
the previous run, then the defaults below, so a run tests the saved plan and a
scheduled run repeats the owner's last choices for everything the page has not
saved. Defined benefit pensions come from the saved page inputs only. A
``contribution_annual`` or ``fee_pct`` still unset after that comes from the
owner's recorded contribution schedule and all-in costs
(:mod:`backend.retirement.defaults`, #10510). Saved page values and those
defaults are reported in ``inputs`` (with each value's source) but never
stored in the run's ``settings``, so they are re-read on every run. Nothing in
the owner's plan, profile, saved settings or account data is written.
"""

from __future__ import annotations

import datetime as dt
import functools
import logging
from dataclasses import asdict, dataclass, field, fields, replace
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

from backend.common.investment_plan import PlanNotFoundError, load_plan
from backend.common.pension import (
    _age_from_dob,
    forecast_pension,
    is_defined_contribution_account,
    months_between,
    retirement_date,
)
from backend.logging_setup import sanitise_log_value
from backend.retirement import agent, defaults, history
from backend.retirement.drawdown import DefinedBenefit, DrawdownInputs, simulate
from backend.retirement.long_history import LONG_HISTORY_PARTS, LongHistory, LongHistoryError, load_long_history
from backend.retirement.mapping import data_notes, plan_real_returns
from backend.retirement.saved_forecast import SavedForecast, SavedForecastError, load_saved_forecast

logger = logging.getLogger(__name__)

ADVISER_NOTE = (
    "Information only, not advice: this shows historical outcomes and arithmetic. Decisions about "
    "drawdown, withdrawal levels and pension tax should be taken with a regulated financial adviser."
)
NO_STATE_PENSION_NOTE = (
    "No state pension is included in this test. To include it from state pension age, enter your figure "
    "(e.g. from your gov.uk forecast) in the State Pension field on the Pension Forecast page, then run again."
)
DB_PENSION_CAVEAT = (
    "Each defined benefit pension is counted from its normal retirement age (or from retirement, if later) at "
    "the saved yearly figure, in today's money and rising with inflation; a scheme with capped or no increases "
    "would pay less."
)
CPI_FLAG_THRESHOLD_PP = 1.0
GILT_SERIES = "IUDMNPY"


class ReadinessError(RuntimeError):
    """A run cannot be completed (no plan, no forecast, no long-history data)."""


@dataclass
class ReadinessSettings:
    survival_levels: list[float] = field(default_factory=lambda: [90.0, 95.0, 100.0])
    floor_gbp: Optional[float] = None
    death_age: int = 95
    retirement_age: Optional[int] = None
    state_pension_annual: Optional[float] = None
    contribution_annual: Optional[float] = None
    investment_growth_pct: float = 5.0
    assumed_inflation_pct: float = 2.0
    fee_pct: Optional[float] = None

    @classmethod
    def resolve(
        cls,
        overrides: Mapping[str, Any],
        previous: Optional[Mapping[str, Any]],
        saved: Optional[Mapping[str, Any]] = None,
    ) -> "ReadinessSettings":
        """``overrides`` over ``saved`` page values over the previous run's settings over the defaults.

        A ``None`` value never overrides.
        """
        known = {f.name for f in fields(cls)}
        merged: dict[str, Any] = {}
        for layer in ((previous or {}).get("settings"), saved, overrides):
            merged.update({k: v for k, v in (layer or {}).items() if k in known and v is not None})
        settings = cls(**merged)
        if not settings.survival_levels or any(not 0 < p <= 100 for p in settings.survival_levels):
            raise ValueError("survival_levels must be one or more percentages in (0, 100]")
        if settings.fee_pct is not None and not 0 <= settings.fee_pct <= 10:
            raise ValueError("fee_pct must be between 0 and 10")
        return settings


#: The run settings whose source is reported in ``inputs``.
_SOURCED_SETTINGS = ("retirement_age", "death_age", "state_pension_annual", "investment_growth_pct")


def setting_sources(
    overrides: Mapping[str, Any], saved: Mapping[str, Any], effective: ReadinessSettings
) -> dict[str, str]:
    """Where each reported setting came from: ``run``, ``saved``, ``previous_run`` or ``default``.

    A previous run's stored value counts as ``default`` when it equals the default.
    """
    unset = ReadinessSettings()
    sources = {}
    for name in (*_SOURCED_SETTINGS, "contribution_annual", "fee_pct"):
        if overrides.get(name) is not None:
            sources[name] = "run"
        elif saved.get(name) is not None:
            sources[name] = "saved"
        else:
            sources[name] = "default" if getattr(effective, name) == getattr(unset, name) else "previous_run"
    return sources


def run_forecast(
    owner: str, settings: ReadinessSettings, request: Any = None, db_pensions: Sequence[Mapping[str, Any]] = ()
) -> dict:
    """The ``/pension/forecast`` result for these settings (every parameter passed explicitly).

    Uses the route's own forecast without its owner-access check: the run
    route checks access before calling :func:`run`, and the scheduled run is
    a system job with no request user, which that check would always deny
    once sign-in is on (#10510).
    """
    from fastapi import HTTPException

    from backend.routes.pension import forecast_for_owner

    try:
        return forecast_for_owner(
            owner,
            _accounts_root(request),
            death_age=settings.death_age,
            state_pension_annual=settings.state_pension_annual,
            contribution_annual=settings.contribution_annual,
            investment_growth_pct=settings.investment_growth_pct,
            retirement_age=settings.retirement_age,
            db_pension=[f"{p['annual_income_gbp']}:{p['from_age']}" for p in db_pensions],
        )
    except HTTPException as exc:
        raise ReadinessError(f"pension forecast failed: {exc.detail}") from exc


def build_inputs(
    forecast: Mapping[str, Any],
    settings: ReadinessSettings,
    weights: Mapping[str, float],
    sources: Optional[Mapping[str, Optional[str]]] = None,
    db_pensions: Sequence[Mapping[str, Any]] = (),
) -> dict:
    """The run's inputs: everything :func:`evaluate` needs besides the dob and the long history.

    ``settings`` are the effective ones (defaults filled in); ``sources`` says
    where ``contribution_annual`` and ``fee_pct`` came from.
    """
    sources = sources or {}
    return {
        "pot_gbp": round(float(forecast["pension_pot_gbp"]), 2),
        "retirement_age": int(forecast["retirement_age"]),
        "death_age": int(settings.death_age),
        "state_pension_age": int(forecast["state_pension_age"]),
        "state_pension_annual": float(settings.state_pension_annual or 0.0),
        "db_pensions": [dict(pension) for pension in db_pensions],
        "contribution_annual": float(forecast.get("contribution_annual") or 0.0),
        "contribution_source": sources.get("contribution_annual"),
        "fee_pct": None if settings.fee_pct is None else float(settings.fee_pct),
        "fee_source": sources.get("fee_pct"),
        "investment_growth_pct": float(settings.investment_growth_pct),
        "assumed_inflation_pct": float(settings.assumed_inflation_pct),
        "survival_levels": [float(p) for p in settings.survival_levels],
        "floor_gbp": settings.floor_gbp,
        "weights_pct": {k: float(v) for k, v in sorted(weights.items())},
    }


def project_real_pot(inputs: Mapping[str, Any], dob: str, run_date: dt.date) -> dict:
    """Projected pot at retirement (the forecast's own projection) and its value in today's money."""
    age = _age_from_dob(dob, run_date)
    if age is None:
        raise ReadinessError("the owner's date of birth is missing or invalid")
    projected = forecast_pension(
        dob=dob,
        retirement_age=inputs["retirement_age"],
        death_age=max(inputs["death_age"], inputs["retirement_age"] + 1),
        contribution_annual=inputs["contribution_annual"],
        investment_growth_pct=inputs["investment_growth_pct"],
        initial_pot=inputs["pot_gbp"],
        today=run_date,
        state_pension_age=inputs["state_pension_age"],
        # The forecast deflates over exactly the months left to the retirement
        # date (#11568) and indexes contributions with the same inflation, so
        # they keep their buying power in today's money (#11816).
        inflation_pct=inputs["assumed_inflation_pct"],
    )
    months_to_retirement = months_between(run_date, retirement_date(dob, int(inputs["retirement_age"])))
    return {
        "projected_pot_nominal_gbp": round(float(projected["projected_pot_nominal_gbp"]), 2),
        "years_to_retirement": round(months_to_retirement / 12.0, 2),
        "start_pot_real_gbp": round(float(projected["projected_pot_gbp"]), 2),
    }


def evaluate(inputs: Mapping[str, Any], dob: str, run_date: dt.date, long_history: LongHistory) -> dict:
    """Deterministic results for ``inputs``: projection, plan returns and the drawdown simulation."""
    projection = project_real_pot(inputs, dob, run_date)
    returns = plan_real_returns(inputs["weights_pct"], long_history, float(inputs.get("fee_pct") or 0.0))
    drawdown_inputs = DrawdownInputs(
        start_pot=projection["start_pot_real_gbp"],
        years=inputs["death_age"] - inputs["retirement_age"],
        state_pension=inputs["state_pension_annual"],
        state_pension_from_year=max(inputs["state_pension_age"] - inputs["retirement_age"], 0),
        defined_benefits=tuple(
            DefinedBenefit(float(p["annual_income_gbp"]), max(int(p["from_age"]) - inputs["retirement_age"], 0))
            for p in inputs.get("db_pensions") or []
        ),
    )
    simulation = simulate(returns.real_returns, drawdown_inputs, inputs["survival_levels"], inputs["floor_gbp"])
    levels = simulation["sustainable_income"]
    return {
        "projection": projection,
        "simulation": simulation,
        "headline": {
            "survival_pct": inputs["survival_levels"][0],
            "income_gbp": levels[0]["income_gbp"] if levels else None,
        },
        "mapping": {
            "blocks_used": returns.blocks_used,
            "proxy_share_pct": returns.proxy_share_pct,
            "proxies": returns.proxies,
        },
        "data_notes": data_notes(returns),
    }


def _row_date(tx: Any) -> Optional[dt.date]:
    try:
        return dt.date.fromisoformat(str(tx.date)[:10]) if tx.date else None
    except ValueError:
        return None


_FLOW_SIGNS = {"DEPOSIT": 1.0, "TRANSFER_IN": 1.0, "WITHDRAWAL": -1.0, "TRANSFER_OUT": -1.0}


def pension_flows_between(transactions: list[Any], owner: str, after: dt.date, until: dt.date) -> float:
    """Net GBP paid into the owner's DC pension accounts in ``(after, until]``."""
    total_pence = 0.0
    undated = 0
    for tx in transactions:
        sign = _FLOW_SIGNS.get((tx.type or "").strip().upper())
        account = tx.account or ""
        if sign is None or (tx.owner or "").lower() != owner.lower() or tx.amount_minor is None:
            continue
        if not is_defined_contribution_account(account):
            continue
        day = _row_date(tx)
        if day is None:
            undated += 1
        elif after < day <= until:
            total_pence += sign * abs(float(tx.amount_minor))
    if undated:
        logger.warning(
            "Skipped %s pension cash-flow rows with no usable date in the attribution", sanitise_log_value(undated)
        )
    return total_pence / 100.0


def _load_transactions() -> list[Any]:
    from backend.routes.transactions import load_all_transactions

    return list(load_all_transactions())


_TRACKED_INPUTS = {
    "retirement_age": "retirement age",
    "death_age": "planning horizon (age)",
    "state_pension_annual": "state pension amount",
    "state_pension_age": "state pension age",
    "db_pensions": "defined benefit pensions",
    "weights_pct": "plan target allocation",
    "assumed_inflation_pct": "assumed inflation",
    "investment_growth_pct": "forecast growth assumption",
    "contribution_annual": "annual contribution",
    "fee_pct": "all-in fees",
    "survival_levels": "survival levels",
}


def assumption_changes(previous: Optional[Mapping[str, Any]], inputs: Mapping[str, Any]) -> list[dict]:
    """Inputs that changed since the previous run, old and new values side by side."""
    if not previous:
        return []
    # Runs stored before #11566 had no defined benefit pensions.
    before = {"db_pensions": [], **(previous.get("inputs") or {})}
    return [
        {"input": key, "label": label, "previous": before.get(key), "current": inputs.get(key)}
        for key, label in _TRACKED_INPUTS.items()
        if key in before and key in inputs and before[key] != inputs[key]
    ]


def _latest_cpi(long_history: LongHistory) -> Optional[dict]:
    present = [(year, value) for year, value in long_history.cpi.items() if value is not None]
    if not present:
        return None
    year, value = max(present)
    return {"year": year, "pct": round(value * 100.0, 2)}


def _latest_gilt_yield() -> Optional[dict]:
    try:
        from backend.timeseries.boe_rates import load_boe_series

        series = load_boe_series(GILT_SERIES)
    except (ImportError, ValueError, OSError) as exc:
        logger.warning("10-year gilt yield unavailable: %s", sanitise_log_value(exc))
        return None
    if series.empty:
        return None
    try:
        last = series.iloc[-1]
        return {"date": last["Date"].date().isoformat(), "pct": round(float(last["Value"]), 2)}
    except (KeyError, AttributeError, TypeError, ValueError) as exc:
        logger.warning("10-year gilt yield series is malformed: %s", sanitise_log_value(exc))
        return None


def market_facts(long_history: LongHistory, inputs: Mapping[str, Any]) -> dict:
    """Latest UK CPI and 10-year gilt yield, with a flag when CPI differs from the assumption."""
    cpi = _latest_cpi(long_history)
    flags = []
    if cpi is not None and abs(cpi["pct"] - inputs["assumed_inflation_pct"]) > CPI_FLAG_THRESHOLD_PP:
        flags.append(
            f"UK CPI inflation was {cpi['pct']}% in {cpi['year']}, against the "
            f"{inputs['assumed_inflation_pct']}% assumed when converting the forecast to today's money."
        )
    return {"uk_cpi": cpi, "gilt_10y_yield": _latest_gilt_yield(), "flags": flags}


def _fee_caveat(fee_pct: Optional[float]) -> str:
    if fee_pct is None:
        return "Fees, charges and taxes are not modelled; returns are gross."
    return (
        f"All-in fees of {fee_pct}% a year are deducted from each year's real return in the drawdown; the "
        "growth assumption before retirement is the forecast's own. Taxes are not modelled."
    )


def caveats(
    results: Mapping[str, Any], long_history: LongHistory, fee_pct: Optional[float] = None, has_db: bool = False
) -> list[str]:
    mapping = results["mapping"]
    proxy_text = "; ".join(f"{p['class']} ({p['weight_pct']}%): {p['proxy']}" for p in mapping["proxies"]) or "none"
    first, last = long_history.years[0], long_history.years[-1]
    return [
        "Past sequences of returns are not a forecast; future returns could be worse than any historical window.",
        f"{mapping['proxy_share_pct']}% of the plan is replayed through proxy series ({proxy_text}).",
        f"Return basis: long-history figures are total returns (income reinvested), {first}-{last}; some daily "
        "price series elsewhere in the app are price-only (#9370).",
        _fee_caveat(fee_pct),
        "The starting pot is the forecast's projected pot at retirement, converted to today's money at the "
        "assumed inflation rate; incomes are in today's money and rise with inflation.",
        *([DB_PENSION_CAVEAT] if has_db else []),
        ADVISER_NOTE,
    ]


def digest_items(report: Mapping[str, Any]) -> list[dict]:
    """Short items for a cross-bot digest (#10485)."""
    headline = report["results"]["headline"]
    items = []
    if headline["income_gbp"] is not None:
        items.append(
            {
                "kind": "fact",
                "text": f"Highest real income sustained in {headline['survival_pct']}% of historical windows: "
                f"£{headline['income_gbp']:,.2f} a year.",
            }
        )
    items.extend({"kind": "flag", "text": text} for text in report["market"]["flags"])
    items.extend(
        {"kind": "flag", "text": f"Changed since the last run: {change['label']}."}
        for change in report["assumption_changes"]
    )
    return items


def _accounts_root(request: Any) -> Path:
    from backend.common.accounts_root import resolve_accounts_root_from_state

    # No request (the scheduled run): resolve from configuration alone.
    state = request.app.state if request is not None else None
    return Path(resolve_accounts_root_from_state(state))


def _plan_weights(owner: str, accounts_root: Path) -> dict[str, float]:
    try:
        return load_plan(owner, accounts_root.parent).target_weights()
    except PlanNotFoundError as exc:
        raise ReadinessError(f"no investment plan saved for {owner}; the simulation replays the plan mix") from exc
    except ValueError as exc:
        raise ReadinessError(f"saved investment plan for {owner} is invalid: {exc}") from exc


def _attribution(
    previous: Optional[Mapping[str, Any]], inputs: dict, results: dict, owner: str, context: dict
) -> Optional[dict]:
    income = results["headline"]["income_gbp"]
    if not previous or income is None or previous.get("headline", {}).get("income_gbp") is None:
        return None
    after = dt.date.fromisoformat(str(previous["run_date"]))

    # Counterfactuals keep the previous run's date, so the passing of time counts as an assumption change.
    def compute(candidate: Mapping[str, Any]) -> float:
        value = evaluate(candidate, context["dob"], after, context["long_history"])["headline"]["income_gbp"]
        return float(value or 0.0)

    flows = pension_flows_between(context["load_transactions"](), owner, after, context["run_date"])
    return history.attribute_change(previous, inputs, float(income), flows, compute)


def fill_defaults(
    owner: str,
    settings: ReadinessSettings,
    *,
    accounts_root: Path,
    run_date: dt.date,
    load_transactions: Any,
) -> tuple[ReadinessSettings, dict[str, Optional[str]], list[str], Optional[dict[str, int]]]:
    """``settings`` with an unset contribution/fee filled from the owner's records.

    Also returns each value's source, notes, and the filled fee's fund-charge coverage.

    An explicit setting (including 0) always wins: the records are only read
    for a value that is still ``None``.
    """
    sources: dict[str, Optional[str]] = {
        "contribution_annual": None if settings.contribution_annual is None else "settings",
        "fee_pct": None if settings.fee_pct is None else "settings",
    }
    notes: list[str] = []
    filled = settings
    fee_coverage = None
    if settings.contribution_annual is None:
        found = defaults.scheduled_contribution(owner, accounts_root.parent, run_date)
        notes += found.notes
        if found.value is not None:
            filled, sources["contribution_annual"] = replace(filled, contribution_annual=found.value), found.source
    if settings.fee_pct is None:
        found = defaults.pension_fee(owner, accounts_root, load_transactions, run_date)
        notes += found.notes
        if found.value is not None:
            filled, sources["fee_pct"] = replace(filled, fee_pct=found.value), found.source
            fee_coverage = found.coverage
    return filled, sources, notes, fee_coverage


#: The parts of the ``/pension/forecast`` result kept in the report.
_FORECAST_KEYS = ("pension_pot_gbp", "projected_pot_gbp", "current_age", "retirement_age", "state_pension_age")


@dataclass(frozen=True)
class Prepared:
    """What a run simulates: the settings to store, the forecast, the inputs and the notes on them."""

    stored: ReadinessSettings
    forecast: dict
    inputs: dict
    notes: list[str]


def _saved_forecast(owner: str, accounts_root: Path) -> SavedForecast:
    try:
        return load_saved_forecast(owner, accounts_root)
    except SavedForecastError as exc:
        raise ReadinessError(str(exc)) from exc


def prepare(
    owner: str,
    overrides: Mapping[str, Any],
    previous: Optional[Mapping[str, Any]],
    *,
    request: Any,
    run_date: dt.date,
    load_transactions: Any,
) -> Prepared:
    """Resolve the run's settings against the owner's saved inputs and records, and re-run the forecast."""
    stored = ReadinessSettings.resolve(overrides, previous)
    accounts_root = _accounts_root(request)
    weights = _plan_weights(owner, accounts_root)
    saved = _saved_forecast(owner, accounts_root)
    settings = ReadinessSettings.resolve(overrides, previous, saved.settings)
    sources = setting_sources(overrides, saved.settings, settings)
    effective, filled, default_notes, fee_coverage = fill_defaults(
        owner, settings, accounts_root=accounts_root, run_date=run_date, load_transactions=load_transactions
    )
    notes = [*saved.notes, *default_notes]
    if sources["contribution_annual"] == "saved":
        filled["contribution_annual"] = "saved_forecast"
        notes += saved.contribution_notes
    for name, origin in filled.items():
        if origin is not None and origin not in ("settings", "saved_forecast"):
            sources[name] = origin
    forecast = run_forecast(owner, effective, request, saved.db_pensions)
    inputs = build_inputs(forecast, effective, weights, filled, saved.db_pensions)
    inputs["sources"] = {**sources, "db_pensions": "saved" if saved.db_pensions else "default"}
    if fee_coverage:
        inputs["fee_coverage"] = fee_coverage
    return Prepared(stored, forecast, inputs, notes)


def _evaluate_run(prepared: Prepared, run_date: dt.date, long_history: LongHistory) -> dict:
    """:func:`evaluate` for the prepared inputs, with the run's own data notes added."""
    inputs, forecast = prepared.inputs, prepared.forecast
    results = evaluate(inputs, str(forecast["dob"]), run_date, long_history)
    results["data_notes"].extend(prepared.notes)
    if not inputs["state_pension_annual"]:
        results["data_notes"].append(NO_STATE_PENSION_NOTE)
    if abs(results["projection"]["projected_pot_nominal_gbp"] - float(forecast["projected_pot_gbp"])) > 1.0:
        results["data_notes"].append("The forecast's projected pot differs from the one simulated; check the run date.")
    return results


def _build_report(
    owner: str,
    prepared: Prepared,
    previous: Optional[Mapping[str, Any]],
    run_date: dt.date,
    long_history: LongHistory,
    load_transactions: Any,
) -> dict:
    """The stored report, without its narrative and storage outcome."""
    inputs = prepared.inputs
    results = _evaluate_run(prepared, run_date, long_history)
    context = {
        "dob": str(prepared.forecast["dob"]),
        "run_date": run_date,
        "long_history": long_history,
        "load_transactions": load_transactions,
    }
    report: dict[str, Any] = {
        "owner": owner,
        "run_date": run_date.isoformat(),
        "settings": asdict(prepared.stored),
        "inputs": inputs,
        "forecast": {key: prepared.forecast.get(key) for key in _FORECAST_KEYS},
        "headline": results["headline"],
        "results": results,
        "attribution": _attribution(previous, inputs, results, owner, context),
        "assumption_changes": assumption_changes(previous, inputs),
        "market": market_facts(long_history, inputs),
        "caveats": caveats(results, long_history, inputs["fee_pct"], bool(inputs["db_pensions"])),
        "data_source": {
            "long_history": "/".join(LONG_HISTORY_PARTS),
            "years": [long_history.years[0], long_history.years[-1]] if long_history.years else [],
            "basis": long_history.basis,
        },
    }
    report["digest_items"] = digest_items(report)
    return report


def run(
    owner: str,
    *,
    overrides: Optional[Mapping[str, Any]] = None,
    request: Any = None,
    today: Optional[dt.date] = None,
    long_history: Optional[LongHistory] = None,
    narrative_llm: Optional[agent.NarrativeLLM] = None,
    load_transactions: Any = None,
    save: bool = True,
) -> dict:
    """Run the monitor for ``owner`` and (by default) store the report; returns the report."""
    run_date = today or dt.date.today()
    previous = history.previous_run(owner, run_date.isoformat())
    try:
        long_history = long_history or load_long_history()
    except LongHistoryError as exc:
        raise ReadinessError(str(exc)) from exc
    transactions = functools.cache(load_transactions or _load_transactions)
    prepared = prepare(
        owner, overrides or {}, previous, request=request, run_date=run_date, load_transactions=transactions
    )
    report = _build_report(owner, prepared, previous, run_date, long_history, transactions)
    report["narrative"] = agent.write_narrative(report, llm=narrative_llm)
    report["storage"] = _store(owner, report) if save else {"stored": False, "reason": "not requested"}
    return report


def _store(owner: str, report: Mapping[str, Any]) -> dict:
    """Save the report; a storage failure is logged and reported, not raised, so the run's result is kept."""
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        history.save_run(owner, report)
    except (OSError, ClientError, BotoCoreError) as exc:
        # The detail stays in the server log; the response carries a fixed message.
        logger.warning("Retirement readiness report not stored: %s", sanitise_log_value(exc))
        return {"stored": False, "reason": "The report could not be stored; see the server log."}
    return {"stored": True, "reason": None}


__all__ = ["ReadinessError", "ReadinessSettings", "evaluate", "fill_defaults", "run"]
