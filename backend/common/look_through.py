"""Real (look-through) exposure by country, sector and holding (#9974).

Combines directly held shares with the published breakdown of each fund the
portfolio holds (the ``look_through`` block in instrument metadata, written by
``scripts/refresh_look_through.py``):

* a directly held share counts 100% to its own sector, country (``country``
  metadata, else its ISIN prefix) and holding;
* a fund with look-through data is split by its country/sector weights (any
  part a breakdown does not cover counted as "Other", #9979), and
  its published top holdings are matched to direct holdings by ISIN, so a
  stock owned directly and inside several funds shows as one exposure;
* the part of a fund outside its published top holdings is reported as one
  "Other holdings in funds" line, and a fund without look-through data keeps
  its own sector with country "Not looked through" -- nothing is dropped, so
  every breakdown sums to the portfolio value.

This only reads stored metadata; it never fetches from a data source.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Dict, Iterator, List, Optional, Set, Tuple

from backend.common.country_codes import country_from_isin, country_name
from backend.common.instrument_classification import COMMODITY, derive_asset_class, exposure_sector, is_fund
from backend.common.instruments import get_instrument_meta, save_instrument_meta
from backend.common.look_through_sources import (
    OTHER_LABEL,
    fetch_look_through,
    keep_hand_set_fields,
    source_page_url,
)
from backend.common.portfolio_utils import aggregate_by_ticker
from backend.common.sector_labels import (
    CASH_SECTOR_LABEL,
    is_cash_instrument,
    normalise_optional_region,
    normalise_optional_sector,
)

UNKNOWN_LABEL = "Unknown"
NOT_LOOKED_THROUGH = "Not looked through"
COMMODITIES_COUNTRY = "Commodities"
OTHER_FUND_HOLDINGS_KEY = "OTHER-IN-FUNDS"
OTHER_FUND_HOLDINGS_NAME = "Other holdings in funds"
SMALLER_HOLDINGS_KEY = "SMALLER-HOLDINGS"
SMALLER_HOLDINGS_NAME = "Smaller holdings"
# A ``look_through`` block with ``holdings_grouping: "government"`` (a government
# bond fund) lists its holdings as one line per issuing government, from its
# country weights, instead of individual bond lines (#11484): every gilt fund
# then adds to one "United Kingdom government bonds" line.
GOVERNMENT_GROUPING = "government"
GOVERNMENT_HOLDING_PREFIX = "GOVT:"
GOVERNMENT_BONDS_KIND = "government_bonds"
_NON_GOVERNMENT_COUNTRIES = frozenset({OTHER_LABEL, CASH_SECTOR_LABEL, UNKNOWN_LABEL, "Unclassified"})
DEFAULT_HOLDINGS_LIMIT = 50
# Upper bound a caller may request, so a page can ask for every holding without unbounded payloads.
MAX_HOLDINGS_LIMIT = 5000
# Stored weights are % of the whole fund. A map totalling at most this much is
# read as fractions (a hand-entered 0.6/0.4) and only rescaled; no percentage
# breakdown plausibly covers so little of a fund.
FRACTION_SCALE_MAX_TOTAL = 1.5
# A percentage map within this many points of 100 is rounding, not a gap:
# sources publish 2 dp and blocks are stored at 4 dp.
COVERAGE_TOLERANCE_PCT = 0.5
# Look-through blocks fetched within this many days are not refetched: neither
# source is an official API, so refreshes are kept to roughly monthly.
DEFAULT_MAX_AGE_DAYS = 25


def look_through_is_fresh(meta: Dict[str, Any], today: date, max_age_days: int = DEFAULT_MAX_AGE_DAYS) -> bool:
    """True when ``meta``'s ``look_through`` block was fetched within ``max_age_days`` of ``today``.

    A block imported from a downloaded holdings file (``imported_from``, #11492)
    always counts as fresh: no automated source can replace its deep holdings
    list with anything better than a top 10, so only a re-import (or an
    explicit forced refresh) replaces it.
    """
    block = meta.get("look_through")
    if isinstance(block, dict) and block.get("imported_from"):
        return True
    fetched = block.get("fetched") if isinstance(block, dict) else None
    try:
        return bool(fetched) and date.fromisoformat(str(fetched)) >= today - timedelta(days=max_age_days)
    except ValueError:
        return False


@dataclass
class _Holding:
    key: str
    name: str
    isin: Optional[str]
    kind: str
    direct_value_gbp: float = 0.0
    via_funds_value_gbp: float = 0.0
    sources: Dict[str, float] = field(default_factory=dict)
    # Ticker of the position when it is held directly (it has a research/details page).
    ticker: Optional[str] = None
    # Only on the "other in funds" line: per fund, ``{"name", "listed_count", "holdings_count"}``
    # describing the part outside that fund's listed holdings (#11484).
    residuals: Dict[str, Dict[str, Any]] = field(default_factory=dict)

    @property
    def value_gbp(self) -> float:
        return self.direct_value_gbp + self.via_funds_value_gbp


@dataclass
class _Exposure:
    countries: Dict[str, float] = field(default_factory=dict)
    sectors: Dict[str, float] = field(default_factory=dict)
    holdings: Dict[str, _Holding] = field(default_factory=dict)
    funds: List[Dict[str, Any]] = field(default_factory=list)
    not_covered: List[Dict[str, Any]] = field(default_factory=list)
    direct_value_gbp: float = 0.0
    cash_value_gbp: float = 0.0

    def add_country(self, label: str, value: float) -> None:
        self.countries[label] = self.countries.get(label, 0.0) + value

    def add_sector(self, label: str, value: float) -> None:
        self.sectors[label] = self.sectors.get(label, 0.0) + value

    def holding(self, key: str, name: str, isin: Optional[str], kind: str) -> _Holding:
        existing = self.holdings.get(key)
        if existing is None:
            existing = self.holdings[key] = _Holding(key=key, name=name, isin=isin, kind=kind)
        return existing


def _clean_isin(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    isin = value.strip().upper()
    return isin if len(isin) == 12 and isin[:2].isalpha() else None


# Share-class words: a security name is cut at the first of these, so
# "GSK plc ORD GBP0.3125" and "GSK PLC" both normalise to "GSK".
_SHARE_CLASS_WORDS = frozenset({"ORD", "ORDINARY", "SHS", "SHARES", "ADR", "GDR", "REG", "NPV"})
# Legal-form words dropped from the end of a name.
_LEGAL_FORM_WORDS = frozenset(
    {"PLC", "LTD", "LIMITED", "INC", "CORP", "CORPORATION", "CO", "SA", "AG", "NV", "SE", "AB", "ASA", "SPA"}
)


def normalise_holding_name(value: Any) -> str:
    """Comparable form of a security name or ticker symbol (#11476).

    Upper-cased, punctuation dropped, cut at the first share-class word and
    stripped of trailing legal-form words. Falls back to the plain upper-cased
    words when nothing would be left.
    """
    words = re.sub(r"[^A-Z0-9]+", " ", str(value or "").upper()).split()
    kept: List[str] = []
    for word in words:
        if word in _SHARE_CLASS_WORDS:
            break
        kept.append(word)
    while kept and kept[-1] in _LEGAL_FORM_WORDS:
        kept.pop()
    return " ".join(kept or words)


def top_holding_key(name: Any, isin: Optional[str]) -> str:
    """Aggregation key of a fund's top holding: its ISIN, else its normalised name."""
    return isin or f"NAME:{normalise_holding_name(name)}"


def top_holding_matches(holding: Dict[str, Any], isin: Optional[str], names: Set[str]) -> Optional[str]:
    """How a fund's top ``holding`` matches an instrument: ``"isin"``, ``"name"`` or ``None``.

    By ISIN when both sides have one; otherwise by normalised name against
    ``names`` (the instrument's normalised name and ticker symbol).
    """
    holding_isin = _clean_isin(holding.get("isin"))
    if holding_isin and isin:
        return "isin" if holding_isin == isin else None
    return "name" if normalise_holding_name(holding.get("name")) in names else None


def _top_holding_parts(block: Dict[str, Any]) -> Iterator[Tuple[Dict[str, Any], float]]:
    """``(holding, weight_pct)`` for each usable top holding, capped so the weights never pass 100."""
    covered = 0.0
    for h in block.get("top_holdings") or []:
        weight = h.get("weight_pct") if isinstance(h, dict) else None
        if not isinstance(weight, (int, float)) or weight <= 0 or not h.get("name"):
            continue
        weight = min(float(weight), 100.0 - covered)
        if weight <= 0:
            return
        covered += weight
        yield h, weight


def _country_label(value: Any) -> Optional[str]:
    """Display country for a ``country``/``region`` value, expanding ISO codes such as ``US``."""
    label = normalise_optional_region(value)
    if label and len(label) <= 3 and label.isalpha():
        return country_name(label)
    return label


def _security_country(meta: Dict[str, Any], region: Any = None) -> str:
    """Country of a directly held share: ``country`` metadata, ISIN prefix, then region code."""
    return (
        _country_label(meta.get("country"))
        or country_from_isin(_clean_isin(meta.get("isin")))
        or _country_label(region if region is not None else meta.get("region"))
        or UNKNOWN_LABEL
    )


def _weights(block: Dict[str, Any], key: str) -> Dict[str, float]:
    """``{label: share}`` from a look-through weight map, rescaled to sum to 1."""
    raw = block.get(key)
    if not isinstance(raw, dict):
        return {}
    weights = {str(k): float(v) for k, v in raw.items() if isinstance(v, (int, float)) and v > 0}
    total = sum(weights.values())
    return {k: v / total for k, v in weights.items()} if total > 0 else {}


def _fund_weights(block: Dict[str, Any], key: str) -> Dict[str, float]:
    """``{label: share of the fund}`` with any uncovered part as an explicit ``Other`` (#9979).

    A justETF top-N or hand-entered breakdown can cover less than the whole
    fund; rescaling it to 100% would overstate every listed bucket, so the
    remainder goes to ``Other`` instead. Fraction-scale maps and totals at or
    over 100 are rescaled as before.
    """
    raw = block.get(key)
    if not isinstance(raw, dict):
        return {}
    pct = {str(k): float(v) for k, v in raw.items() if isinstance(v, (int, float)) and v > 0}
    total = sum(pct.values())
    if not FRACTION_SCALE_MAX_TOTAL < total < 100.0 - COVERAGE_TOLERANCE_PCT:
        return _weights(block, key)
    shares = {k: v / 100.0 for k, v in pct.items()}
    shares[OTHER_LABEL] = shares.get(OTHER_LABEL, 0.0) + (100.0 - total) / 100.0
    return shares


def usable_look_through(meta: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The metadata's ``look_through`` block if it carries country and sector weights."""
    block = meta.get("look_through")
    if not isinstance(block, dict):
        return None
    if not _weights(block, "countries") or not _weights(block, "sectors"):
        return None
    return block


def government_holding_parts(block: Dict[str, Any]) -> List[Tuple[str, str, float]]:
    """``(key, name, weight_pct)`` per issuing government of a government bond fund (#11484).

    Cash, "Other" and unclassified country buckets are left out, so they fall
    into the fund's unlisted remainder.
    """
    parts = []
    for label, share in _fund_weights(block, "countries").items():
        country = _country_label(label) or label
        if country in _NON_GOVERNMENT_COUNTRIES:
            continue
        parts.append((f"{GOVERNMENT_HOLDING_PREFIX}{country}", f"{country} government bonds", share * 100.0))
    return sorted(parts, key=lambda p: -p[2])


def _fund_holding_parts(block: Dict[str, Any]) -> Iterator[Tuple[str, str, Optional[str], float]]:
    """``(key, name, isin, weight_pct)`` per listed holding of a fund, grouped by government when flagged."""
    if block.get("holdings_grouping") == GOVERNMENT_GROUPING:
        for key, name, weight in government_holding_parts(block):
            yield key, name, None, weight
        return
    for h, weight in _top_holding_parts(block):
        name = str(h["name"]).strip()
        isin = _clean_isin(h.get("isin"))
        yield top_holding_key(name, isin), name, isin, weight


def _add_fund_holdings(exp: _Exposure, row: Dict[str, Any], value: float, block: Dict[str, Any]) -> None:
    ticker = row["ticker"]
    covered = 0.0
    listed = 0
    for key, name, isin, weight in _fund_holding_parts(block):
        covered += weight
        listed += 1
        # A government group is not a single stock (concentration alerts count only "security").
        kind = GOVERNMENT_BONDS_KIND if key.startswith(GOVERNMENT_HOLDING_PREFIX) else "security"
        held = exp.holding(key, name, isin, kind)
        part = value * weight / 100.0
        held.via_funds_value_gbp += part
        held.sources[ticker] = held.sources.get(ticker, 0.0) + part
    residual = value * (100.0 - covered) / 100.0
    if residual > 0:
        other = exp.holding(OTHER_FUND_HOLDINGS_KEY, OTHER_FUND_HOLDINGS_NAME, None, "other")
        other.via_funds_value_gbp += residual
        other.sources[ticker] = other.sources.get(ticker, 0.0) + residual
        detail = other.residuals.setdefault(ticker, {"name": str(row.get("name") or ticker), "listed_count": 0})
        detail["listed_count"] = max(detail["listed_count"], listed)
        detail["holdings_count"] = block.get("holdings_count")
        detail["grouped"] = block.get("holdings_grouping") == GOVERNMENT_GROUPING


def _add_fund(exp: _Exposure, row: Dict[str, Any], value: float, block: Dict[str, Any]) -> None:
    ticker = row["ticker"]
    for label, share in _fund_weights(block, "countries").items():
        exp.add_country(label, value * share)
    for label, share in _fund_weights(block, "sectors").items():
        exp.add_sector(label, value * share)
    if block.get("top_holdings") or block.get("holdings_grouping") == GOVERNMENT_GROUPING:
        _add_fund_holdings(exp, row, value, block)
    else:
        # A hand-entered block (country/sector only) lists no holdings: the
        # fund itself stays one line rather than vanishing into "Other".
        isin = _clean_isin((get_instrument_meta(ticker) or {}).get("isin"))
        held = exp.holding(isin or ticker, str(row.get("name") or ticker), isin, "fund")
        held.direct_value_gbp += value
        held.sources[ticker] = held.sources.get(ticker, 0.0) + value
    exp.funds.append(
        {
            "ticker": ticker,
            "name": row.get("name") or ticker,
            "value_gbp": round(value, 2),
            "source": block.get("source"),
            "as_of": block.get("as_of"),
            "holdings_count": block.get("holdings_count"),
        }
    )


def _add_direct(exp: _Exposure, row: Dict[str, Any], value: float, meta: Dict[str, Any], fund: bool) -> None:
    ticker = row["ticker"]
    isin = _clean_isin(meta.get("isin"))
    sector = normalise_optional_sector(row.get("sector")) or UNKNOWN_LABEL
    if fund:
        # A commodity ETC has no country to look through to; any other fund just lacks data.
        country = COMMODITIES_COUNTRY if derive_asset_class(meta) == COMMODITY else NOT_LOOKED_THROUGH
        exp.not_covered.append({"ticker": ticker, "name": row.get("name") or ticker, "value_gbp": round(value, 2)})
    else:
        country = _security_country(meta, row.get("region"))
        exp.direct_value_gbp += value
    exp.add_country(country, value)
    exp.add_sector(sector, value)
    held = exp.holding(isin or ticker, str(row.get("name") or ticker), isin, "fund" if fund else "security")
    held.name = str(row.get("name") or held.name)
    held.ticker = ticker
    held.direct_value_gbp += value
    held.sources[ticker] = held.sources.get(ticker, 0.0) + value


def _add_row(exp: _Exposure, row: Dict[str, Any]) -> None:
    value = float(row.get("market_value_gbp") or 0.0)
    ticker = row.get("ticker")
    if not value or not ticker:
        return
    if is_cash_instrument(ticker, row.get("instrument_type")):
        exp.cash_value_gbp += value
        exp.add_country(CASH_SECTOR_LABEL, value)
        exp.add_sector(CASH_SECTOR_LABEL, value)
        cash = exp.holding("CASH", CASH_SECTOR_LABEL, None, "cash")
        cash.direct_value_gbp += value
        cash.sources[ticker] = cash.sources.get(ticker, 0.0) + value
        return
    meta = get_instrument_meta(ticker) or {}
    block = usable_look_through(meta)
    if block is not None:
        _add_fund(exp, row, value, block)
    else:
        fund = is_fund({**meta, "instrumentType": meta.get("instrumentType") or row.get("instrument_type")})
        _add_direct(exp, row, value, meta, fund)


def _buckets(weights: Dict[str, float], total: float) -> List[Dict[str, Any]]:
    rows = [
        {"label": label, "value_gbp": round(value, 2), "weight_pct": round(value / total * 100.0, 4) if total else 0.0}
        for label, value in weights.items()
    ]
    return sorted(rows, key=lambda r: r["value_gbp"], reverse=True)


def _remaining_count(listed: int, holdings_count: Any) -> Optional[int]:
    """Holdings a fund has beyond the ``listed`` ones, or ``None`` when its total count is unknown."""
    if not isinstance(holdings_count, (int, float)) or isinstance(holdings_count, bool):
        return None
    return max(int(holdings_count) - listed, 0)


def _other_breakdown(h: _Holding, total: float) -> List[Dict[str, Any]]:
    """The "other in funds" line split by fund, largest first (#11484); sums to the line's value."""
    rows = []
    for ticker, value in sorted(h.sources.items(), key=lambda kv: -kv[1]):
        detail = h.residuals.get(ticker, {})
        listed = int(detail.get("listed_count") or 0)
        # A government-grouped fund lists issuers, not holdings: its remainder is cash/unclassified.
        grouped = bool(detail.get("grouped"))
        rows.append(
            {
                "ticker": ticker,
                "name": detail.get("name") or ticker,
                "value_gbp": round(value, 2),
                "weight_pct": round(value / total * 100.0, 4) if total else 0.0,
                "listed_count": listed,
                "holdings_count": detail.get("holdings_count"),
                "remaining_count": None if grouped else _remaining_count(listed, detail.get("holdings_count")),
                "grouped": grouped,
            }
        )
    return rows


def _holding_row(h: _Holding, total: float) -> Dict[str, Any]:
    row: Dict[str, Any] = {
        "key": h.key,
        "name": h.name,
        "isin": h.isin,
        "ticker": h.ticker,
        "kind": h.kind,
        "value_gbp": round(h.value_gbp, 2),
        "weight_pct": round(h.value_gbp / total * 100.0, 4) if total else 0.0,
        "direct_value_gbp": round(h.direct_value_gbp, 2),
        "via_funds_value_gbp": round(h.via_funds_value_gbp, 2),
        "sources": [
            {"ticker": t, "value_gbp": round(v, 2)} for t, v in sorted(h.sources.items(), key=lambda kv: -kv[1])
        ],
    }
    if h.key == OTHER_FUND_HOLDINGS_KEY:
        row["other_breakdown"] = _other_breakdown(h, total)
    return row


def _smaller_holdings(hidden: List[_Holding]) -> _Holding:
    """One line summing the holdings past the table's limit, so the table still sums to the total (#11484)."""
    rest = _Holding(key=SMALLER_HOLDINGS_KEY, name=SMALLER_HOLDINGS_NAME, isin=None, kind="rest")
    for h in hidden:
        rest.direct_value_gbp += h.direct_value_gbp
        rest.via_funds_value_gbp += h.via_funds_value_gbp
        for ticker, value in h.sources.items():
            rest.sources[ticker] = rest.sources.get(ticker, 0.0) + value
    return rest


def _holding_rows(exp: _Exposure, total: float, limit: int) -> List[Dict[str, Any]]:
    if limit <= 0:
        return []
    ranked = sorted(exp.holdings.values(), key=lambda h: h.value_gbp, reverse=True)
    other = exp.holdings.get(OTHER_FUND_HOLDINGS_KEY)
    listed = [h for h in ranked if h.key != OTHER_FUND_HOLDINGS_KEY]
    rows = [_holding_row(h, total) for h in listed[:limit]]
    hidden = listed[limit:]
    if hidden:
        rows.append({**_holding_row(_smaller_holdings(hidden), total), "count": len(hidden)})
    if other is not None:
        rows.append(_holding_row(other, total))
    return rows


def compute_look_through(portfolio: Dict[str, Any], holdings_limit: int = DEFAULT_HOLDINGS_LIMIT) -> Dict[str, Any]:
    """Look-through exposure of ``portfolio`` (an owner or group portfolio dict)."""
    exp = _Exposure()
    for row in aggregate_by_ticker(portfolio):
        _add_row(exp, row)
    total = sum(exp.countries.values())
    funds_value = sum(f["value_gbp"] for f in exp.funds)
    not_covered_value = sum(f["value_gbp"] for f in exp.not_covered)
    return {
        "total_value_gbp": round(total, 2),
        "countries": _buckets(exp.countries, total),
        "sectors": _buckets(exp.sectors, total),
        "holdings": _holding_rows(exp, total, max(holdings_limit, 0)),
        "coverage": {
            "looked_through_value_gbp": round(funds_value, 2),
            "direct_value_gbp": round(exp.direct_value_gbp, 2),
            "not_covered_value_gbp": round(not_covered_value, 2),
            "cash_value_gbp": round(exp.cash_value_gbp, 2),
            "funds": sorted(exp.funds, key=lambda f: -f["value_gbp"]),
            "not_covered": sorted(exp.not_covered, key=lambda f: -f["value_gbp"]),
        },
    }


def _pct_rows(weights: Dict[str, float]) -> List[Dict[str, Any]]:
    rows = [{"label": label, "weight_pct": round(share * 100.0, 4)} for label, share in weights.items()]
    return sorted(rows, key=lambda r: r["weight_pct"], reverse=True)


def _fund_allocation(base: Dict[str, Any], block: Dict[str, Any], isin: Any) -> Dict[str, Any]:
    return {
        **base,
        "kind": "fund",
        "source": block.get("source"),
        # A manual block (from a fund's own report) records its document URL.
        "source_url": block.get("source_url") or source_page_url(block.get("source"), isin),
        "as_of": block.get("as_of"),
        "fetched": block.get("fetched"),
        "note": block.get("note"),
        "holdings_count": block.get("holdings_count"),
        "asset_mix": block.get("asset_mix"),
        "countries": _pct_rows(_fund_weights(block, "countries")),
        "sectors": _pct_rows(_fund_weights(block, "sectors")),
        "top_holdings": [h for h in block.get("top_holdings") or [] if isinstance(h, dict)],
    }


def instrument_allocation(ticker: str) -> Dict[str, Any]:
    """Country/sector/holding breakdown of one instrument for its Research page (#9974).

    ``kind`` is ``"fund"`` (stored look-through data), ``"security"`` (a single
    share: 100% its own country, sector and holding), ``"fund_uncovered"`` (a
    fund with no look-through data yet) or ``"cash"``.
    """
    meta = get_instrument_meta(ticker) or {}
    name = str(meta.get("name") or ticker)
    sector = normalise_optional_sector(exposure_sector(meta) or meta.get("sector")) or UNKNOWN_LABEL
    base: Dict[str, Any] = {
        "ticker": ticker,
        "name": name,
        "source": None,
        "source_url": None,
        "as_of": None,
        "fetched": None,
        "note": None,
        "holdings_count": None,
    }
    if is_cash_instrument(ticker, meta.get("instrumentType")):
        cash = [{"label": CASH_SECTOR_LABEL, "weight_pct": 100.0}]
        return {**base, "kind": "cash", "asset_mix": None, "countries": cash, "sectors": cash, "top_holdings": []}
    block = usable_look_through(meta)
    if block is not None:
        return _fund_allocation(base, block, meta.get("isin"))
    if is_fund(meta):
        country = COMMODITIES_COUNTRY if derive_asset_class(meta) == COMMODITY else NOT_LOOKED_THROUGH
        return {
            **base,
            "kind": "fund_uncovered",
            "asset_mix": None,
            "countries": [{"label": country, "weight_pct": 100.0}],
            "sectors": [{"label": sector, "weight_pct": 100.0}],
            "top_holdings": [],
        }
    country = _security_country(meta)
    holding = {
        "name": name,
        "isin": _clean_isin(meta.get("isin")),
        "weight_pct": 100.0,
        "country": country,
        "sector": sector,
    }
    return {
        **base,
        "kind": "security",
        "asset_mix": None,
        "countries": [{"label": country, "weight_pct": 100.0}],
        "sectors": [{"label": sector, "weight_pct": 100.0}],
        "top_holdings": [holding],
    }


# (fund meta, its look-through block, matched top holdings, summed weight_pct, matched_by)
_FundMatch = Tuple[Dict[str, Any], Dict[str, Any], List[Dict[str, Any]], float, str]
InstrumentIdentity = Tuple[Optional[str], Set[str]]


def instrument_identity(ticker: str) -> InstrumentIdentity:
    """``(isin, normalised names)`` that fund top holdings are matched against (#11476)."""
    meta = get_instrument_meta(ticker) or {}
    symbol = ticker.rsplit(".", 1)[0]
    names = {n for n in (normalise_holding_name(meta.get("name")), normalise_holding_name(symbol)) if n}
    return _clean_isin(meta.get("isin")), names


def _fund_match(fund_ticker: str, identity: InstrumentIdentity) -> Optional[_FundMatch]:
    """Every top holding of ``fund_ticker`` that is the instrument, with their summed weight.

    Only the ``top_holdings`` list is needed, so a block missing its country
    or sector map still counts here. Every matching row is summed, as the
    Allocation page sums them under one key.
    """
    isin, names = identity
    meta = get_instrument_meta(fund_ticker) or {}
    block = meta.get("look_through")
    if not isinstance(block, dict):
        return None
    matched: List[Dict[str, Any]] = []
    weight = 0.0
    how = set()
    for h, w in _top_holding_parts(block):
        matched_by = top_holding_matches(h, isin, names)
        if matched_by:
            matched.append(h)
            weight += w
            how.add(matched_by)
    if not matched:
        return None
    # Any ISIN-matched row makes the match an ISIN match; "name" only when no row had one.
    return meta, block, matched, weight, "isin" if "isin" in how else "name"


def _indirect_row(holding: Dict[str, Any], account: str, value: float, match: _FundMatch) -> Dict[str, Any]:
    meta, block, matched, weight, matched_by = match
    fund_ticker = str(holding["ticker"]).upper()
    return {
        "account": account,
        "fund_ticker": fund_ticker,
        "fund_name": holding.get("name") or meta.get("name") or fund_ticker,
        "holding_name": ", ".join(str(h.get("name")) for h in matched),
        "matched_by": matched_by,
        "weight_pct": round(weight, 4),
        "fund_value_gbp": round(value, 2),
        "exposure_gbp": round(value * weight / 100.0, 2),
        "top_holdings_count": len(block.get("top_holdings") or []),
        "top_holdings_weight_pct": round(sum(w for _h, w in _top_holding_parts(block)), 4),
        "holdings_count": block.get("holdings_count"),
        "as_of": block.get("as_of"),
        "source": block.get("source"),
        "source_url": block.get("source_url") or source_page_url(block.get("source"), meta.get("isin")),
    }


def fund_holds_instrument(fund_ticker: str, ticker: str, identity: Optional[InstrumentIdentity] = None) -> bool:
    """True when ``fund_ticker``'s stored top holdings include ``ticker`` (a cheap pre-filter).

    Pass ``identity`` (from :func:`instrument_identity`) when checking many funds.
    """
    if fund_ticker.upper() == ticker.upper():
        return False
    return _fund_match(fund_ticker, identity or instrument_identity(ticker.upper())) is not None


def indirect_exposure(portfolio: Dict[str, Any], ticker: str) -> Dict[str, Any]:
    """An owner portfolio's exposure to ``ticker``, direct and through funds' top holdings (#11476).

    ``portfolio`` is a built owner portfolio (``accounts`` of priced
    ``holdings``). Each fund with stored look-through data whose published
    top holdings include the instrument -- matched as the Allocation page
    matches holdings (:func:`top_holding_matches`) -- gives one row per
    account: fund value times the fund's weight in the instrument. Only top
    holdings are published, so the indirect figure can understate.
    """
    target = ticker.upper()
    identity = instrument_identity(target)
    direct = 0.0
    rows: List[Dict[str, Any]] = []
    for acct in portfolio.get("accounts") or []:
        account = str(acct.get("account_type") or "account")
        for h in acct.get("holdings") or []:
            fund_ticker = str(h.get("ticker") or "").upper()
            value = float(h.get("market_value_gbp") or 0.0)
            if not fund_ticker or not value:
                continue
            if fund_ticker == target:
                direct += value
                continue
            match = _fund_match(fund_ticker, identity)
            if match is not None:
                rows.append(_indirect_row(h, account, value, match))
    rows.sort(key=lambda r: -r["exposure_gbp"])
    indirect = sum(r["exposure_gbp"] for r in rows)
    return {
        "direct_value_gbp": round(direct, 2),
        "indirect_value_gbp": round(indirect, 2),
        "total_value_gbp": round(direct + indirect, 2),
        "funds": rows,
    }


class LookThroughRefreshError(ValueError):
    """The instrument cannot be refreshed (unknown, or no ISIN to look it up by)."""


def refresh_instrument_look_through(ticker: str) -> Dict[str, Any]:
    """Fetch ``ticker``'s look-through data now and store it (#9974).

    Sources: the fund provider's own holdings file where supported (#11484),
    then Morningstar, then justETF. A stored ``holdings_grouping`` is kept.

    Returns ``{"updated": bool, "allocation": ...}``; ``updated`` is false when
    no source covers the fund, leaving any stored block untouched. Network and
    source errors propagate (``requests.RequestException`` /
    ``LookThroughFetchError``) for the caller to report.
    """
    meta = get_instrument_meta(ticker)
    if not meta:
        raise LookThroughRefreshError(f"No metadata for {ticker}")
    isin = _clean_isin(meta.get("isin"))
    if not isin:
        raise LookThroughRefreshError(f"{ticker} has no ISIN to look up")
    block = fetch_look_through(isin, meta=meta)
    if block is not None:
        block = keep_hand_set_fields(block, meta.get("look_through"))
        save_instrument_meta(ticker, {**meta, "look_through": block}, sort_keys=False)
    return {"updated": block is not None, "allocation": instrument_allocation(ticker)}
