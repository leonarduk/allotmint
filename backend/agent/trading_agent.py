"""Helpers for sending trading alerts via SNS or Telegram."""

from __future__ import annotations

import csv
import json
import logging
import math
from collections import Counter, defaultdict
from dataclasses import asdict
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set

import pandas as pd

from backend import alerts as alert_utils
from backend.common import indicators, prices
from backend.common.alerts import publish_alert
from backend.common.core_optional import CoreFeatureUnavailableError
from backend.common.instruments import get_instrument_meta
from backend.common.portfolio_loader import list_portfolios
from backend.common.portfolio_utils import (
    compute_owner_performance,
    list_all_unique_tickers,
)
from backend.common.ticker_utils import canonical_ticker, split_ticker
from backend.common.trade_metrics import (
    TRADE_LOG_PATH,
    load_and_compute_metrics,
)
from backend.config import TradingAgentConfig, config
from backend.logging_setup import sanitise_log_value
from backend.timeseries.total_return import total_return_frame
from backend.utils.telegram_utils import redact_token, send_message

try:
    from backend.common import compliance
except ModuleNotFoundError:
    compliance = None

try:
    from backend.screener import screen
except ModuleNotFoundError:
    screen = None

logger = logging.getLogger(__name__)


def load_base_strategy_config() -> TradingAgentConfig:
    """Return the strategy configuration from server config files only.

    User preferences can be supplied via a ``strategy_prefs.json`` file in the
    repository root. Values in this file override those from ``config.yaml``.
    This lightweight mechanism allows storing strategy preferences in a
    database and exporting them to JSON for the agent to consume.
    """

    base = asdict(config.trading_agent)
    prefs_path = Path(config.repo_root or ".") / "strategy_prefs.json"
    if prefs_path.exists():
        try:
            data = json.loads(prefs_path.read_text())
            if isinstance(data, dict):
                allowed_keys = set(base)
                filtered = {k: v for k, v in data.items() if v is not None and k in allowed_keys}
                unknown = set(data) - allowed_keys
                if unknown:
                    logger.info(
                        "Ignoring unknown strategy preference keys: %s", sanitise_log_value(", ".join(sorted(unknown)))
                    )
                base.update(filtered)
        except Exception as exc:  # pragma: no cover - file errors are rare
            logger.warning("Failed to load strategy preferences: %s", sanitise_log_value(exc))

    return TradingAgentConfig(**base)


def load_strategy_config() -> TradingAgentConfig:
    """Return the active trading strategy configuration.

    The base config (:func:`load_base_strategy_config`) overlaid with the
    thresholds saved on the Bots page (#10477). Only the public threshold
    fields can be overridden; ``require_pro_checks`` stays server policy.
    """

    base = asdict(load_base_strategy_config())
    try:
        from backend.bots.settings import load_stored_settings

        stored = load_stored_settings("trading-agent")
    except Exception as exc:
        logger.error("Failed to load saved trading-agent bot settings: %s", sanitise_log_value(exc))
        stored = {}
    overrides = {k: v for k, v in stored.items() if k in base and k != "require_pro_checks"}
    if overrides:
        base.update(overrides)
    return TradingAgentConfig(**base)


def send_trade_alert(message: str, publish: bool = True) -> None:
    """Send ``message`` using the configured alert transports.

    Args:
        message: Text to send.
        publish: When ``True`` the message is passed to
            :func:`backend.common.alerts.publish_alert` for storage/SNS
            publication. Set to ``False`` when the caller has already
            published the alert and only a Telegram notification is required.

    The message is forwarded to Telegram via
    :func:`backend.utils.telegram_utils.send_message` when both
    ``config.telegram_bot_token`` and ``config.telegram_chat_id`` are set and
    the application is not running on AWS (``config.app_env`` is not
    ``"aws"``).
    """

    if publish:
        try:
            publish_alert({"message": message})
        except RuntimeError:
            logger.info("SNS topic ARN not configured; skipping publish")
        alert_utils.send_push_notification(message)

    if config.telegram_bot_token and config.telegram_chat_id and config.app_env != "aws":
        try:
            send_message(message)
        except Exception as exc:  # pragma: no cover - network errors are rare
            logger.warning("Telegram send failed: %s", sanitise_log_value(redact_token(str(exc))))


