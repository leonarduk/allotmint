"""Asset-class drift and trade planning for the rebalance page (#9446).

Given an owner portfolio (as built by ``build_owner_portfolio``) and an
:class:`~backend.common.allocation_policy.AllocationPolicy`, this module

* buckets every priced holding into an asset class (literal cash holdings are
  the ``cash`` class; holdings with no recognised class are ``unclassified``),
  or into a sub-class for a class the policy targets by sub-class (#9543): a
  holding whose sub-class is unknown stays under its parent class key, with
  no target, and is reported in the notes; commodity producers' shares count
  as equity when the policy says so (#11468),
* reports per-class drift against the targets, flagging classes outside the
  tolerance band,
* suggests trades that only bring *out-of-band* classes back to target, and
  never move money between accounts: each account's buys are funded only by
  its own sells and its own deployable cash,
* names a holding for a buy only if it is a true example of that class
  (:func:`~backend.common.sub_asset_class.fits_class_for_buy`, #12056),
* never buys in an account that can only hold cash (a cash ISA or a bank
  savings account): its cash counts in drift but funds nothing (#12010),
* optionally allocates a new cash contribution to one account, buys only,
  filling the most underweight classes first.

All amounts are GBP (``market_value_gbp``); nothing here mixes currencies.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping

from backend.common.account_identity import holds_only_cash
from backend.common.allocation_policy import AllocationPolicy, cash_with_short_gilts_allowed
from backend.common.instrument_classification import (
    ASSET_CLASS_LABELS,
    ASSET_CLASSES,
    CASH,
    COMMODITY,
    EQUITY,
    normalise_asset_class,
)
from backend.common.portfolio_loader import ACCOUNT_STEM_KEY
from backend.common.sector_labels import is_cash_instrument
from backend.common.sub_asset_class import (
    BROAD_EQUITY,
    EQUITY_STYLES,
    SHORT_GILTS,
    SUB_ASSET_CLASS_LABELS,
    SUB_ASSET_CLASS_PARENT,
    SUB_ASSET_CLASSES,
    fits_class_for_buy,
)
from backend.common.ticker_utils import split_ticker

UNCLASSIFIED = "unclassified"
#: Suggestions smaller than this (GBP) are dropped as dust.
MIN_TRADE_GBP = 1.0
#: Rounding slack when checking an account's cash covers an amount (GBP).
_CASH_TOLERANCE_GBP = 0.005


@dataclass
class AccountBucket:
    """One account's priced holdings grouped by asset class."""

    id: str
    label: str
    # Literal cash (CASH.<ccy>) only; money-market funds classified as cash
    # are in class_values["cash"] but must be sold before they can fund buys.
    cash: float = 0.0
    # A cash ISA or bank savings account: nothing can be bought in it (#12010).
    cash_only: bool = False
    class_values: dict[str, float] = field(default_factory=dict)
    # asset class -> {ticker: value}, used for ticker hints on trades
    class_tickers: dict[str, dict[str, float]] = field(default_factory=dict)
    literal_cash_tickers: set[str] = field(default_factory=set)
    # (asset class, ticker) pairs counted in the class but never suggested as a buy of it (#12056)
    not_buyable: set[tuple[str, str]] = field(default_factory=set)
    # ticker -> display name, shown alongside ticker hints on trades
    ticker_names: dict[str, str] = field(default_factory=dict)
    # asset class -> tickers held with no GBP value, listed under their class
    unpriced_tickers: dict[str, set[str]] = field(default_factory=dict)

    def add(self, asset_class: str, ticker: str, value: float, name: str | None = None) -> None:
        self.class_values[asset_class] = self.class_values.get(asset_class, 0.0) + value
        tickers = self.class_tickers.setdefault(asset_class, {})
        tickers[ticker] = tickers.get(ticker, 0.0) + value
        if name and ticker not in self.ticker_names:
            self.ticker_names[ticker] = name

    @property
    def cash_fund_value(self) -> float:
        """Value classified as cash that is a sellable instrument (e.g. a money-market fund).

        None in a cash-only account, which should not hold one: nothing there is sold to fund buys.
        """
        if self.cash_only:
            return 0.0
        return max(self.class_values.get(CASH, 0.0) - self.cash, 0.0)

    @property
    def investable_cash(self) -> float:
        """Literal cash that can be spent on buys: none in a cash-only account."""
        return 0.0 if self.cash_only else self.cash

    def ticker_hint(self, asset_class: str, action: str) -> str | None:
        """The largest holding to name for a trade; a buy skips :attr:`not_buyable` ones."""
        excluded = {t for c, t in self.not_buyable if c == asset_class} if action == "buy" else set()
        tickers = {
            t: v
            for t, v in self.class_tickers.get(asset_class, {}).items()
            if t not in self.literal_cash_tickers and t not in excluded
        }
        if not tickers:
            return None
        return max(tickers.items(), key=lambda item: (item[1], item[0]))[0]


