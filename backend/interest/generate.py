"""Book generated interest on one account, from its own rate and day (#11617).

:func:`generate_interest` is the single path that writes a generated interest
row: the HTTP route (:func:`backend.routes.transactions.generate_account_interest`)
and the scheduled bot both call it, so they cannot disagree about the amount,
the period or the guards.

The guards, in the order they are applied:

* the account must exist and have a rate (or be given one for this booking);
* nothing is booked on a closed account (#12161);
* one generation per account *and period* -- an existing generated row for the
  period means the work is already done, whoever asks again;
* real interest wins -- if the owner's statement already booked ``INTEREST``
  inside the period, nothing is added on top of it;
* a period earns nothing on a balance that is zero or negative. The balance is
  the ledger's: a ``CASH.GBP`` holding no ledger row accounts for is reported as
  such rather than accrued on, because booking a first cash row hands
  ``CASH.GBP`` to the rebuild, which would replace that holding with the
  interest alone.

Only :func:`book_entry` writes, so ``dry_run`` exercises every guard and the
amount without touching the ledger.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date
from typing import Any, Dict, List, Mapping, Optional, Tuple

from backend.common.account_currency import account_currency, is_sterling_account
from backend.common.account_identity import CLOSED_DATE_FIELD, account_metadata
from backend.common.account_models import is_account_file_stem
from backend.common.holdings_rebuild import CASH_TICKER, Replay, drop_future_dated, replay_transactions
from backend.interest.accrual import (
    GENERATED_RATE_FIELD,
    InterestPeriod,
    InterestSettingsError,
    compute_interest_minor,
    find_booked_interest,
    find_generated_interest,
    generated_interest_entry,
    interest_period,
    interest_settings,
    validate_rate,
)
from backend.logging_setup import sanitise_log_value

logger = logging.getLogger(__name__)

#: Outcomes a caller has to tell apart.
BOOKED = "booked"
ALREADY_BOOKED = "already_booked"
SKIPPED = "skipped"
PREVIEWED = "previewed"

#: Why a period earned nothing, as a stable code the route and bot report.
SKIP_NO_BALANCE = "no_cash_balance"
SKIP_CASH_NOT_IN_LEDGER = "cash_not_in_ledger"
# Interest is booked as a ledger row, and the ledger is pounds-only (#11662).
SKIP_NON_STERLING = "non_sterling_account"
SKIP_ROUNDS_TO_ZERO = "rounds_to_zero"
SKIP_REAL_INTEREST = "interest_already_recorded"
SKIP_CLOSED = "account_closed"


class InterestError(Exception):
    """A generation that cannot run at all, with the HTTP status it deserves."""

    def __init__(self, detail: str, status_code: int = 400) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


@dataclass(frozen=True)
class GenerationResult:
    """What one generation did (or would do, when ``dry_run``)."""

    owner: str
    account: str
    status: str
    period_key: str
    period_start: date
    period_end: date
    days: int
    balance_minor: int
    rate_pct: float
    amount_minor: int
    index: Optional[int] = None
    skip_reason: Optional[str] = None
    entry: Optional[Mapping[str, Any]] = None

    @property
    def booked(self) -> bool:
        return self.status == BOOKED

    def as_response(self) -> Dict[str, Any]:
        """The route's JSON body: the row it booked, or why it booked none."""
        payload: Dict[str, Any] = {
            "status": self.status,
            "owner": self.owner,
            "account": self.account,
            "period": self.period_key,
            "period_start": self.period_start.isoformat(),
            "period_end": self.period_end.isoformat(),
            "days": self.days,
            "rate_pct": self.rate_pct,
            "balance_minor": self.balance_minor,
            "amount_minor": self.amount_minor,
        }
        if self.index is not None:
            payload["transaction_id"] = f"{self.owner}:{self.account}:{self.index}"
        if self.skip_reason is not None:
            payload["skip_reason"] = self.skip_reason
        if self.entry is not None:
            payload["transaction"] = dict(self.entry)
        return payload


def account_documents(store: Any, owner: str) -> List[str]:
    """``owner``'s holdings account stems -- not ledgers, not owner-level files."""
    names = (name for name in store.list_owner_files(owner) if name.endswith(".json"))
    return [stem for stem in (name.removesuffix(".json") for name in names) if is_account_file_stem(stem)]


