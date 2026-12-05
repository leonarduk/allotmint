"""Wrapper rules: what may be compared with what, and from when (#11671)."""

from datetime import date
from typing import Any

import pytest

from backend.cash_drag.rates import RateEntry, load_rate_list
from backend.cash_drag.report import build_report
from backend.cash_drag.rules import classify_wrapper, load_rules, rules_for, wrapper_verdict

from .conftest import OWNER, TODAY, Household, rate

CHANGE = date(2027, 4, 6)
ALL_RATES = [
    rate("isa", 4.0, ["isa_cash"], accepts_transfers_in=True),
    rate("isa-closed", 6.0, ["isa_cash"], accepts_transfers_in=False),
    rate("pension-elsewhere", 5.0, ["sipp_cash"]),
    rate("pension-own", 3.0, ["sipp_cash"], provider="Example Pensions"),
    rate("saver", 7.0, ["unwrapped"]),
]


def rows(household: Household, **kwargs: Any) -> dict[str, dict[str, Any]]:
    kwargs.setdefault("as_of", TODAY)
    kwargs.setdefault("providers", {"example-pensions": "Example Pensions"})
    return {row["account_id"]: row for row in build_report(OWNER, household.accounts_root, **kwargs)["accounts"]}


def categories(row: dict[str, Any]) -> dict[str, str]:
    return {candidate["id"]: candidate["category"] for candidate in row["candidates"]}


@pytest.mark.parametrize(
    "identity,kind,display,expected",
    [
        (["isa", "ISA"], "cash", "", "isa_cash"),
        (["isa-2", "ISA"], "stocks_and_shares", "", "isa_stocks_and_shares"),
        (["isa", "ISA"], None, "", "isa_unknown"),
        (["isa", "ISA"], None, "Lifetime ISA", "unsupported"),
        (["jisa", "JISA"], None, "", "unsupported"),
        (["sipp", "SIPP"], None, "", "sipp"),
        (["savings", "SAVINGS"], None, "Visa float", "unwrapped"),
    ],
)
def test_wrapper_classification(identity, kind, display, expected):
    assert classify_wrapper(identity, kind, display) == expected


def test_each_wrapper_only_sees_its_own_products(household):
    household.account("isa", 10_000, interest_rate=1.0, isa_kind="cash")
    household.account("sipp", 10_000, interest_rate=1.0, provider_id="example-pensions")
    household.account("savings", 10_000, interest_rate=1.0)
    household.rates(ALL_RATES)

    result = rows(household)

    assert categories(result["isa"]) == {"isa": "headline", "isa-closed": "excluded"}
    assert categories(result["sipp"]) == {"pension-own": "headline", "pension-elsewhere": "pension_transfer"}
    assert categories(result["savings"]) == {"saver": "headline"}
    assert result["isa"]["difference_gbp"] == 300.0
    # A better rate in another pension is listed but never counted.
    assert result["sipp"]["difference_gbp"] == 200.0


def test_pension_with_no_known_provider_counts_nothing(household):
    household.account("sipp", 10_000, interest_rate=1.0)
    household.rates(ALL_RATES)

    row = rows(household)["sipp"]

    assert set(categories(row).values()) == {"pension_transfer"}
    assert row["difference_gbp"] is None


@pytest.mark.parametrize(
    "accepts,provider,reason",
    [(None, None, "transfers_in_unknown"), (False, None, "no_transfers_in"), (False, "Example Bank", None)],
)
def test_isa_transfers_in(accepts, provider, reason):
    entry = RateEntry.model_validate(rate("isa", 4.0, ["isa_cash"], accepts_transfers_in=accepts))

    verdict = wrapper_verdict(entry, "isa_cash", provider, load_rules(), TODAY)

    assert verdict is not None
    assert verdict.reason == reason
    assert verdict.category == ("excluded" if reason else "headline")


@pytest.mark.parametrize("kind", ["stocks_and_shares", None])
def test_transfers_into_cash_isas_are_restricted_from_april_2027(household, kind):
    extra = {"isa_kind": kind} if kind else {}
    household.account("isa", 10_000, interest_rate=1.0, **extra)
    household.rates([rate("isa", 4.0, ["isa_cash"], accepts_transfers_in=True, as_of="2027-04-01")])

    before = rows(household, as_of=date(2027, 4, 5))["isa"]
    after = rows(household, as_of=CHANGE)["isa"]

    assert before["difference_gbp"] == 300.0
    assert "isa-transfer-restriction-2027" in [rule["id"] for rule in before["rules"]["upcoming"]]
    assert after["difference_gbp"] is None
    assert after["candidates"][0]["reason"] == "transfer_restricted"
    assert "isa-transfer-restriction-2027" in [rule["id"] for rule in after["rules"]["in_force"]]


def test_a_cash_isa_is_not_restricted(household):
    household.account("isa", 10_000, interest_rate=1.0, isa_kind="cash")
    household.rates([rate("isa", 4.0, ["isa_cash"], accepts_transfers_in=True, as_of="2027-04-01")])

    assert rows(household, as_of=CHANGE)["isa"]["difference_gbp"] == 300.0


def test_pension_and_unwrapped_accounts_have_no_isa_rules():
    rules = load_rules()
    for wrapper in ("sipp", "unwrapped"):
        found = rules_for(rules, wrapper, TODAY)
        assert not [rule for rule in [*found["in_force"], *found["upcoming"]] if rule["id"].startswith("isa")]


def test_shipped_reference_files_are_cited_and_dated():
    rate_list, overridden = load_rate_list(None)
    entries = [*rate_list.rates, *rate_list.platform_rates, *load_rules()]

    assert not overridden
    assert entries
    assert all(entry.source_url.startswith("https://") and entry.as_of for entry in entries)
    assert not any(getattr(entry, "example", False) for entry in entries)
