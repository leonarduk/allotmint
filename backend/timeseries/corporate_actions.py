"""Per-instrument store of dividends and splits (#9340).

Cached ``timeseries/meta`` prices are the traded price: Yahoo is called with
``auto_adjust=False`` (see ``fetch_yahoo_timeseries``), so ``Close`` is never
re-based when a dividend is paid. Total return is derived from those prices
plus the dividends kept here (``backend.timeseries.total_return``), never
stored as ``Close``.

Layout, under the timeseries cache base (``<data root>/timeseries``)::

    corporate_actions/<SYMBOL>_<EXCHANGE>.parquet

one row per event, keyed on ``(Date, Action)``:

``Date``
    Ex-date (``datetime64[ms]``, no time zone).
``Action``
    ``dividend``, ``split`` or ``capital_gain``.
``Value``
    Dividend/capital gain: cash per share in the units of the price series
    (``Currency``); Yahoo reports them in the same units it quotes
    ``Close`` in, which is what makes price + dividend arithmetic valid.
    Split: shares after per share before (``2.0`` for a 2-for-1).
``Currency``
    Price currency reported by the provider (``GBP``, ``GBp``, ``USD``...),
    or empty when unknown.
``Source``
    Provider label, e.g. ``Yahoo``.

Rows are filled from the same Yahoo ``history`` call that fetches prices,
so no request path ever makes an extra network call for them. Writes merge
incrementally (fetched rows win per key) and are skipped when nothing
changes. A fetched dividend that repeats a kept one under another ex-date a
few days away is dropped (#10926). Known limitation: a genuinely separate
payment within ``_TWIN_MAX_DAYS`` of another and within ``_TWIN_REL_TOL`` of
its value (e.g. a same-sized special right after a regular dividend) is
indistinguishable from a twin and is dropped too, with an INFO log line;
series paying that often as a cadence (see ``_is_frequent_payer``) are exempt.

A successful fetch writes the file even when it found no events (#9567), so
"checked: none paid" is told apart from "never checked" (no file). The file
then records the date its events are confirmed complete from
(``confirmed_from``, kept in the parquet's pandas metadata, ``DataFrame.attrs``):
the start of the earliest fetch window merged into it, or the first day the
provider returned prices for when that is later. Fetch windows run up
to the day of the fetch and the rolling cache fetches contiguously, so the
events from that date on are the full set. A file with no dividends is a
confirmed non-payer only from ``confirmed_from``; a rolling fetch over the
last few days confirms just those days. A file written before #9567 has no
``confirmed_from``; its coverage stays unknown.
"""

from __future__ import annotations

import logging
import os
import re
import tempfile
from datetime import date, datetime
from pathlib import Path

import numpy as np
import pandas as pd

from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

ACTIONS_DIR = "corporate_actions"
ACTION_COLUMNS = ["Date", "Action", "Value", "Currency", "Source"]

# Ticker/exchange identifiers become a file name: allowlist them so a caller
# cannot steer the path outside ``corporate_actions/`` (``..``, separators).
_SAFE_IDENTIFIER_RE = re.compile(r"[A-Z0-9][A-Z0-9._-]{0,19}")

# ``DataFrame.attrs`` key: ISO date the stored events are complete from.
CONFIRMED_FROM = "confirmed_from"

DIVIDEND = "dividend"
SPLIT = "split"
CAPITAL_GAIN = "capital_gain"

# Two dividends this close, with values this close (relative), are one
# payment reported under two ex-dates (#10926). Real back-to-back payments
# (a special beside a regular dividend) differ in value; monthly payers are
# ~28+ days apart.
_TWIN_MAX_DAYS = 10
_TWIN_REL_TOL = 0.01

# yfinance ``history(actions=True)`` column -> stored ``Action``.
_YAHOO_ACTION_COLUMNS = {
    "Dividends": DIVIDEND,
    "Stock Splits": SPLIT,
    "Capital Gains": CAPITAL_GAIN,
}


class UnreadableActionsError(RuntimeError):
    """A corporate-actions file exists, or may exist, but could not be read."""


def empty_actions() -> pd.DataFrame:
    frame = pd.DataFrame({col: pd.Series(dtype="object") for col in ACTION_COLUMNS})
    frame["Date"] = pd.Series(dtype="datetime64[ms]")
    frame["Value"] = pd.Series(dtype="float64")
    return frame