def read_account_document(store: Any, owner: str, account: str) -> Optional[Mapping[str, Any]]:
    """``account``'s holdings document, matched ignoring case; None when absent."""
    for name in dict.fromkeys((account, account.lower())):
        document = store.read_document(owner, f"{name}.json")
        if document is not None:
            return document
    return None


def read_ledger(store: Any, owner: str, account: str) -> List[Mapping[str, Any]]:
    """``account``'s ledger entries, without creating a ledger when it has none."""
    document = store.read_document(owner, f"{account}_transactions.json") or {}
    entries = document.get("transactions")
    return entries if isinstance(entries, list) else []


def generate_interest(
    store: Any,
    owner: str,
    account: str,
    *,
    as_of: Optional[date] = None,
    rate_pct: Optional[float] = None,
    dry_run: bool = False,
) -> GenerationResult:
    """Book (or preview) the interest ``account`` earns for the period to ``as_of``.

    ``account`` is the resolved account file stem. ``rate_pct`` overrides the
    account's stored rate for this one booking, so an owner can model a rate
    change without editing the account first. Raises :class:`InterestError` when
    the account cannot be booked at all; a period with nothing to book is
    reported as :data:`SKIPPED` instead, so a scheduled run stays green.
    """
    document = read_account_document(store, owner, account)
    if document is None:
        raise InterestError("Account not found", status_code=404)
    settings = interest_settings(document)
    rate = _resolve_rate(rate_pct, settings)
    period = interest_period(as_of or date.today(), settings.day)
    if CLOSED_DATE_FIELD in account_metadata(document):
        return _result(owner, account, SKIPPED, period, rate, 0, skip_reason=SKIP_CLOSED)
    if not is_sterling_account(document):
        return _result(owner, account, SKIPPED, period, rate, 0, skip_reason=SKIP_NON_STERLING)
    currency = account_currency(document)

    ledger = read_ledger(store, owner, account)
    if _covering_index(ledger, period) is not None:
        return _covered_result(owner, account, ledger, period, rate)

    replayed = replay_cash(ledger, period.end)
    balance_minor = _balance_minor(replayed)
    if balance_minor <= 0:
        reason = _no_balance_reason(replayed, document)
        return _result(owner, account, SKIPPED, period, rate, balance_minor, skip_reason=reason)
    amount_minor = compute_interest_minor(balance_minor, rate, period.days)
    if amount_minor <= 0:
        return _result(owner, account, SKIPPED, period, rate, balance_minor, skip_reason=SKIP_ROUNDS_TO_ZERO)

    entry = generated_interest_entry(
        account=account, period=period, rate_pct=rate, amount_minor=amount_minor, currency=currency
    )
    if dry_run:
        return _result(owner, account, PREVIEWED, period, rate, balance_minor, entry=entry)
    index, appended = book_entry(store, owner, account, entry, period)
    if not appended:
        return _covered_result(owner, account, read_ledger(store, owner, account), period, rate)
    logger.info(
        "Booked generated interest of %s pence for %s/%s period %s",
        sanitise_log_value(amount_minor),
        sanitise_log_value(owner),
        sanitise_log_value(account),
        sanitise_log_value(period.key),
    )
    return _result(owner, account, BOOKED, period, rate, balance_minor, entry=entry, index=index)


def replay_cash(transactions: List[Mapping[str, Any]], as_of: date) -> Replay:
    """``transactions`` replayed as of ``as_of``, for the cash balance interest accrues on.

    The same replay the holdings rebuild uses, so the interest basis agrees with
    the ``CASH.GBP`` the rebuild writes. Interest rows are cash movers
    themselves, which is why a booked period lifts the next period's balance.
    """
    return replay_transactions(drop_future_dated(transactions, as_of=as_of, warn=False), warn=False)


def _no_balance_reason(replayed: Replay, document: Mapping[str, Any]) -> str:
    """Why there is nothing to accrue on: no cash, or cash the ledger knows nothing of."""
    if replayed.cash_seen:
        return SKIP_NO_BALANCE
    if any(_holds_cash(holding) for holding in document.get("holdings") or []):
        return SKIP_CASH_NOT_IN_LEDGER
    return SKIP_NO_BALANCE


def _holds_cash(holding: Mapping[str, Any]) -> bool:
    """Whether ``holding`` is a positive cash balance; unreadable units are logged and not counted."""
    if str(holding.get("ticker") or "").upper() != CASH_TICKER:
        return False
    try:
        return float(holding.get("units") or 0) > 0
    except (TypeError, ValueError):
        logger.warning("Unreadable cash units in a holdings document: %s", sanitise_log_value(holding.get("units")))
        return False