@dataclass
class Holdings:
    accounts: list[AccountBucket]
    unpriced: list[str]
    #: Asset classes bucketed by sub-class rather than as a whole.
    split: frozenset[str] = frozenset()
    #: Net of the negative values (overdrawn cash) left out of the buckets, so <= 0 (#11963).
    excluded_negative: float = 0.0

    @property
    def total(self) -> float:
        return sum(sum(a.class_values.values()) for a in self.accounts)

    def class_total(self, asset_class: str) -> float:
        return sum(a.class_values.get(asset_class, 0.0) for a in self.accounts)

    def class_tickers(self, asset_class: str) -> list[str]:
        return sorted({t for a in self.accounts for t in a.class_tickers.get(asset_class, {})})


def split_classes(policy: AllocationPolicy) -> frozenset[str]:
    """Asset classes the policy targets by sub-class."""

    return frozenset(SUB_ASSET_CLASS_PARENT[k] for k in policy.targets if k in SUB_ASSET_CLASS_PARENT)


def _holding_value(holding: Mapping[str, Any]) -> float | None:
    raw = holding.get("market_value_gbp")
    if raw is None:
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _holding_class(
    holding: Mapping[str, Any],
    ticker: str,
    split: frozenset[str],
    commodity_equities_as_commodity: bool = True,
    targeted: frozenset[str] | None = None,
) -> str:
    """Bucket key: the asset class, or its sub-class when that class is split.

    A holding of a split class with no recognised sub-class keeps the parent
    key so it is still counted (and reported) rather than dropped. A
    commodity producer's shares (``commodity_equity``) count as broad equity
    unless ``commodity_equities_as_commodity`` (#11468). Given the policy's
    ``targeted`` keys, an equity style without a target is broad equity.
    """
    if is_cash_instrument(ticker, holding.get("instrument_type")):
        return CASH
    asset_class = normalise_asset_class(holding.get("asset_class")) or UNCLASSIFIED
    if asset_class == COMMODITY and not commodity_equities_as_commodity and holding.get("commodity_equity") is True:
        return BROAD_EQUITY if EQUITY in split else EQUITY
    if asset_class not in split:
        return asset_class
    sub_class = str(holding.get("sub_asset_class") or "").strip().lower()
    if SUB_ASSET_CLASS_PARENT.get(sub_class) != asset_class:
        return asset_class
    if targeted is not None and sub_class in EQUITY_STYLES and sub_class not in targeted:
        return BROAD_EQUITY
    return sub_class


def _account_id(account: Mapping[str, Any], seen: set[str]) -> str:
    """Return the account's stable id: its file stem, never its list position.

    The id goes to the frontend and comes back on a later request (the new-cash
    plan), so a position-based id could point at a different account if the
    order changed in between (#9496). Callers must build the portfolio with
    ``include_account_stem=True``; a missing or repeated stem is a bug, so it
    raises rather than falling back to the index.
    """
    stem = account.get(ACCOUNT_STEM_KEY)
    if not isinstance(stem, str) or not stem.strip():
        raise ValueError("Account has no stable id; build the portfolio with include_account_stem=True")
    account_id = stem.strip()
    if account_id in seen:
        raise ValueError(f"Duplicate account id {account_id!r}")
    seen.add(account_id)
    return account_id


def bucket_holdings(
    portfolio: Mapping[str, Any],
    split: frozenset[str] = frozenset(),
    *,
    commodity_equities_as_commodity: bool = True,
    targeted: frozenset[str] | None = None,
) -> Holdings:
    """Group the portfolio's priced holdings by account and asset class.

    Classes in ``split`` are bucketed by sub-class instead (see
    :func:`split_classes`). With ``commodity_equities_as_commodity`` off,
    holdings marked ``commodity_equity`` count as equity (#11468); use
    :func:`bucket_for_policy` to take both from a policy. With ``targeted``,
    equity styles outside it count as broad equity; without it every
    sub-class has its own bucket.
    """

    accounts: list[AccountBucket] = []
    unpriced: set[str] = set()
    excluded_negative = 0.0
    seen_ids: set[str] = set()
    for index, account in enumerate(portfolio.get("accounts") or []):
        label = str(account.get("display_name") or account.get("account_type") or f"Account {index + 1}")
        bucket = AccountBucket(id=_account_id(account, seen_ids), label=label, cash_only=holds_only_cash(account))
        for holding in account.get("holdings") or []:
            ticker = str(holding.get("ticker") or "").strip().upper()
            if not ticker:
                continue
            value = _holding_value(holding)
            asset_class = _holding_class(holding, ticker, split, commodity_equities_as_commodity, targeted)
            name = str(holding.get("name") or "").strip() or None
            if value is None:
                unpriced.add(ticker)
                bucket.unpriced_tickers.setdefault(asset_class, set()).add(ticker)
                if name:
                    bucket.ticker_names.setdefault(ticker, name)
                continue
            if value <= 0:
                excluded_negative += value
                continue
            bucket.add(asset_class, ticker, value, name)
            if not fits_class_for_buy(holding, asset_class):
                bucket.not_buyable.add((asset_class, ticker))
            if is_cash_instrument(ticker, holding.get("instrument_type")):
                bucket.cash += value
                bucket.literal_cash_tickers.add(ticker)
        accounts.append(bucket)
    return Holdings(accounts=accounts, unpriced=sorted(unpriced), split=split, excluded_negative=excluded_negative)