def _naive_dates(values) -> pd.Series:
    dates = pd.to_datetime(pd.Series(values))
    if getattr(dates.dt, "tz", None) is not None:
        # Exchange-local midnight -> that calendar day; converting to UTC
        # first would move London summer dates back a day.
        dates = dates.dt.tz_localize(None)
    return dates.dt.normalize().astype("datetime64[ms]")


def actions_from_history(
    raw: pd.DataFrame,
    *,
    currency: str | None,
    source: str,
    window_start: "str | date | datetime | pd.Timestamp | None" = None,
) -> pd.DataFrame:
    """Return the non-zero dividend/split/capital-gain events in a yfinance history frame.

    With ``window_start`` (the start the history was requested from), a frame
    that carries Yahoo's ``Dividends`` column also records that it is the
    complete set of events from the later of that date and the first price
    row (``attrs[CONFIRMED_FROM]``), even when it is empty: the provider says
    nothing about days before the history it has. A frame without that column
    confirms nothing.
    """
    if raw is None or raw.empty:
        return empty_actions()
    actions = _events_in_history(raw, currency=currency, source=source)
    if window_start is not None and "Dividends" in raw.columns:
        first_row = _naive_dates(raw.reset_index().iloc[:, 0]).min()
        actions.attrs[CONFIRMED_FROM] = max(_iso_day(window_start), _iso_day(first_row))
    return actions


def _events_in_history(raw: pd.DataFrame, *, currency: str | None, source: str) -> pd.DataFrame:
    frame = raw.reset_index()
    date_col = "Date" if "Date" in frame.columns else frame.columns[0]
    parts = []
    for column, action in _YAHOO_ACTION_COLUMNS.items():
        if column not in frame.columns:
            continue
        values = pd.to_numeric(frame[column], errors="coerce")
        hits = values.notna() & (values != 0)
        if not hits.any():
            continue
        parts.append(
            pd.DataFrame(
                {
                    "Date": _naive_dates(frame.loc[hits, date_col]).to_numpy(),
                    "Action": action,
                    "Value": values[hits].astype(float).to_numpy(),
                    "Currency": currency or "",
                    "Source": source,
                }
            )
        )
    if not parts:
        return empty_actions()
    return _normalise(pd.concat(parts, ignore_index=True))


def _normalise(frame: pd.DataFrame) -> pd.DataFrame:
    frame = frame.reindex(columns=ACTION_COLUMNS)
    frame["Date"] = _naive_dates(frame["Date"]).to_numpy()
    frame["Value"] = pd.to_numeric(frame["Value"], errors="coerce").astype(float)
    frame["Action"] = frame["Action"].astype(str)
    frame["Currency"] = frame["Currency"].fillna("").astype(str)
    frame["Source"] = frame["Source"].fillna("").astype(str)
    frame = frame.loc[frame["Value"].notna()]
    frame = frame.drop_duplicates(subset=["Date", "Action"], keep="last")
    return frame.sort_values(["Date", "Action"]).reset_index(drop=True)


def _iso_day(value: "str | date | datetime | pd.Timestamp") -> str:
    stamp = pd.Timestamp(value)
    if stamp.tzinfo is not None:
        stamp = stamp.tz_localize(None)
    return stamp.normalize().date().isoformat()


def _confirmed_day(attrs: dict, origin: str) -> pd.Timestamp | None:
    """``attrs[CONFIRMED_FROM]`` as a day; ``None`` when absent or unparseable (logged)."""
    value = attrs.get(CONFIRMED_FROM)
    if value is None or value == "":
        return None
    try:
        return pd.Timestamp(_iso_day(value))
    except (TypeError, ValueError) as exc:
        logger.warning(
            "Ignoring unreadable confirmed_from in %s: %s",
            sanitise_log_value(origin),
            sanitise_log_value(exc),
        )
        return None


def _safe_identifier(value: str) -> str:
    cleaned = str(value).strip().upper()
    if not _SAFE_IDENTIFIER_RE.fullmatch(cleaned):
        raise ValueError(f"Unsafe ticker/exchange identifier: {sanitise_log_value(value)!r}")
    return cleaned