def _covering_index(ledger: List[Mapping[str, Any]], period: InterestPeriod) -> Optional[int]:
    """Index of the row that already accounts for ``period``'s interest, generated or real."""
    generated = find_generated_interest(ledger, period)
    return generated if generated is not None else find_booked_interest(ledger, period)


def _covered_result(
    owner: str, account: str, ledger: List[Mapping[str, Any]], period: InterestPeriod, rate: float
) -> GenerationResult:
    """The result for a period ``ledger`` already accounts for.

    An already generated period is described by its row: the rate and amount it
    was booked with, and the balance of the ledger without it, rather than
    whatever rate this call asked for.
    """
    index = find_generated_interest(ledger, period)
    if index is None:
        balance_minor = _balance_minor(replay_cash(ledger, period.end))
        return _result(owner, account, SKIPPED, period, rate, balance_minor, skip_reason=SKIP_REAL_INTEREST)
    row = ledger[index]
    balance_minor = _balance_minor(replay_cash(ledger[:index] + ledger[index + 1 :], period.end))
    booked_rate = float(row.get(GENERATED_RATE_FIELD, rate))
    return _result(owner, account, ALREADY_BOOKED, period, booked_rate, balance_minor, row, index=index)


def _balance_minor(replayed: Replay) -> int:
    """The replayed cash balance in whole pence."""
    return int(round(replayed.cash * 100))


def book_entry(
    store: Any, owner: str, account: str, entry: Mapping[str, Any], period: InterestPeriod
) -> Tuple[int, bool]:
    """Append ``entry`` to ``account``'s ledger and rebuild; return ``(index, appended)``.

    The period is checked again while the ledger is held for writing, so of two
    calls that both passed the earlier check only one appends; the other gets
    ``appended=False`` and the index of the row that covers the period. The local
    store locks the file for this; the S3 store has no lock, so there the check
    only narrows the window.

    A failed rebuild removes the row again, the way
    ``backend.routes.transactions._persist_transaction`` keeps a half-written
    transaction out of the ledger.
    """
    store.ensure_owner(owner)
    filename = f"{account}_transactions.json"
    with store.edit_document(
        owner, filename, default={"owner": owner, "account_type": account, "transactions": []}
    ) as data:
        data.setdefault("owner", owner)
        data.setdefault("account_type", account)
        entries = data.get("transactions")
        if not isinstance(entries, list):
            entries = []
            data["transactions"] = entries
        covered = _covering_index(entries, period)
        if covered is not None:
            return_index, appended = covered, False
        else:
            entries.append(dict(entry))
            return_index, appended = len(entries) - 1, True
    if not appended:
        return return_index, False
    try:
        store.rebuild_portfolio(owner, account)
    except Exception:
        _drop_entry(store, owner, filename, entry["external_id"])
        raise
    return return_index, True


def _drop_entry(store: Any, owner: str, filename: str, external_id: str) -> None:
    """Remove the generated row ``external_id``, wherever other writes have left it."""
    with store.edit_document(owner, filename, default={}) as data:
        entries = data.get("transactions")
        if isinstance(entries, list):
            data["transactions"] = [row for row in entries if row.get("external_id") != external_id]


def _resolve_rate(override: Optional[float], settings: Any) -> float:
    """The rate to book at: ``override``, else the account's own."""
    if override is None and settings.rate_pct is None:
        raise InterestError("Account has no interest rate; set one or pass a rate")
    try:
        return validate_rate(override if override is not None else settings.rate_pct)
    except InterestSettingsError as exc:
        raise InterestError(str(exc)) from exc


def _result(
    owner: str,
    account: str,
    status: str,
    period: InterestPeriod,
    rate: float,
    balance_minor: int,
    entry: Optional[Mapping[str, Any]] = None,
    *,
    index: Optional[int] = None,
    skip_reason: Optional[str] = None,
) -> GenerationResult:
    return GenerationResult(
        owner=owner,
        account=account,
        status=status,
        period_key=period.key,
        period_start=period.start,
        period_end=period.end,
        days=period.days,
        balance_minor=balance_minor,
        rate_pct=rate,
        amount_minor=int(entry.get("amount_minor", 0)) if entry is not None else 0,
        index=index,
        skip_reason=skip_reason,
        entry=entry,
    )