def bucket_for_policy(portfolio: Mapping[str, Any], policy: AllocationPolicy) -> Holdings:
    """:func:`bucket_holdings` with the split classes, targets and commodity-equity choice of ``policy``."""

    return bucket_holdings(
        portfolio,
        split_classes(policy),
        commodity_equities_as_commodity=policy.commodity_equities_as_commodity,
        targeted=frozenset(policy.targets),
    )


def _pct(value: float, total: float) -> float:
    return value / total * 100.0 if total > 0 else 0.0


def _bucket_keys(split: frozenset[str]) -> list[str]:
    """Every bucket key in display order.

    A split class lists its sub-classes, then its own key, which holds the
    members with no known sub-class.
    """

    keys: list[str] = []
    for asset_class in ASSET_CLASSES:
        if asset_class in split:
            keys.extend(SUB_ASSET_CLASSES[asset_class])
        keys.append(asset_class)
    return keys


def _key_label(key: str, split: frozenset[str]) -> str:
    if key in SUB_ASSET_CLASS_LABELS:
        return SUB_ASSET_CLASS_LABELS[key]
    label = ASSET_CLASS_LABELS.get(key, key)
    return f"{label} — no sub-class" if key in split else label


def _position(account: AccountBucket, ticker: str, value: float | None, total: float) -> dict[str, Any]:
    return {
        "ticker": ticker,
        "name": account.ticker_names.get(ticker),
        "account_id": account.id,
        "account": account.label,
        "value_gbp": round(value, 2) if value is not None else None,
        "pct": round(_pct(value, total), 2) if value is not None else None,
    }


def class_positions(holdings: Holdings, key: str) -> list[dict[str, Any]]:
    """The positions in one bucket, one per account and ticker, largest first.

    ``pct`` is the share of ``holdings.total``, the same base as the row's
    ``current_pct``. Holdings with no GBP value come last with ``value_gbp``
    and ``pct`` of ``None``, so a class showing £0 still says what is in it.
    """

    total = holdings.total
    priced = [
        _position(account, ticker, value, total)
        for account in holdings.accounts
        for ticker, value in account.class_tickers.get(key, {}).items()
    ]
    priced.sort(key=lambda p: (-p["value_gbp"], p["ticker"], p["account_id"]))
    # A ticker the account also holds priced in this bucket is listed once, priced.
    unpriced = [
        _position(account, ticker, None, total)
        for account in holdings.accounts
        for ticker in account.unpriced_tickers.get(key, ())
        if ticker not in account.class_tickers.get(key, {})
    ]
    unpriced.sort(key=lambda p: (p["ticker"], p["account_id"]))
    return priced + unpriced


def cash_in_short_gilts(policy: AllocationPolicy) -> bool:
    """Whether the cash class counts as part of the ``short_gilts`` sleeve (#11463).

    The sleeve needs no target of its own, only Bond targeted by sub-class
    (#11493); without a target its row is measured against 0%.
    """

    return policy.cash_with_short_gilts and cash_with_short_gilts_allowed(policy.targets)


def _row_keys(policy: AllocationPolicy, key: str) -> list[str]:
    """The buckets one drift row covers: the short-gilt sleeve takes in cash when combined."""

    return [SHORT_GILTS, CASH] if key == SHORT_GILTS and cash_in_short_gilts(policy) else [key]


def row_value(holdings: Holdings, policy: AllocationPolicy, key: str) -> float:
    """GBP value of the drift row ``key``, cash included in a combined short-gilt sleeve."""

    return sum(holdings.class_total(k) for k in _row_keys(policy, key))