PRICE_DROP_THRESHOLD = -5.0  # percent
PRICE_GAIN_THRESHOLD = 5.0  # percent
DRAWDOWN_ALERT_THRESHOLD = 0.2  # 20% decline; set to 0 to disable


def _price_column(df: pd.DataFrame) -> Optional[str]:
    """Return the first recognised price column name in ``df``."""
    for col in ("close", "Close", "close_gbp", "Close_gbp"):
        if col in df.columns:
            return col
    return None


def _daily_returns(tdf: pd.DataFrame, col: str, ticker: str) -> tuple[pd.Series, str]:
    """Daily total returns of ``tdf[col]`` for volatility/Sharpe, with their ``return_basis`` (#9370).

    Price returns when ``ticker`` has no stored corporate actions. Price-level
    readings (last price, RSI, moving averages, 7-day change) stay on the
    traded closes.
    """
    symbol, exchange = split_ticker(ticker)
    tr_df, basis = total_return_frame(tdf, symbol, exchange or "")
    return tr_df[col].pct_change().dropna(), basis


def _join_with_and(items: Sequence[str]) -> str:
    """Return a human friendly phrase that joins ``items`` with commas and ``and``."""

    items = [item for item in items if item]
    if not items:
        return ""
    if len(items) == 1:
        return items[0]
    if len(items) == 2:
        return f"{items[0]} and {items[1]}"
    return ", ".join(items[:-1]) + f", and {items[-1]}"


def _average_confidence(entries: Sequence[Dict[str, Any]]) -> Optional[float]:
    """Return the arithmetic mean of the ``confidence`` values in ``entries``."""

    values = [entry.get("confidence") for entry in entries if entry.get("confidence") is not None]
    if not values:
        return None
    return sum(values) / len(values)


