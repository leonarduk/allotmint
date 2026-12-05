"""What each account wrapper allows (#11671).

Rules are effective-dated data with sources (``cash_wrapper_rules.json``). The
code applies two things on its own, which the data explains: cash is only
compared with products eligible for the account's wrapper, and a rule with
``effect: restrict_transfer_to_cash_isa`` takes cash ISA products out of the
comparison for the wrappers it names, from its effective date.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Literal, Optional, Sequence

from pydantic import BaseModel, ConfigDict, Field

from backend.cash_drag.rates import Cited, EligibleWrapper, RateEntry, provider_matches, read_reference
from backend.common.cash_kind import is_isa_account, is_pension_account
from backend.common.pension import is_defined_benefit_account

RULES_FILE = "cash_wrapper_rules.json"

AccountWrapper = Literal["isa_cash", "isa_stocks_and_shares", "isa_unknown", "sipp", "unwrapped", "unsupported"]
Category = Literal["headline", "pension_transfer", "excluded"]

RESTRICT_TO_CASH_ISA = "restrict_transfer_to_cash_isa"
#: ISAs with their own withdrawal rules, which this report does not model.
_UNSUPPORTED_ISA_RE = re.compile(r"lifetime|junior|(?<![a-z])[lj]isa(?![a-z])")


class WrapperRule(Cited):
    id: str = Field(min_length=1)
    applies_to: list[AccountWrapper] = Field(min_length=1)
    title: str = Field(min_length=1)
    text: str = Field(min_length=1)
    effective_from: Optional[date] = None
    effective_to: Optional[date] = None
    effect: Optional[Literal["restrict_transfer_to_cash_isa"]] = None


class RuleSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rules: list[WrapperRule]


@dataclass(frozen=True)
class Verdict:
    category: Category
    reason: Optional[str] = None


def load_rules(data_root: Optional[Path] = None) -> list[WrapperRule]:
    return read_reference(RULES_FILE, data_root, RuleSet)[0].rules


def classify_wrapper(identity: Sequence[str], isa_kind: Optional[str], display_name: str = "") -> AccountWrapper:
    """The wrapper of an account with this ``identity`` (file stem and account type).

    ``display_name`` is free text, so it only ever rules an account out (a
    "Lifetime ISA" kept in ``isa.json``), never decides which wrapper it is.
    """
    names = [name.strip().lower() for name in identity if name and name.strip()]
    every = [*names, display_name.strip().lower()]
    if any(_UNSUPPORTED_ISA_RE.search(name) or is_defined_benefit_account(name) for name in every):
        return "unsupported"
    if any(is_isa_account(name) for name in names):
        if isa_kind == "cash":
            return "isa_cash"
        return "isa_stocks_and_shares" if isa_kind == "stocks_and_shares" else "isa_unknown"
    return "sipp" if any(is_pension_account(name) for name in names) else "unwrapped"


def rate_wrapper(wrapper: AccountWrapper) -> Optional[EligibleWrapper]:
    """The rate-list wrapper an account's cash may be compared within; ``None`` for none."""
    if wrapper.startswith("isa_"):
        return "isa_cash"
    if wrapper == "sipp":
        return "sipp_cash"
    return "unwrapped" if wrapper == "unwrapped" else None


def is_in_force(rule: WrapperRule, on: date) -> bool:
    started = rule.effective_from is None or rule.effective_from <= on
    return started and (rule.effective_to is None or on <= rule.effective_to)


def rules_for(rules: Sequence[WrapperRule], wrapper: AccountWrapper, on: date) -> dict[str, list[dict[str, Any]]]:
    """The rules for ``wrapper`` that are in force ``on`` that date, and those still to come."""
    mine = [rule for rule in rules if wrapper in rule.applies_to]
    upcoming = [rule for rule in mine if rule.effective_from is not None and rule.effective_from > on]
    return {
        "in_force": [rule.model_dump(mode="json") for rule in mine if is_in_force(rule, on)],
        "upcoming": [rule.model_dump(mode="json") for rule in sorted(upcoming, key=lambda r: str(r.effective_from))],
    }


def _isa_verdict(
    entry: RateEntry, wrapper: AccountWrapper, provider: Optional[str], rules: Sequence[WrapperRule], on: date
) -> Verdict:
    restricted = any(
        rule.effect == RESTRICT_TO_CASH_ISA and wrapper in rule.applies_to and is_in_force(rule, on) for rule in rules
    )
    if restricted:
        return Verdict("excluded", "transfer_restricted")
    if provider_matches(provider, entry.provider, entry.provider_aliases):
        return Verdict("headline")
    if entry.accepts_transfers_in is None:
        return Verdict("excluded", "transfers_in_unknown")
    return Verdict("headline") if entry.accepts_transfers_in else Verdict("excluded", "no_transfers_in")


def wrapper_verdict(
    entry: RateEntry, wrapper: AccountWrapper, provider: Optional[str], rules: Sequence[WrapperRule], on: date
) -> Optional[Verdict]:
    """How ``entry`` relates to cash in an account of ``wrapper``.

    ``None`` when the wrapper does not allow the comparison at all, so the
    entry must not be shown against the account.
    """
    eligible = rate_wrapper(wrapper)
    if eligible is None or eligible not in entry.eligible_wrappers:
        return None
    if eligible == "isa_cash":
        return _isa_verdict(entry, wrapper, provider, rules, on)
    if eligible == "sipp_cash" and not provider_matches(provider, entry.provider, entry.provider_aliases):
        # Not known to be inside this pension: reaching it means a pension transfer.
        return Verdict("pension_transfer", "pension_transfer")
    return Verdict("headline")