def _drift_row(holdings: Holdings, policy: AllocationPolicy, key: str) -> dict[str, Any]:
    keys = _row_keys(policy, key)
    value = row_value(holdings, policy, key)
    current_pct = _pct(value, holdings.total)
    # A split class's own key only holds members with no known sub-class:
    # it has no target, like the unclassified bucket.
    targeted = bool(policy.targets) and key not in holdings.split
    target_pct = policy.targets.get(key, 0.0) if targeted else None
    drift = current_pct - target_pct if target_pct is not None else None
    label = _key_label(key, holdings.split)
    if len(keys) > 1:
        positions = _merge_positions([p for k in keys for p in class_positions(holdings, k)], holdings.total)
        label = f"{label} + {ASSET_CLASS_LABELS[CASH].lower()}"
    else:
        positions = class_positions(holdings, key)
    positions = list_positions(positions, holdings.total, policy)
    return {
        "asset_class": key,
        "parent": SUB_ASSET_CLASS_PARENT.get(key, key if key in holdings.split else None),
        "label": label,
        "current_value": round(value, 2),
        "current_pct": round(current_pct, 2),
        "target_pct": target_pct,
        "drift_pct": round(drift, 2) if drift is not None else None,
        "in_band": abs(drift) <= policy.tolerance_pct if drift is not None else None,
        "holdings": positions,
    }


def class_drift(holdings: Holdings, policy: AllocationPolicy) -> list[dict[str, Any]]:
    """Per-bucket current vs target weight, ordered by the canonical class list.

    ``parent`` is set on sub-class rows (and on a split class's "no
    sub-class" row) and is ``None`` on whole-class rows. ``holdings`` lists
    the positions in the bucket (see :func:`list_positions`). When cash
    counts with Short gilts (:func:`cash_in_short_gilts`), the ``short_gilts``
    row includes the cash class and there is no separate cash row.
    """

    # A bucket held only through unpriced holdings still gets a (£0) row, so
    # its positions can be listed; they add nothing to values or trades.
    held = {c for a in holdings.accounts for c in (*a.class_values, *a.unpriced_tickers)}
    hidden = {CASH} if cash_in_short_gilts(policy) else set()
    if CASH in hidden and CASH in held:
        held.add(SHORT_GILTS)  # the row that now carries the cash must exist even with no short-gilt holding
    keys = [k for k in _bucket_keys(holdings.split) if (k in held or k in policy.targets) and k not in hidden]
    return [_drift_row(holdings, policy, key) for key in keys]


def _parent_class(key: str) -> str:
    return SUB_ASSET_CLASS_PARENT.get(key, key)


def _merge_positions(positions: list[dict[str, Any]], total: float) -> list[dict[str, Any]]:
    """Positions from several buckets, one per account and ticker, largest first.

    A pair held in more than one bucket of the class (a sub-class and the
    class's "no sub-class" bucket, say) is combined: priced values are summed
    and ``pct`` recomputed against ``total``. It stays unpriced (last, with
    ``None`` values) only when no bucket has a price for it.
    """

    merged: dict[tuple[str, str], dict[str, Any]] = {}
    for position in positions:
        pair = (position["account_id"], position["ticker"])
        current = merged.get(pair)
        if current is None:
            merged[pair] = dict(position)
        elif position["value_gbp"] is not None:
            current["value_gbp"] = (current["value_gbp"] or 0.0) + position["value_gbp"]
    for position in merged.values():
        if position["value_gbp"] is not None:
            position["value_gbp"] = round(position["value_gbp"], 2)
            position["pct"] = round(_pct(position["value_gbp"], total), 2)
    return sorted(
        merged.values(),
        key=lambda p: (p["value_gbp"] is None, -(p["value_gbp"] or 0.0), p["ticker"], p["account_id"]),
    )


def _position_order(position: Mapping[str, Any]) -> tuple[bool, float, str, str]:
    """Largest value first, unpriced last; ties by ticker then account."""
    value = position["value_gbp"]
    return (value is None, -(value or 0.0), position["ticker"], position.get("account_id") or "")


def _account_entry(position: Mapping[str, Any]) -> dict[str, Any]:
    return {k: position[k] for k in ("account_id", "account", "value_gbp", "pct")}


def group_by_ticker(positions: Iterable[Mapping[str, Any]], total: float) -> list[dict[str, Any]]:
    """Per-account positions combined into one entry per ticker, largest first (#11480).

    Each entry's ``accounts`` lists every account holding the ticker, largest
    first and unpriced last, with that account's ``value_gbp`` and ``pct`` (both
    ``None`` for an unpriced account, even when another account prices it).
    The entry's own ``value_gbp`` sums the accounts' priced values and its
    ``pct`` is that sum's share of ``total``; both are ``None`` only when no
    account has a price, and such entries come last. ``account_id`` and
    ``account`` are set when one account holds the ticker, ``None`` otherwise.
    """

    by_ticker: dict[str, list[Mapping[str, Any]]] = {}
    for position in positions:
        by_ticker.setdefault(position["ticker"], []).append(position)
    grouped = []
    for ticker, parts in by_ticker.items():
        parts = sorted(parts, key=_position_order)
        priced = [p["value_gbp"] for p in parts if p["value_gbp"] is not None]
        value = round(sum(priced), 2) if priced else None
        single = parts[0] if len(parts) == 1 else None
        grouped.append(
            {
                "ticker": ticker,
                "name": next((p["name"] for p in parts if p["name"]), None),
                "account_id": single["account_id"] if single else None,
                "account": single["account"] if single else None,
                "value_gbp": value,
                "pct": round(_pct(value, total), 2) if value is not None else None,
                "accounts": [_account_entry(p) for p in parts],
            }
        )
    return sorted(grouped, key=_position_order)