def generate_signals(snapshot: Dict[str, Dict]) -> List[Dict]:
    """Create trade signals from a price snapshot.

    Signals are generated using a mix of simple price momentum,
    relative-strength index (RSI) and moving average crossovers.
    The thresholds for RSI and moving averages are configurable via
    :mod:`backend.config`. Each signal also carries a confidence score and
    a more detailed rationale to aid downstream consumers.
    """

    signals: List[Dict] = []
    cfg = load_strategy_config()
    for ticker, info in snapshot.items():
        # risk filters
        sharpe = info.get("sharpe")
        volatility = info.get("volatility")
        if (cfg.min_sharpe is not None and sharpe is not None and sharpe < cfg.min_sharpe) or (
            cfg.max_volatility is not None and volatility is not None and volatility > cfg.max_volatility
        ):
            continue

        action_details: Dict[str, List[Dict[str, Any]]] = defaultdict(list)

        def add_reason(
            action: str,
            indicator: str,
            summary: str,
            detail: str,
            confidence: float,
        ) -> None:
            action_details[action].append(
                {
                    "indicator": indicator,
                    "summary": summary,
                    "detail": detail,
                    "confidence": confidence,
                }
            )

        # price momentum
        change = info.get("change_7d_pct")
        if change is not None:
            if change <= PRICE_DROP_THRESHOLD:
                confidence = min(1.0, abs(change) / abs(PRICE_DROP_THRESHOLD))
                add_reason(
                    "SELL",
                    "7-day price momentum",
                    "Price has fallen sharply over the last week.",
                    (
                        f"The price dropped {abs(change):.2f}% in the last 7 days,"
                        f" breaching the {abs(PRICE_DROP_THRESHOLD):.0f}% downside"
                        " momentum threshold."
                    ),
                    confidence,
                )
            elif change >= PRICE_GAIN_THRESHOLD:
                confidence = min(1.0, abs(change) / PRICE_GAIN_THRESHOLD)
                add_reason(
                    "BUY",
                    "7-day price momentum",
                    "Price has gained strongly over the last week.",
                    (
                        f"The price gained {change:.2f}% in the last 7 days,"
                        f" exceeding the {PRICE_GAIN_THRESHOLD:.0f}% momentum"
                        " trigger."
                    ),
                    confidence,
                )

        rsi = info.get("rsi")
        ma_short = info.get("ma_short")
        ma_long = info.get("ma_long")

        if rsi is not None:
            indicator_name = f"{cfg.rsi_window}-day RSI"
            if cfg.rsi_buy is not None and rsi <= cfg.rsi_buy:
                diff = cfg.rsi_buy - rsi
                confidence = min(1.0, diff / 10)  # 10 point diff -> max confidence
                add_reason(
                    "BUY",
                    indicator_name,
                    "RSI suggests the instrument is oversold.",
                    (f"The {cfg.rsi_window}-day RSI is {rsi:.2f}, below" f" the buy threshold of {cfg.rsi_buy:.0f}."),
                    confidence,
                )
            elif cfg.rsi_sell is not None and rsi >= cfg.rsi_sell:
                diff = rsi - cfg.rsi_sell
                confidence = min(1.0, diff / 10)
                add_reason(
                    "SELL",
                    indicator_name,
                    "RSI points to overbought conditions.",
                    (f"The {cfg.rsi_window}-day RSI is {rsi:.2f}, above" f" the sell threshold of {cfg.rsi_sell:.0f}."),
                    confidence,
                )
            elif rsi < 30:
                confidence = min(1.0, (30 - rsi) / 10)
                add_reason(
                    "BUY",
                    indicator_name,
                    "RSI indicates the price may be oversold.",
                    (f"The {cfg.rsi_window}-day RSI is {rsi:.2f}, below" " the commonly used oversold level of 30."),
                    confidence,
                )
            elif rsi > 70:
                confidence = min(1.0, (rsi - 70) / 10)
                add_reason(
                    "SELL",
                    indicator_name,
                    "RSI indicates the price may be overbought.",
                    (f"The {cfg.rsi_window}-day RSI is {rsi:.2f}, above" " the typical overbought level of 70."),
                    confidence,
                )

        if ma_short is not None and ma_long is not None:
            indicator_name = f"{cfg.ma_short_window}- vs {cfg.ma_long_window}-day MA crossover"
            if ma_short > ma_long:
                add_reason(
                    "BUY",
                    indicator_name,
                    "Short-term trend is above the longer-term trend.",
                    (
                        f"The {cfg.ma_short_window}-day moving average {ma_short:.2f}"
                        f" is above the {cfg.ma_long_window}-day average"
                        f" {ma_long:.2f}, signalling bullish momentum."
                    ),
                    0.6,
                )
            elif ma_short < ma_long:
                add_reason(
                    "SELL",
                    indicator_name,
                    "Short-term trend is below the longer-term trend.",
                    (
                        f"The {cfg.ma_short_window}-day moving average {ma_short:.2f}"
                        f" is below the {cfg.ma_long_window}-day average"
                        f" {ma_long:.2f}, signalling bearish momentum."
                    ),
                    0.6,
                )

        short_ma = info.get("sma_50")
        long_ma = info.get("sma_200")
        if short_ma is not None and long_ma is not None:
            indicator_name = "50-day vs 200-day MA crossover"
            if short_ma > long_ma:
                add_reason(
                    "BUY",
                    indicator_name,
                    "Medium-term trend is bullish.",
                    (
                        f"The 50-day moving average {short_ma:.2f} is above"
                        f" the 200-day moving average {long_ma:.2f},"
                        " a classic bullish signal."
                    ),
                    0.6,
                )
            elif short_ma < long_ma:
                add_reason(
                    "SELL",
                    indicator_name,
                    "Medium-term trend is bearish.",
                    (
                        f"The 50-day moving average {short_ma:.2f} is below"
                        f" the 200-day moving average {long_ma:.2f},"
                        " suggesting a bearish trend."
                    ),
                    0.6,
                )

        best_action: Optional[str] = None
        best_reasons: List[Dict[str, Any]] = []
        best_score: tuple[int, float] = (0, 0.0)
        best_confidence: Optional[float] = None

        for action, reasons in action_details.items():
            if not reasons:
                continue
            avg_conf = _average_confidence(reasons)
            score = (len(reasons), avg_conf or 0.0)
            if score > best_score:
                best_action = action
                best_reasons = reasons
                best_score = score
                best_confidence = avg_conf

        if not best_action or not best_reasons:
            continue

        indicator_names = [reason.get("indicator", "") for reason in best_reasons]
        indicator_phrase = _join_with_and(indicator_names)
        count = len(best_reasons)
        if count == 1:
            reason_text = f"{indicator_phrase or 'Indicator'} supports a" f" {best_action.lower()} opportunity."
        else:
            reason_text = f"{count} indicators ({indicator_phrase}) support a" f" {best_action.lower()} opportunity."
        factor_details = [reason["detail"] for reason in best_reasons if reason.get("detail")]
        rationale_text = " ".join(factor_details).strip()

        entry = {
            "ticker": ticker,
            "action": best_action,
            "reason": reason_text,
            "confidence": best_confidence,
            "rationale": rationale_text or None,
        }
        if len(factor_details) > 1:
            entry["factors"] = factor_details

        signals.append(entry)

    return signals