def _actions_root(base: str | None) -> str:
    """The store's directory: an ``s3://`` prefix, or a normalised local directory."""
    if base is None:
        # Lazy: ``cache`` imports the fetchers, which import this module.
        from backend.timeseries.cache import _cache_path

        root = _cache_path(ACTIONS_DIR)
    elif base.startswith("s3://"):
        root = "/".join([base.rstrip("/"), ACTIONS_DIR])
    else:
        root = str(Path(base, ACTIONS_DIR))
    return root.rstrip("/") if root.startswith("s3://") else os.path.normpath(root)


def _actions_filename(ticker: str, exchange: str) -> str:
    return f"{_safe_identifier(ticker)}_{_safe_identifier(exchange)}.parquet"


def corporate_actions_path(ticker: str, exchange: str, *, base: str | None = None) -> str:
    """Path of the actions file for ``ticker``/``exchange`` (same stem as its meta file).

    Raises ``ValueError`` for an identifier that is not a plain ticker/exchange code,
    or a local path that would escape the store directory.
    """
    root = _actions_root(base)
    name = _actions_filename(ticker, exchange)
    if root.startswith("s3://"):
        return f"{root}/{name}"
    path = os.path.normpath(os.path.join(root, name))
    if not path.startswith(root + os.sep):
        raise ValueError(f"Corporate actions path escapes {sanitise_log_value(root)!r}")
    return path


def load_corporate_actions(ticker: str, exchange: str, *, base: str | None = None) -> pd.DataFrame:
    """Stored events for ``ticker``/``exchange``; empty when none are stored."""
    actions = _read_actions(ticker, exchange, base=base)
    return empty_actions() if actions is None else actions


def _read_actions(ticker: str, exchange: str, *, base: str | None = None) -> pd.DataFrame | None:
    """Stored events, or ``None`` when there is no readable file (absent or unreadable).

    For readers only: a writer must tell the two apart, see :func:`_read_stored_actions`.
    """
    try:
        return _read_stored_actions(ticker, exchange, base=base)
    except UnreadableActionsError as exc:
        logger.warning("%s", sanitise_log_value(exc))
        return None


def _read_stored_actions(ticker: str, exchange: str, *, base: str | None = None) -> pd.DataFrame | None:
    """Stored events, or ``None`` only when there is no file.

    Raises :class:`UnreadableActionsError` for any other read failure, so that a
    writer never mistakes stored history for none and replaces it (#11524).
    A file's ``confirmed_from`` comes back as ``attrs[CONFIRMED_FROM]`` (a ``Timestamp``).
    """
    root = _actions_root(base)
    name = _actions_filename(ticker, exchange)
    if root.startswith("s3://"):
        path = f"{root}/{name}"
    else:
        # Normalise and confine in the same function as the read, so path-injection
        # analysis (CodeQL py/path-injection) sees the guard on the value it reads.
        path = os.path.normpath(os.path.join(root, name))
        if not path.startswith(root + os.sep):
            raise ValueError(f"Corporate actions path escapes {sanitise_log_value(root)!r}")
    try:
        frame = pd.read_parquet(path)
    except FileNotFoundError:
        return None
    except Exception as exc:
        raise UnreadableActionsError(
            f"Could not read corporate actions {sanitise_log_value(path)}: {sanitise_log_value(exc)}"
        ) from exc
    confirmed = _confirmed_day(frame.attrs, path)
    actions = _normalise(frame)
    actions.attrs = {} if confirmed is None else {CONFIRMED_FROM: confirmed}
    return actions


def load_dividends(ticker: str, exchange: str, *, base: str | None = None) -> pd.Series:
    """Cash dividend per share indexed by ex-date (summed when two share a date)."""
    actions = load_corporate_actions(ticker, exchange, base=base)
    return dividends_series(actions)


def stored_dividends(ticker: str, exchange: str, *, base: str | None = None) -> pd.Series | None:
    """Dividends for ``ticker``/``exchange``, or ``None`` when no actions file is stored.

    Unlike :func:`load_dividends`, this tells "no file" (dividend history
    unknown) apart from "a file with no dividends" (an empty series: none
    paid). Total-return consumers must not treat the first as the second.

    The file's ``confirmed_from`` (when it has one) is carried as
    ``attrs[CONFIRMED_FROM]``: an empty series then only means "none paid"
    from that date on (see :func:`dividends_confirmed_from`).
    """
    actions = _read_actions(ticker, exchange, base=base)
    if actions is None:
        return None
    series = dividends_series(actions)
    series.attrs = dict(actions.attrs)
    return series


