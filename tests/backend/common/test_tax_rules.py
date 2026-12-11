"""The rules table itself and the copy the frontend reads (#12099)."""

from __future__ import annotations

import dataclasses
import datetime as dt

import pytest

from backend.common.tax_rules import CURRENT_RULES, Rule
from scripts import generate_tax_rules_ts as generator

_VALUES = {
    field.name: getattr(CURRENT_RULES, field.name)
    for field in dataclasses.fields(CURRENT_RULES)
    if isinstance(getattr(CURRENT_RULES, field.name), Rule)
}


def test_generated_frontend_copy_is_current() -> None:
    committed = generator.OUTPUT.read_text(encoding="utf-8")
    assert committed == generator.render(CURRENT_RULES), "run python scripts/generate_tax_rules_ts.py"


def test_check_mode_flags_a_stale_copy_without_writing(tmp_path, monkeypatch, capsys) -> None:
    stale = tmp_path / "taxRules.generated.ts"
    stale.write_text("// old\n", encoding="utf-8")
    monkeypatch.setattr(generator, "OUTPUT", stale)

    assert generator.main(["--check"]) == 1
    assert "out of date" in capsys.readouterr().err
    assert stale.read_text(encoding="utf-8") == "// old\n"


def test_check_mode_accepts_a_windows_checkout(tmp_path, monkeypatch) -> None:
    """``core.autocrlf`` rewrites line endings; reading as text undoes that."""
    copy = tmp_path / "taxRules.generated.ts"
    copy.write_bytes(generator.render(CURRENT_RULES).replace("\n", "\r\n").encode("utf-8"))
    monkeypatch.setattr(generator, "OUTPUT", copy)

    assert generator.main(["--check"]) == 0


@pytest.mark.parametrize("name", _VALUES)
def test_each_value_carries_its_source_and_tax_year(name: str) -> None:
    rule = _VALUES[name]
    assert rule.tax_year == CURRENT_RULES.tax_year
    assert rule.source.startswith(("https://www.gov.uk/", "https://www.legislation.gov.uk/"))


def test_table_covers_one_uk_tax_year() -> None:
    first, last = CURRENT_RULES.first_day, CURRENT_RULES.last_day
    assert (first.month, first.day) == (4, 6)
    assert last == first.replace(year=first.year + 1) - dt.timedelta(days=1)
    assert CURRENT_RULES.tax_year == f"{first.year}/{last.year % 100:02d}"


def test_annual_state_pension_is_fifty_two_weeks() -> None:
    weekly = CURRENT_RULES.full_new_state_pension_weekly_gbp.value
    assert CURRENT_RULES.full_new_state_pension_annual_gbp.value == round(weekly * 52)


def test_allowance_engine_uses_the_same_limits() -> None:
    """The private package keeps its own ISA and pension limits; they must match."""
    allowances = pytest.importorskip("allotmint_pro.allowances")
    info = getattr(allowances, "annual_allowance_info", None)
    if info is None:
        pytest.skip("installed allotmint_pro predates annual_allowance_info")
    year = CURRENT_RULES.first_day.year
    label = f"{year}-{year + 1}"
    assert info("ISA", label)["limit_gbp"] == CURRENT_RULES.isa_annual_limit_gbp.value
    assert info("pension", label)["limit_gbp"] == CURRENT_RULES.pension_annual_allowance_gbp.value