def attach_instrument_meta(signals: Iterable[Dict]) -> None:
    """Add the instrument's display ``name`` and ``sector`` to each signal.

    Reads the stored instrument metadata only (no live lookup). A ticker with
    no metadata, or whose metadata fails to load, keeps its signal as-is: the
    name/sector are display hints and must not stop signals being returned.
    """
    for sig in signals:
        ticker = sig.get("ticker")
        if not ticker:
            continue
        try:
            meta = get_instrument_meta(ticker)
        except Exception as exc:
            logger.warning(
                "Instrument metadata unavailable for %s: %s",
                sanitise_log_value(ticker),
                sanitise_log_value(exc),
            )
            continue
        name = meta.get("name")
        if name and not sig.get("name"):
            sig["name"] = name
        sector = meta.get("sector")
        if sector and not sig.get("sector"):
            sig["sector"] = sector


def format_signal_message(action: str, ticker: str, reason: str, checks_skipped: Optional[Sequence[str]] = None) -> str:
    """Return the human-readable alert text for a single signal.

    Appends a ``[checks skipped: ...]`` suffix when ``checks_skipped`` is
    non-empty, so that every consumer of a signal's message (internal
    alerts, and any route reconstructing notifications from raw signals)
    surfaces the same skipped-check context rather than duplicating this
    formatting logic.
    """

    message = f"{action} {ticker}: {reason}"
    if checks_skipped:
        message += f" [checks skipped: {', '.join(checks_skipped)}]"
    return message


def _log_trade(ticker: str, action: str, price: float, ts: Optional[datetime] = None) -> None:
    """Append a trade record to the trade log.

    The log is stored as CSV at :data:`backend.common.trade_metrics.TRADE_LOG_PATH`.
    """

    ts = ts or datetime.now(UTC)
    header = not TRADE_LOG_PATH.exists()
    TRADE_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with TRADE_LOG_PATH.open("a", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=["timestamp", "ticker", "action", "price"])
        if header:
            writer.writeheader()
        writer.writerow(
            {
                "timestamp": ts.isoformat(),
                "ticker": ticker,
                "action": action,
                "price": price,
            }
        )


def _alert_on_drawdown(threshold: float = DRAWDOWN_ALERT_THRESHOLD) -> None:
    """Emit an alert if any portfolio drawdown exceeds ``threshold``."""
    if not threshold:
        return

    for pf in list_portfolios():
        owner = pf.get("owner")
        try:
            perf = compute_owner_performance(owner)
        except (FileNotFoundError, ValueError):
            continue
        max_dd = perf.get("max_drawdown")
        if max_dd is None or not (-1.0 <= max_dd <= 0.0):
            continue
        if abs(max_dd) >= threshold:
            send_trade_alert(f"{owner} portfolio drawdown {max_dd*100:.2f}% exceeds {threshold*100:.2f}%")


def _compliance_baseline(owner: str, baselines: Dict[str, Counter], failed: Optional[Set[str]] = None) -> Counter:
    """Return (and cache in ``baselines``) ``owner``'s existing-history warnings.

    An empty baseline is cached when ``check_owner`` raises, so every warning
    then counts as new and the check fails closed. The owner is also added to
    ``failed`` (when given) so a block can be reported as a baseline failure
    rather than a new warning (#10259).
    """

    if owner not in baselines:
        try:
            baselines[owner] = Counter(compliance.check_owner(owner).get("warnings") or [])
        except Exception:
            logger.exception("Compliance baseline failed for %s", sanitise_log_value(owner))
            baselines[owner] = Counter()
            if failed is not None:
                failed.add(owner)
    return baselines[owner]