def dividends_confirmed_from(ticker: str, exchange: str, *, base: str | None = None) -> pd.Timestamp | None:
    """Date the stored events for ``ticker``/``exchange`` are complete from.

    ``None`` when there is no readable file, or the file predates #9567 and so
    does not record which window it covers.
    """
    actions = _read_actions(ticker, exchange, base=base)
    return None if actions is None else actions.attrs.get(CONFIRMED_FROM)


def dividends_series(actions: pd.DataFrame) -> pd.Series:
    rows = actions.loc[actions["Action"] == DIVIDEND]
    series = rows.groupby("Date")["Value"].sum()
    series.index.name = "Date"
    return series.astype(float)


def _is_frequent_payer(dates: pd.Series) -> bool:
    """True when ``dates`` show a cadence within the twin window (e.g. a weekly payer).

    Such a series pays similar amounts days apart for real, so its dividends
    are never collapsed as twins. It needs three short gaps in a row (four
    payments each within the window of the last): twins, however many a
    series has accumulated, are isolated pairs or triples between long gaps.
    """
    gaps = pd.Series(sorted(set(dates))).diff().dt.days.dropna()
    run = 0
    for gap in gaps:
        run = run + 1 if gap <= _TWIN_MAX_DAYS else 0
        if run >= 3:
            return True
    return False


def _twin_of(day: pd.Timestamp, value: float, kept: list[tuple[pd.Timestamp, float]]) -> pd.Timestamp | None:
    """Date of a dividend in ``kept`` on another day that ``(day, value)`` duplicates, if any."""
    for other_day, other_value in kept:
        near = 0 < abs((day - other_day).days) <= _TWIN_MAX_DAYS
        if near and abs(value - other_value) <= _TWIN_REL_TOL * max(abs(value), abs(other_value)):
            return other_day
    return None


def _without_dividend_twins(existing: pd.DataFrame, new: pd.DataFrame, label: str) -> pd.DataFrame:
    """``new`` minus fetched dividends that duplicate one already kept under another ex-date (#10926).

    Yahoo sometimes reports one payment on two ex-dates a few days apart.
    A stored dividend is always kept over its fetched twin, so a refetch
    never moves a stored date; within ``new``, the earlier date is kept.
    A fetched row on a stored dividend's own date is an update, not a twin.
    """
    is_div = new["Action"] == DIVIDEND
    stored = existing.loc[existing["Action"] == DIVIDEND]
    if not is_div.any() or _is_frequent_payer(pd.concat([stored["Date"], new.loc[is_div, "Date"]])):
        return new
    kept = list(zip(stored["Date"], stored["Value"]))
    stored_days = set(stored["Date"])
    drop = []
    for idx, row in new.loc[is_div].iterrows():
        twin = None if row["Date"] in stored_days else _twin_of(row["Date"], row["Value"], kept)
        if twin is None:
            kept.append((row["Date"], row["Value"]))
            continue
        drop.append(idx)
        logger.info(
            "Skipping dividend %s on %s for %s: same payment as the one on %s",
            sanitise_log_value(row["Value"]),
            sanitise_log_value(row["Date"].date().isoformat()),
            sanitise_log_value(label),
            sanitise_log_value(twin.date().isoformat()),
        )
    return new.drop(index=drop).reset_index(drop=True) if drop else new


def merge_actions(existing: pd.DataFrame, new: pd.DataFrame, *, label: str = "") -> tuple[pd.DataFrame, bool]:
    """Merge ``new`` into ``existing`` by ``(Date, Action)``; return ``(merged, changed)``.

    A fetched dividend that duplicates another under a different ex-date is
    dropped (see :func:`_without_dividend_twins`); ``label`` names the
    instrument in that log line.
    """
    if new is None or new.empty:
        return existing, False
    new = _normalise(new)
    if existing.empty:
        return _without_dividend_twins(empty_actions(), new, label), True
    existing = _normalise(existing)
    new = _without_dividend_twins(existing, new, label)
    merged = _normalise(pd.concat([existing, new], ignore_index=True))
    if len(merged) != len(existing):
        return merged, True
    same_keys = (merged[["Date", "Action"]].to_numpy() == existing[["Date", "Action"]].to_numpy()).all()
    same_values = np.isclose(merged["Value"], existing["Value"], rtol=1e-9, atol=0.0).all()
    same_meta = (merged[["Currency", "Source"]].to_numpy() == existing[["Currency", "Source"]].to_numpy()).all()
    return merged, not (same_keys and same_values and same_meta)