def list_positions(positions: list[dict[str, Any]], total: float, policy: AllocationPolicy) -> list[dict[str, Any]]:
    """A drift row's ``holdings``: by ticker when the policy says so, else one per account and ticker.

    Either way each position has an ``accounts`` list; listed per account it
    holds just that account.
    """

    if policy.group_positions_by_ticker:
        return group_by_ticker(positions, total)
    return [{**p, "accounts": [_account_entry(p)]} for p in positions]


def class_totals(holdings: Holdings, policy: AllocationPolicy) -> list[dict[str, Any]]:
    """Whole-class totals, with a split class's sub-class buckets summed (#11459).

    Gives the overall equity/bond/commodity/cash mix when the policy targets
    some classes by sub-class. ``target_pct`` sums the class's targets (its
    own and its sub-classes'); ``holdings`` lists every position in the class.
    As in :func:`_drift_row`, once any target is set a held class with none
    has a target of 0%, so the total agrees with its bucket rows.
    These rows are a summary only: trades and tolerance bands work on the
    buckets in :func:`class_drift`, so there is no ``in_band`` here. When
    cash counts with Short gilts, Bond takes in the cash, as its Short gilts
    row does, and there is no Cash row, so each total matches its rows.
    """

    total = holdings.total
    combined = cash_in_short_gilts(policy)
    rows = []
    for asset_class in ASSET_CLASSES:
        if combined and asset_class == CASH:
            continue
        base = [k for k in _bucket_keys(holdings.split) if _parent_class(k) == asset_class]
        keys = [rk for k in base for rk in _row_keys(policy, k)]
        held = any(k in a.class_values or k in a.unpriced_tickers for a in holdings.accounts for k in keys)
        targets = [policy.targets[k] for k in keys if k in policy.targets]
        if not held and not targets:
            continue
        value = sum(holdings.class_total(k) for k in keys)
        current_pct = _pct(value, total)
        target_pct = round(sum(targets), 2) if policy.targets else None
        positions = _merge_positions([p for k in keys for p in class_positions(holdings, k)], total)
        positions = list_positions(positions, total, policy)
        rows.append(
            {
                "asset_class": asset_class,
                "label": ASSET_CLASS_LABELS.get(asset_class, asset_class),
                "current_value": round(value, 2),
                "current_pct": round(current_pct, 2),
                "target_pct": target_pct,
                "drift_pct": round(current_pct - target_pct, 2) if target_pct is not None else None,
                "holdings": positions,
            }
        )
    return rows


def sub_class_breakdown(
    portfolio: Mapping[str, Any], *, commodity_equities_as_commodity: bool = True
) -> list[dict[str, Any]]:
    """Current value and weight of every held sub-class, whatever the targets.

    Lets the target editor show current sub-class weights before any
    sub-class target is set. Commodity producers' shares follow the
    policy's choice (#11468), as the drift rows do.
    """

    holdings = bucket_holdings(
        portfolio, frozenset(SUB_ASSET_CLASSES), commodity_equities_as_commodity=commodity_equities_as_commodity
    )
    rows = class_drift(holdings, AllocationPolicy())
    return [
        {k: row[k] for k in ("asset_class", "parent", "label", "current_value", "current_pct")}
        for row in rows
        if row["parent"] is not None
    ]


def _class_deltas(holdings: Holdings, policy: AllocationPolicy) -> dict[str, float]:
    """GBP change needed per out-of-band non-cash class (positive = buy).

    A short-gilt sleeve that includes cash gets no delta: buying short gilts
    with that cash would not change the sleeve, and its excess over target
    funds other buys instead (:func:`_cash_funding`).
    """

    total = holdings.total
    deltas: dict[str, float] = {}
    for row in class_drift(holdings, policy):
        asset_class = row["asset_class"]
        if asset_class == CASH or row["in_band"] is not False:
            continue
        if asset_class == SHORT_GILTS and cash_in_short_gilts(policy):
            continue
        deltas[asset_class] = policy.targets.get(asset_class, 0.0) / 100.0 * total - holdings.class_total(asset_class)
    return deltas


def _trade(account: AccountBucket, asset_class: str, action: str, amount: float) -> dict[str, Any]:
    ticker = account.ticker_hint(asset_class, action)
    return {
        "account_id": account.id,
        "account": account.label,
        "asset_class": asset_class,
        "action": action,
        "amount": round(amount, 2),
        "ticker": ticker,
        "name": account.ticker_names.get(ticker) if ticker else None,
    }