def _new_compliance_warnings(owner: str, warnings: List[str], baselines: Dict[str, Counter]) -> List[str]:
    """Return the ``warnings`` that ``owner``'s existing history doesn't already raise.

    ``compliance.check_trade`` evaluates the proposed trade appended to the
    owner's whole transaction history, so it also returns every historical
    warning (an old unapproved sale, a past over-limit month). Only warnings
    the proposed trade itself introduces should block a signal (#9453), so
    each owner's ``check_owner`` warnings are subtracted as a multiset.
    Baselines are cached in ``baselines`` for the rest of the run. If the
    baseline can't be computed, every warning is treated as new so the check
    fails closed.
    """

    remaining = _compliance_baseline(owner, baselines).copy()
    new_warnings: List[str] = []
    for warning in warnings:
        if remaining[warning] > 0:
            remaining[warning] -= 1
        else:
            new_warnings.append(warning)
    return new_warnings


def _holders_by_ticker(portfolios: Iterable[Dict]) -> Dict[str, Set[str]]:
    """Map each canonical ticker to the owners whose accounts hold it."""

    holders: Dict[str, Set[str]] = defaultdict(set)
    for portfolio in portfolios:
        for account in portfolio.get("accounts") or []:
            for holding in account.get("holdings") or []:
                ticker = canonical_ticker(holding.get("ticker"))
                if ticker:
                    holders[ticker].add(portfolio.get("owner", ""))
    return holders


def _owners_to_check(sig: Dict, owners: Sequence[str], holders: Dict[str, Set[str]]) -> Sequence[str]:
    """Return the owners who could act on ``sig`` (#12017).

    Any owner can buy an instrument, but only one holding it can sell it, so
    a SELL is never checked (or reported as blocked) for a non-holder.
    """

    if sig["action"] != "SELL":
        return owners
    holding = holders.get(canonical_ticker(sig["ticker"]), set())
    return [owner for owner in owners if owner in holding]


def _check_signal_compliance(
    sig: Dict,
    owners: Iterable[str],
    require_pro_checks: bool,
    baselines: Dict[str, Counter],
    failed_baselines: Set[str],
) -> tuple[List[str], bool, bool]:
    """Run the compliance check for ``sig`` against each of ``owners``.

    Returns ``(block_reasons, errored, baseline_failed)``; the signal is
    blocked when ``block_reasons`` is non-empty. Only warnings the proposed
    trade itself introduces block it -- see :func:`_new_compliance_warnings`.
    Every owner is checked, so the reasons name each owner that blocks the
    trade rather than only the first (#10258). ``baseline_failed`` is ``True``
    when a blocking owner's baseline could not be computed, so all its
    warnings were treated as new (fail closed, #10259).

    An owner whose check raises (e.g. bad imported transaction data) is
    logged and skipped rather than failing the whole run, so one owner's
    data cannot take down signals for everyone. The signal is then tagged as
    having skipped compliance, or blocked outright when
    ``require_pro_checks`` demands that checks actually run.
    """

    errored = False
    reasons: List[str] = []
    baseline_failed = False
    for owner in owners:
        trade = {
            "owner": owner,
            "ticker": sig["ticker"],
            "type": sig["action"].lower(),
            "date": date.today().isoformat(),
        }
        # Snapshot the baseline before check_trade so it can never include the
        # proposed trade, whatever check_trade does with it.
        _compliance_baseline(owner, baselines, failed_baselines)
        try:
            result = compliance.check_trade(trade)
        except Exception:
            logger.exception(
                "Compliance check failed for %s on %s",
                sanitise_log_value(owner),
                sanitise_log_value(sig["ticker"]),
            )
            if require_pro_checks:
                reasons.append(f"{owner}: compliance check failed")
            errored = True
            continue
        new_warnings = _new_compliance_warnings(owner, result.get("warnings") or [], baselines)
        if new_warnings:
            logger.warning(
                "Compliance warnings for %s: %s",
                sanitise_log_value(owner),
                sanitise_log_value(new_warnings),
            )
            reasons.extend(f"{owner}: {warning}" for warning in new_warnings)
            baseline_failed = baseline_failed or owner in failed_baselines
    return reasons, errored, baseline_failed