def _merged_confirmed_from(stored: pd.DataFrame | None, window_start: pd.Timestamp | None) -> pd.Timestamp | None:
    """``confirmed_from`` after merging a fetch confirmed from ``window_start``.

    A new file takes the window's start. An existing file keeps the earlier of
    the two, except a pre-#9567 file (no ``confirmed_from``), whose coverage
    stays unknown: its earlier rows came from windows nobody recorded.
    """
    if stored is None:
        return window_start
    current = stored.attrs.get(CONFIRMED_FROM)
    if current is None or window_start is None:
        return current
    return min(current, window_start)


def _replace_parquet(frame: pd.DataFrame, path: str, root: str) -> None:
    """Write ``frame`` to ``path`` all-or-nothing (#9398).

    The parquet goes to a temp file beside ``path`` (same filesystem) and is
    then swapped in with ``os.replace``, so a failed write leaves the stored
    file untouched rather than truncated, and removes the temp file.

    ``path`` is normalised and confined to ``root`` again here, in the function
    that writes it, so path-injection analysis (CodeQL py/path-injection) sees
    the guard on the value it writes (see ``load_corporate_actions``).
    """
    path = os.path.normpath(path)
    if not path.startswith(root + os.sep):
        raise ValueError(f"Corporate actions path escapes {sanitise_log_value(root)!r}")
    fd, tmp_path = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".", suffix=".parquet.tmp")
    os.close(fd)
    try:
        frame.to_parquet(tmp_path, index=False)
        os.replace(tmp_path, path)
    except BaseException:
        Path(tmp_path).unlink(missing_ok=True)
        raise


def record_corporate_actions(
    ticker: str,
    exchange: str,
    actions: pd.DataFrame,
    *,
    base: str | None = None,
) -> bool:
    """Merge fetched ``actions`` into the store; return ``True`` when the file was written.

    ``actions.attrs[CONFIRMED_FROM]`` (set by :func:`actions_from_history` for a
    successful fetch) marks the frame as the complete set of events from that
    date. Then even an empty frame writes the file (an empty, correctly typed
    one when none is stored yet), so a confirmed non-payer is not read as
    "dividend history unknown". Without it an empty frame writes nothing.

    Raises :class:`UnreadableActionsError`, writing nothing, when the stored
    file cannot be read. A corrupt file therefore stays until it is repaired.
    """
    if actions is None:
        return False
    window_start = _confirmed_day(actions.attrs, "fetched actions")
    if actions.empty and window_start is None:
        return False
    stored = _read_stored_actions(ticker, exchange, base=base)
    existing = empty_actions() if stored is None else stored
    merged, changed = merge_actions(existing, actions, label=f"{ticker}.{exchange}")
    confirmed = _merged_confirmed_from(stored, window_start)
    if not (changed or stored is None or confirmed != existing.attrs.get(CONFIRMED_FROM)):
        return False
    merged = merged.copy()
    merged.attrs = {} if confirmed is None else {CONFIRMED_FROM: confirmed.date().isoformat()}
    root = _actions_root(base)
    name = _actions_filename(ticker, exchange)
    if root.startswith("s3://"):
        path = f"{root}/{name}"
    else:
        # Normalise and confine in the same function as the write (see load_corporate_actions).
        path = os.path.normpath(os.path.join(root, name))
        if not path.startswith(root + os.sep):
            raise ValueError(f"Corporate actions path escapes {sanitise_log_value(root)!r}")
        os.makedirs(root, exist_ok=True)
    if path.startswith("s3://"):
        # An S3 PUT is all-or-nothing already; there is no rename to make it atomic.
        merged.to_parquet(path, index=False)
    else:
        _replace_parquet(merged, path, root)
    logger.info(
        "Stored %s corporate action(s) for %s.%s",
        sanitise_log_value(len(merged)),
        sanitise_log_value(ticker),
        sanitise_log_value(exchange),
    )
    return True