def _sell_trades(holdings: Holdings, deltas: Mapping[str, float]) -> tuple[list[dict[str, Any]], dict[str, float]]:
    """Spread each overweight class's sale across accounts pro rata to holdings."""

    trades: list[dict[str, Any]] = []
    proceeds: dict[str, float] = {}
    for asset_class, delta in deltas.items():
        held = holdings.class_total(asset_class)
        if delta >= 0 or held <= 0:
            continue
        for account in holdings.accounts:
            amount = -delta * account.class_values.get(asset_class, 0.0) / held
            if amount >= MIN_TRADE_GBP:
                trades.append(_trade(account, asset_class, "sell", amount))
                proceeds[account.id] = proceeds.get(account.id, 0.0) + amount
    return trades, proceeds


def _cash_funding(
    holdings: Holdings, policy: AllocationPolicy, deltas: Mapping[str, float], proceeds: Mapping[str, float]
) -> tuple[dict[str, float], list[dict[str, Any]]]:
    """Fund buys from the cash class above its target, per account.

    Cash-only accounts (:attr:`AccountBucket.cash_only`) fund nothing.
    Literal cash is spent first, pro rata to each account's cash. Cash-class
    funds (money-market) are sold only for whatever buys sales and literal
    cash still leave unfunded, pro rata to each account's fund holdings.
    When cash counts with Short gilts, only what that combined sleeve holds
    above its target is spare, so cash the sleeve needs stays put.
    """

    if cash_in_short_gilts(policy):
        target = policy.targets.get(SHORT_GILTS, 0.0)  # 0 when the sleeve has no target of its own (#11493)
        excess = row_value(holdings, policy, SHORT_GILTS) - target / 100.0 * holdings.total
    else:
        excess = holdings.class_total(CASH) - policy.targets.get(CASH, 0.0) / 100.0 * holdings.total
    if excess <= 0:
        return {}, []
    funding: dict[str, float] = {}
    total_literal = sum(a.investable_cash for a in holdings.accounts)
    from_literal = min(excess, total_literal)
    for account in holdings.accounts:
        if account.investable_cash > 0:
            funding[account.id] = from_literal * account.investable_cash / total_literal

    total_funds = sum(a.cash_fund_value for a in holdings.accounts)
    still_needed = sum(d for d in deltas.values() if d > 0) - sum(proceeds.values()) - from_literal
    to_sell = min(excess - from_literal, max(still_needed, 0.0), total_funds)
    trades: list[dict[str, Any]] = []
    for account in holdings.accounts if to_sell >= MIN_TRADE_GBP else []:
        amount = to_sell * account.cash_fund_value / total_funds
        if amount >= MIN_TRADE_GBP:
            trades.append(_trade(account, CASH, "sell", amount))
            funding[account.id] = funding.get(account.id, 0.0) + amount
    return funding, trades


def _buy_trades(
    holdings: Holdings, deltas: Mapping[str, float], funding: Mapping[str, float]
) -> tuple[list[dict[str, Any]], float]:
    """Fund underweight classes inside each account from that account's pool."""

    needed = {c: d for c, d in deltas.items() if d > 0}
    total_need = sum(needed.values())
    total_funding = sum(funding.values())
    if total_need <= 0 or total_funding <= 0:
        return [], max(total_need, 0.0)
    scale = min(1.0, total_funding / total_need)
    trades: list[dict[str, Any]] = []
    for account in holdings.accounts:
        share = funding.get(account.id, 0.0) / total_funding
        for asset_class, need in needed.items():
            amount = need * scale * share
            if amount >= MIN_TRADE_GBP:
                trades.append(_trade(account, asset_class, "buy", amount))
    return trades, max(total_need - total_funding, 0.0)


def suggest_account_trades(holdings: Holdings, policy: AllocationPolicy) -> dict[str, Any]:
    """Per-account trades that bring out-of-band classes back to target.

    Within each account, buys never exceed that account's sell proceeds plus
    its share of cash above the cash target. Literal cash is never sold;
    a cash-class fund is sold only when it is needed to fund buys.
    """

    if not policy.targets or holdings.total <= 0:
        return {"trades": [], "unfunded_amount": 0.0}
    deltas = _class_deltas(holdings, policy)
    sells, proceeds = _sell_trades(holdings, deltas)
    cash_funding, fund_sells = _cash_funding(holdings, policy, deltas, proceeds)
    funding = dict(proceeds)
    for account_id, amount in cash_funding.items():
        funding[account_id] = funding.get(account_id, 0.0) + amount
    buys, unfunded = _buy_trades(holdings, deltas, funding)
    return {"trades": sells + fund_sells + buys, "unfunded_amount": round(unfunded, 2)}