def run(
    tickers: Optional[Iterable[str]] = None,
    *,
    notify: bool = True,
    blocked: Optional[List[Dict]] = None,
) -> List[Dict]:
    """Refresh prices, generate signals and publish alerts.

    Args:
        tickers: optional iterable of ticker symbols. If omitted, all
            known instruments from the current portfolios are analysed.
        notify: ``True`` for the scheduled run: send notifications for the
            generated signals, record them in the trade log, and run the
            drawdown sweep. Page requests pass ``False`` and get the signals
            with no side effects.
        blocked: Optional list that collects signals compliance blocked, as
            ``{"ticker", "action", "reasons", "baseline_failed"}`` dicts, so
            callers can tell "blocked by compliance" apart from "no threshold
            crossed", and a failed compliance baseline apart from a new warning.

    Returns:
        A list of generated signals.
    """
    cfg = load_strategy_config()

    # Checked up front, before any price fetch or indicator work: whether
    # `screen`/`compliance` are importable is known from the module-level
    # import sentinels and does not depend on tickers, prices, or signals, so
    # a strict-mode failure should fail fast rather than paying for a full
    # price fetch + indicator/snapshot loop first.
    screening_unavailable = screen is None
    compliance_unavailable = compliance is None
    if cfg.require_pro_checks and (screening_unavailable or compliance_unavailable):
        unavailable_checks = (
            ("fundamental_screen", screening_unavailable),
            ("compliance", compliance_unavailable),
        )
        unavailable = _join_with_and([name for name, missing in unavailable_checks if missing])
        # "trading_agent access to X[, Y]" keeps a singular subject ("access")
        # regardless of how many checks are named, so the fixed "{feature} is
        # not available" suffix on CoreFeatureUnavailableError stays
        # grammatically correct for one item ("access to fundamental_screen
        # is not available") and for two ("access to fundamental_screen and
        # compliance is not available") without needing to special-case a
        # plural verb.
        raise CoreFeatureUnavailableError(f"trading_agent access to {unavailable}")

    tickers = list(tickers) if tickers else list_all_unique_tickers()

    portfolios = list_portfolios()
    owners = [pf.get("owner", "") for pf in portfolios]
    holders = _holders_by_ticker(portfolios)

    df = prices.load_prices_for_tickers(tickers, days=60)
    snapshot: Dict[str, Dict] = {}
    for tkr in tickers:
        tdf = df[df["Ticker"] == tkr]
        if tdf.empty:
            continue
        col = _price_column(tdf)
        if col is None:
            continue
        last = float(tdf[col].iloc[-1])
        change_7d_pct: Optional[float] = None
        if len(tdf) > 6:
            prev = float(tdf[col].iloc[-6])
            if prev not in (0.0, None):
                change_7d_pct = (last / prev - 1.0) * 100.0
        rsi = None
        if len(tdf) >= cfg.rsi_window:
            rsi_series = indicators.rsi(tdf[col], cfg.rsi_window)
            rsi_val = rsi_series.iloc[-1]
            if pd.notna(rsi_val):
                rsi = float(rsi_val)
        ma_short = None
        if len(tdf) >= cfg.ma_short_window:
            ma_short_val = indicators.sma(tdf[col], cfg.ma_short_window).iloc[-1]
            if pd.notna(ma_short_val):
                ma_short = float(ma_short_val)
        ma_long = None
        if len(tdf) >= cfg.ma_long_window:
            ma_long_val = indicators.sma(tdf[col], cfg.ma_long_window).iloc[-1]
            if pd.notna(ma_long_val):
                ma_long = float(ma_long_val)
        sma_50 = None
        if len(tdf) >= 50:
            sma_50_val = indicators.sma(tdf[col], 50).iloc[-1]
            if pd.notna(sma_50_val):
                sma_50 = float(sma_50_val)
        sma_200 = None
        if len(tdf) >= 200:
            sma_200_val = indicators.sma(tdf[col], 200).iloc[-1]
            if pd.notna(sma_200_val):
                sma_200 = float(sma_200_val)

        returns, return_basis = _daily_returns(tdf, col, tkr)
        volatility = float(returns.std(ddof=1)) if len(returns) >= 2 else None
        sharpe = None
        if volatility and volatility > 0:
            rf = config.risk_free_rate or 0.0
            daily_rf = rf / 252
            excess = returns - daily_rf
            sharpe = float((excess.mean() / volatility) * math.sqrt(252))

        snapshot[tkr] = {
            "last_price": last,
            "change_7d_pct": change_7d_pct,
            "change_30d_pct": None,
            "rsi": rsi,
            "ma_short": ma_short,
            "ma_long": ma_long,
            "sma_50": sma_50,
            "sma_200": sma_200,
            "volatility": volatility,
            "sharpe": sharpe,
            "return_basis": return_basis,
        }

    signals = generate_signals(snapshot)

    # `screening_unavailable`/`compliance_unavailable` were already computed
    # up front (before the strict-mode check above) so that check could fail
    # fast; reused here for the warnings/tagging below rather than
    # recomputed, since the module-level import sentinels don't change
    # mid-run.
    fundamental_params: Dict[str, float] = {}
    if cfg.pe_max is not None:
        fundamental_params["pe_max"] = cfg.pe_max
    if cfg.de_max is not None:
        fundamental_params["de_max"] = cfg.de_max
    # Fundamental screening only ever applies when there's at least one
    # non-None threshold configured AND at least one BUY signal to screen.
    # This same condition gates both the warning below and the per-signal
    # `checks_skipped` tagging further down, so a run with no threshold
    # configured never claims a screen "was skipped" when none would have
    # run even with allotmint-pro installed.
    fundamental_screen_applicable = bool(fundamental_params) and any(s["action"] == "BUY" for s in signals)

    if screening_unavailable and fundamental_screen_applicable:
        logger.warning("Fundamental screening skipped: allotmint-pro is not installed")
    if compliance_unavailable:
        logger.warning("Compliance check skipped: allotmint-pro is not installed")

    if fundamental_params and signals:
        buy_tickers = [s["ticker"] for s in signals if s["action"] == "BUY"]
        allowed: Set[str] = set()
        if buy_tickers:
            if not screening_unavailable:
                fundamentals = screen(buy_tickers, **fundamental_params)
                allowed = {f.ticker for f in fundamentals}
            else:
                allowed = set(buy_tickers)
        signals = [s for s in signals if s["action"] != "BUY" or s["ticker"] in allowed]
    allowed_signals: List[Dict] = []
    compliance_baselines: Dict[str, Counter] = {}
    failed_baselines: Set[str] = set()
    for sig in signals:
        compliance_errored = False
        if not compliance_unavailable:
            block_reasons, compliance_errored, baseline_failed = _check_signal_compliance(
                sig,
                _owners_to_check(sig, owners, holders),
                cfg.require_pro_checks,
                compliance_baselines,
                failed_baselines,
            )
            if block_reasons:
                if blocked is not None:
                    blocked.append(
                        {
                            "ticker": sig["ticker"],
                            "action": sig["action"],
                            "reasons": block_reasons,
                            "baseline_failed": baseline_failed,
                        }
                    )
                continue
        ticker = sig["ticker"]
        price = snapshot[ticker]["last_price"]

        checks_skipped: List[str] = []
        if compliance_unavailable or compliance_errored:
            checks_skipped.append("compliance")
        if screening_unavailable and fundamental_screen_applicable and sig["action"] == "BUY":
            checks_skipped.append("fundamental_screen")
        sig["checks_skipped"] = checks_skipped

        message = format_signal_message(sig["action"], ticker, sig["reason"], checks_skipped)
        alert = {
            "ticker": ticker,
            "action": sig["action"],
            "reason": sig["reason"],
            "message": message,
        }
        # Alerting, the trade log and the drawdown sweep belong to the
        # scheduled run only. Page requests (/opportunities,
        # /trading-agent/signals) pass notify=False: logging their signals as
        # trades skewed the win-rate metrics on every Movers refresh (#10361),
        # and the drawdown sweep rebuilds every owner's performance series,
        # which cost seconds per call and timed out the Movers page.
        if notify:
            send_trade_alert(alert["message"])
            logger.info("Published alert: %s", sanitise_log_value(alert))
            _log_trade(ticker, sig["action"], price)
        allowed_signals.append(sig)

    if notify and allowed_signals:
        metrics = load_and_compute_metrics()
        logger.info(
            "Trade metrics - win rate: %.2f%%, average P/L: %.2f",
            metrics["win_rate"] * 100,
            metrics["average_profit"],
        )
    if notify:
        _alert_on_drawdown()
    return allowed_signals


if __name__ == "__main__":  # pragma: no cover
    run()
