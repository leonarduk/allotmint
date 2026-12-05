import json
from datetime import date

import pytest

from backend.config import config
from backend.trading_costs import tariffs
from backend.trading_costs.tariffs import (
    TariffError,
    banded_charge,
    dealing_fee,
    load_tariff_book,
    parse_book,
)

from .fictional import book, entry


def test_a_date_either_side_of_a_change_finds_the_matching_tariff():
    two = book(
        entry("old", effective_from="2024-01-01", effective_to="2024-06-30"),
        entry("new", effective_from="2024-07-01"),
    )

    assert two.find("acme", "ISA", date(2024, 6, 30), None).id == "old"
    assert two.find("acme", "ISA", date(2024, 7, 1), None).id == "new"
    assert two.find("acme", "ISA", date(2023, 12, 31), None) is None


def test_overlapping_entries_are_refused():
    with pytest.raises(TariffError, match="same dates"):
        book(entry("a"), entry("b", effective_from="2024-01-01"))


@pytest.mark.parametrize("missing", ["source_url", "as_of", "verified_by", "effective_from"])
def test_an_entry_without_provenance_is_refused(missing):
    broken = entry("a")
    del broken[missing]

    with pytest.raises(TariffError):
        parse_book({"tariffs": [broken]}, "test")


def test_a_negative_charge_is_refused():
    with pytest.raises(TariffError, match="negative"):
        book(entry("a", fx={"bands": [{"up_to_gbp": None, "rate_pct": -1}]}))


def test_an_entry_without_a_plan_may_not_overlap_a_named_plan():
    with pytest.raises(TariffError, match="same dates"):
        book(entry("a"), entry("b", plan="Fictional Plus"))


@pytest.mark.parametrize(
    "ceilings",
    [[None, 1000], [2000, 1000, None], [1000, 1000, None], [1000], []],
)
def test_band_tables_that_are_out_of_order_or_closed_are_refused(ceilings):
    bands = [{"up_to_gbp": ceiling, "rate_pct": 1.0} for ceiling in ceilings]

    with pytest.raises(TariffError, match="bands"):
        book(entry("a", fx={"bands": bands}))


def test_banded_charge_applies_each_rate_to_its_slice_only():
    bands = [{"up_to_gbp": 1000, "rate_pct": 2.0}, {"up_to_gbp": None, "rate_pct": 1.0}]

    assert banded_charge(bands, 500) == pytest.approx(10)
    assert banded_charge(bands, 3000) == pytest.approx(40)


def test_a_frequency_tier_that_depends_on_unclassified_deals_is_unknown():
    tiers = [{"min_prior_month_deals": 0, "fee_gbp": 10}, {"min_prior_month_deals": 5, "fee_gbp": 4}]
    tariff = book(entry("a", dealing={"uk": tiers})).tariffs[0]

    assert dealing_fee(tariff, "exchange_traded", "uk", (5, 7)) == (4.0, None)
    assert dealing_fee(tariff, "exchange_traded", "uk", (4, 5)) == (None, "frequency_tier_uncertain")


def test_stale_after_the_configured_age():
    one = book(entry("a", as_of="2025-01-01"))

    assert not one.is_stale(one.tariffs[0], date(2025, 4, 11))
    assert one.is_stale(one.tariffs[0], date(2025, 4, 12))


def test_the_data_root_file_overrides_the_bundled_one(tmp_path, monkeypatch):
    target = tmp_path / "reference" / "platform_tariffs.json"
    target.parent.mkdir()
    target.write_text(json.dumps({"tariffs": [entry("override")]}), encoding="utf-8")
    monkeypatch.setattr(config, "data_root", tmp_path)

    loaded = load_tariff_book()

    assert (loaded.origin, [t.id for t in loaded.tariffs]) == ("data_root", ["override"])


def test_a_broken_override_is_an_error_not_a_silent_fallback(tmp_path, monkeypatch):
    target = tmp_path / "reference" / "platform_tariffs.json"
    target.parent.mkdir()
    target.write_text("{not json", encoding="utf-8")
    monkeypatch.setattr(config, "data_root", tmp_path)

    with pytest.raises(TariffError):
        load_tariff_book()


def test_the_bundled_file_loads_with_four_sourced_platforms():
    loaded = load_tariff_book(tariffs.BUNDLED_TARIFF_PATH)

    assert len(loaded.platforms()) >= 4
    assert all(t.source_url.startswith("https://") and t.as_of for t in loaded.tariffs)
    assert all(t.raw.get("effective_from_basis") for t in loaded.tariffs)