def _water_fill(gaps: Mapping[str, float], amount: float) -> dict[str, float]:
    """Split ``amount`` across positive ``gaps``, largest gaps first.

    Finds the level ``L`` where ``sum(max(gap - L, 0)) == amount`` so the most
    underweight classes are topped up first and end equally underweight.
    """

    ordered = sorted(((c, g) for c, g in gaps.items() if g > 0), key=lambda item: (-item[1], item[0]))
    if not ordered or amount <= 0:
        return {}
    running = 0.0
    level = 0.0
    count = len(ordered)
    for index, (_, gap) in enumerate(ordered):
        running += gap
        level = (running - amount) / (index + 1)
        next_gap = ordered[index + 1][1] if index + 1 < count else -math.inf
        if level >= next_gap:
            break
    level = max(level, 0.0)
    return {c: g - level for c, g in ordered if g - level > 0}


class InsufficientCashError(ValueError):
    """The account's literal cash does not cover an amount to invest from held cash (#10507)."""


def _held_cash_to_spend(account: AccountBucket, amount: float, from_held_cash: bool) -> float:
    """The part of ``amount`` already in the account as literal cash: all of it, or 0 for new money."""
    if not from_held_cash:
        return 0.0
    if amount > account.cash + _CASH_TOLERANCE_GBP:
        raise InsufficientCashError(
            f"{account.label} holds £{account.cash:,.2f} in cash, less than the £{amount:,.2f} to invest"
        )
    return amount


def suggest_new_cash(
    holdings: Holdings,
    policy: AllocationPolicy,
    amount: float,
    account_id: str,
    *,
    from_held_cash: bool = False,
) -> dict[str, Any]:
    """Buy-only allocation of ``amount`` in ``account_id``.

    By default ``amount`` is new money paid in on top of the holdings, so the
    gaps are measured against ``holdings.total + amount``. With
    ``from_held_cash`` it is cash already in the account (#10507): it is
    already in ``holdings.total`` and in the cash class, so the total is
    unchanged and the cash class is measured without it. Raises
    :class:`InsufficientCashError` when the account's literal cash (not a
    money-market fund) does not cover it. In a cash-only account nothing is
    bought and the whole ``amount`` is kept as cash.
    """

    if not policy.targets:
        raise ValueError("Set target allocations before planning a contribution")
    if not math.isfinite(amount) or amount <= 0:
        raise ValueError("New cash amount must be a positive number")
    account = next((a for a in holdings.accounts if a.id == account_id), None)
    if account is None:
        raise ValueError(f"Unknown account {account_id!r}")

    held = _held_cash_to_spend(account, amount, from_held_cash)
    new_total = holdings.total + amount - held
    # Held cash being invested leaves whichever row holds cash (#11463).
    cash_row = SHORT_GILTS if cash_in_short_gilts(policy) else CASH
    gaps = {
        c: pct / 100.0 * new_total - (row_value(holdings, policy, c) - (held if c == cash_row else 0.0))
        for c, pct in policy.targets.items()
    }
    allocation = {} if account.cash_only else _water_fill(gaps, amount)
    # Money allotted to the row that holds cash is simply kept as cash.
    buys = [
        _trade(account, c, "buy", value) for c, value in allocation.items() if c != cash_row and value >= MIN_TRADE_GBP
    ]
    kept = amount - sum(t["amount"] for t in buys)
    return {"account_id": account.id, "account": account.label, "trades": buys, "keep_as_cash": round(kept, 2)}


def _cash_after_trades(holdings: Holdings, trades: Iterable[Mapping[str, Any]]) -> float:
    # Selling a cash-class fund only moves value within the cash class.
    net_sold = sum(t["amount"] if t["action"] == "sell" else -t["amount"] for t in trades if t["asset_class"] != CASH)
    return holdings.class_total(CASH) + net_sold


def _cash_only_notes(holdings: Holdings) -> list[str]:
    """Say which cash the trades leave alone because nothing can be bought where it sits."""
    # The whole cash class: a money-market fund there is left alone too.
    held = [a for a in holdings.accounts if a.cash_only and a.class_values.get(CASH, 0.0) > 0]
    if not held:
        return []
    total = sum(a.class_values[CASH] for a in held)
    return [
        f"£{total:,.2f} of cash in {', '.join(a.label for a in held)} can only be held as cash "
        "there: it counts towards your allocation but does not fund buys."
    ]


def _notes(holdings: Holdings, policy: AllocationPolicy, trades: Mapping[str, Any]) -> list[str]:
    notes: list[str] = []
    unclassified = holdings.class_total(UNCLASSIFIED)
    if unclassified > 0:
        notes.append(
            f"£{unclassified:,.2f} ({_pct(unclassified, holdings.total):.2f}%) is in holdings with no asset class; "
            "classify them so drift reflects your whole portfolio."
        )
    for asset_class in sorted(holdings.split, key=ASSET_CLASSES.index):
        value = holdings.class_total(asset_class)
        if value > 0:
            notes.append(
                f"£{value:,.2f} of {ASSET_CLASS_LABELS[asset_class]} holdings "
                f"({', '.join(holdings.class_tickers(asset_class))}) has no sub-class and is not traded; "
                "set sub_asset_class in the instrument metadata or classification overrides."
            )
    if holdings.unpriced:
        notes.append(f"No GBP value for {', '.join(holdings.unpriced)}; excluded from drift and trades.")
    unfunded = trades["unfunded_amount"]
    if unfunded > 0:
        notes.append(
            f"£{unfunded:,.2f} of buys could not be funded from sales and spare cash in the same account; "
            "money held in other accounts is not counted."
        )
    if policy.targets:
        notes.extend(_cash_only_notes(holdings))
    if cash_in_short_gilts(policy):
        cash = holdings.class_total(CASH)
        if cash > 0:
            notes.append(
                f"Cash (£{cash:,.2f}) counts as part of {SUB_ASSET_CLASS_LABELS[SHORT_GILTS]}; only what that "
                "sleeve holds above its target is used to fund buys."
            )
    elif policy.targets and holdings.total > 0:
        cash_pct = _pct(_cash_after_trades(holdings, trades["trades"]), holdings.total)
        if cash_pct - policy.targets.get(CASH, 0.0) > policy.tolerance_pct:
            notes.append(
                f"Cash would still be {cash_pct:.2f}% of the portfolio, above its band; "
                "use the new-cash planner to decide where to deploy it."
            )
    return notes


def unclassified_holdings(holdings: Holdings) -> list[dict[str, Any]]:
    """Holdings in the unclassified bucket, largest first, for the classify page (#9495).

    ``symbol``/``exchange`` address the instrument metadata the asset class is
    saved to; ``exchange`` is ``None`` when the ticker carries no suffix.
    """

    values: dict[str, float] = {}
    names: dict[str, str] = {}
    for account in holdings.accounts:
        for ticker, value in account.class_tickers.get(UNCLASSIFIED, {}).items():
            values[ticker] = values.get(ticker, 0.0) + value
            if ticker in account.ticker_names:
                names.setdefault(ticker, account.ticker_names[ticker])
    rows = []
    for ticker, value in sorted(values.items(), key=lambda item: (-item[1], item[0])):
        symbol, exchange = split_ticker(ticker)
        rows.append(
            {
                "ticker": ticker,
                "symbol": symbol,
                "exchange": exchange,
                "name": names.get(ticker),
                "value": round(value, 2),
            }
        )
    return rows


def latest_price_times(portfolio: Mapping[str, Any]) -> dict[str, str | None]:
    """When the newest stored prices behind the holding values are from (#12074).

    A holding priced from a quote carries ``last_price_time``; one priced from a
    close only carries ``last_price_date``. Cash (a constant 1) and unpriced or
    empty holdings are ignored. Mirrors ``latestPriceTimes`` in the frontend's
    ``lib/priceTimestamps.ts``.
    """

    quote_times: list[str] = []
    close_dates: list[str] = []
    for account in portfolio.get("accounts") or []:
        for holding in account.get("holdings") or []:
            ticker = str(holding.get("ticker") or "").strip().upper()
            if not holding.get("units") or _holding_value(holding) is None:
                continue
            if is_cash_instrument(ticker, holding.get("instrument_type")):
                continue
            if holding.get("last_price_time"):
                quote_times.append(str(holding["last_price_time"]))
            elif holding.get("last_price_date"):
                close_dates.append(str(holding["last_price_date"])[:10])
    return {"quote_time": max(quote_times, default=None), "close_date": max(close_dates, default=None)}


def build_plan(portfolio: Mapping[str, Any], policy: AllocationPolicy) -> dict[str, Any]:
    """Drift table, per-account trades and notes for one owner."""

    holdings = bucket_for_policy(portfolio, policy)
    drift = class_drift(holdings, policy)
    trades = suggest_account_trades(holdings, policy)
    unclassified = holdings.class_total(UNCLASSIFIED)
    return {
        "policy": policy.to_dict(),
        "total_value": round(holdings.total, 2),
        "excluded_negative_value": round(holdings.excluded_negative, 2),
        "classes": drift,
        "class_totals": class_totals(holdings, policy),
        "sub_classes": sub_class_breakdown(
            portfolio, commodity_equities_as_commodity=policy.commodity_equities_as_commodity
        ),
        "unclassified_value": round(unclassified, 2),
        "unclassified_pct": round(_pct(unclassified, holdings.total), 2),
        "unclassified_holdings": unclassified_holdings(holdings),
        "unpriced_tickers": holdings.unpriced,
        "accounts": [
            {
                "id": a.id,
                "label": a.label,
                "value": round(sum(a.class_values.values()), 2),
                "cash": round(a.cash, 2),
                "cash_only": a.cash_only,
            }
            for a in holdings.accounts
        ],
        "trades": trades["trades"],
        "unfunded_amount": trades["unfunded_amount"],
        "notes": _notes(holdings, policy, trades),
    }
