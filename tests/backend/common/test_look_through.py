"""Look-through exposure across funds and direct holdings (#9974)."""

import pytest

from backend.common import look_through

FUND_BLOCK = {
    "source": "morningstar",
    "as_of": "2026-08-31",
    "countries": {"United States": 60.0, "United Kingdom": 40.0},
    "sectors": {"Information Technology": 50.0, "Financials": 50.0},
    "top_holdings": [
        {"name": "Microsoft Corp", "isin": "US5949181045", "weight_pct": 10.0},
        {"name": "HSBC Holdings", "isin": "GB0005405286", "weight_pct": 5.0},
    ],
    "holdings_count": 1000,
}

META = {
    "WRLD.L": {"name": "World ETF", "instrumentType": "ETF", "isin": "IE00B0000001", "look_through": FUND_BLOCK},
    "MSFT.N": {"name": "Microsoft", "instrumentType": "EQUITY", "isin": "US5949181045"},
    "INFRA.L": {"name": "Infra Trust", "instrumentType": "Investment Trust", "isin": "GB00B0000002"},
    "GOLD.L": {"name": "Physical Gold", "instrumentType": "ETC", "asset_class": "commodity", "isin": "JE00B0000003"},
}


def _rows(*rows):
    return [
        {"ticker": t, "name": META.get(t, {}).get("name", t), "market_value_gbp": v, "sector": s, "region": r}
        for t, v, s, r in rows
    ]


@pytest.fixture
def portfolio(monkeypatch):
    def _set(*rows):
        monkeypatch.setattr(look_through, "aggregate_by_ticker", lambda _p: _rows(*rows))
        return look_through.compute_look_through({"accounts": []})

    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: META.get(t, {}))
    return _set


def _by_label(buckets):
    return {b["label"]: b["value_gbp"] for b in buckets}


def test_fund_is_split_by_its_country_and_sector_weights(portfolio):
    result = portfolio(("WRLD.L", 1000.0, "Multi-sector", "Europe"))

    assert _by_label(result["countries"]) == {"United States": 600.0, "United Kingdom": 400.0}
    assert _by_label(result["sectors"]) == {"Information Technology": 500.0, "Financials": 500.0}
    assert result["coverage"]["looked_through_value_gbp"] == 1000.0
    assert result["coverage"]["funds"][0]["as_of"] == "2026-08-31"


def test_direct_share_and_fund_holding_combine_by_isin(portfolio):
    result = portfolio(("WRLD.L", 1000.0, "Multi-sector", "Europe"), ("MSFT.N", 200.0, "Technology", "US"))

    msft = next(h for h in result["holdings"] if h["isin"] == "US5949181045")
    assert msft["value_gbp"] == 300.0
    assert msft["direct_value_gbp"] == 200.0
    assert msft["via_funds_value_gbp"] == 100.0
    assert msft["name"] == "Microsoft"
    assert {s["ticker"] for s in msft["sources"]} == {"MSFT.N", "WRLD.L"}
    # The direct share counts to its ISIN country and normalised sector.
    assert _by_label(result["countries"])["United States"] == 800.0
    assert _by_label(result["sectors"])["Information Technology"] == 700.0


def test_unpublished_part_of_fund_is_one_residual_line(portfolio):
    result = portfolio(("WRLD.L", 1000.0, "Multi-sector", "Europe"))

    other = result["holdings"][-1]
    assert other["key"] == look_through.OTHER_FUND_HOLDINGS_KEY
    assert other["value_gbp"] == 850.0
    assert sum(h["value_gbp"] for h in result["holdings"]) == pytest.approx(1000.0)


def test_other_row_is_split_by_fund_largest_first(portfolio, monkeypatch):
    small_block = {
        **FUND_BLOCK,
        "top_holdings": [{"name": "Apple Inc", "isin": "US0378331005", "weight_pct": 40.0}],
        "holdings_count": None,
    }
    meta = {**META, "SMALL.L": {"name": "Small ETF", "instrumentType": "ETF", "look_through": small_block}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))
    result = portfolio(("WRLD.L", 1000.0, "Multi-sector", "Europe"), ("SMALL.L", 500.0, "Equity", "US"))

    other = result["holdings"][-1]
    parts = other["other_breakdown"]
    assert [p["ticker"] for p in parts] == ["WRLD.L", "SMALL.L"]
    assert parts[0] == {
        "ticker": "WRLD.L",
        "name": "World ETF",
        "value_gbp": 850.0,
        "weight_pct": pytest.approx(850.0 / 1500.0 * 100.0, abs=1e-4),
        "listed_count": 2,
        "holdings_count": 1000,
        "remaining_count": 998,
        "grouped": False,
    }
    # A fund with no published total count has no remaining count.
    assert parts[1]["value_gbp"] == 300.0
    assert parts[1]["listed_count"] == 1
    assert parts[1]["remaining_count"] is None
    assert sum(p["value_gbp"] for p in parts) == pytest.approx(other["value_gbp"])


def test_fund_held_in_two_accounts_is_one_breakdown_entry(portfolio, monkeypatch):
    monkeypatch.setattr(
        look_through,
        "aggregate_by_ticker",
        lambda _p: _rows(("WRLD.L", 600.0, "Multi", "EU"), ("WRLD.L", 400.0, "Multi", "EU")),
    )
    result = look_through.compute_look_through({"accounts": []})

    parts = result["holdings"][-1]["other_breakdown"]
    assert [p["ticker"] for p in parts] == ["WRLD.L"]
    assert parts[0]["value_gbp"] == 850.0
    assert parts[0]["listed_count"] == 2


def test_only_the_other_row_carries_a_breakdown(portfolio):
    result = portfolio(("WRLD.L", 1000.0, "Multi-sector", "Europe"))

    assert all("other_breakdown" not in h for h in result["holdings"][:-1])


def test_fund_without_data_keeps_sector_and_is_reported(portfolio):
    result = portfolio(("INFRA.L", 300.0, "Utilities", "United Kingdom"), ("GOLD.L", 50.0, "Commodities", "Jersey"))

    assert _by_label(result["countries"]) == {look_through.NOT_LOOKED_THROUGH: 300.0, "Commodities": 50.0}
    assert _by_label(result["sectors"]) == {"Utilities": 300.0, "Commodities": 50.0}
    assert [f["ticker"] for f in result["coverage"]["not_covered"]] == ["INFRA.L", "GOLD.L"]
    assert result["coverage"]["not_covered_value_gbp"] == 350.0
    infra = next(h for h in result["holdings"] if h["key"] == "GB00B0000002")
    assert infra["kind"] == "fund"


def test_cash_and_totals_reconcile(portfolio):
    result = portfolio(
        ("WRLD.L", 1000.0, "Multi-sector", "Europe"),
        ("MSFT.N", 200.0, "Technology", "US"),
        ("INFRA.L", 300.0, "Utilities", "United Kingdom"),
        ("CASH.GBP", 500.0, "Cash", None),
    )

    total = 2000.0
    assert result["total_value_gbp"] == total
    for key in ("countries", "sectors", "holdings"):
        assert sum(b["value_gbp"] for b in result[key]) == pytest.approx(total), key
    assert sum(b["weight_pct"] for b in result["countries"]) == pytest.approx(100.0)
    assert _by_label(result["countries"])["Cash"] == 500.0
    assert result["coverage"]["cash_value_gbp"] == 500.0
    assert result["coverage"]["direct_value_gbp"] == 200.0


def test_direct_share_without_isin_uses_region_code(portfolio, monkeypatch):
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: {"instrumentType": "EQUITY"})
    result = portfolio(("XYZ.N", 100.0, "Energy", "US"))

    assert _by_label(result["countries"]) == {"United States": 100.0}
    assert result["holdings"][0]["key"] == "XYZ.N"


def test_fund_holdings_over_100pct_are_capped(portfolio, monkeypatch):
    block = {**FUND_BLOCK, "top_holdings": [{"name": "A", "isin": None, "weight_pct": 70.0}] * 2}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: {"isin": "IE00B0000001", "look_through": block})
    result = portfolio(("WRLD.L", 1000.0, None, None))

    assert sum(h["value_gbp"] for h in result["holdings"]) == pytest.approx(1000.0)


def test_block_without_weights_is_ignored():
    assert look_through.usable_look_through({"look_through": {"countries": {}, "sectors": {"X": 1}}}) is None
    assert look_through.usable_look_through({"look_through": "bad"}) is None
    assert look_through.usable_look_through({"look_through": FUND_BLOCK}) is FUND_BLOCK


@pytest.fixture
def meta(monkeypatch):
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: META.get(t, {}))


@pytest.mark.usefixtures("meta")
def test_instrument_allocation_for_fund_uses_look_through():
    result = look_through.instrument_allocation("WRLD.L")

    assert result["kind"] == "fund"
    assert result["source"] == "morningstar"
    assert result["countries"] == [
        {"label": "United States", "weight_pct": 60.0},
        {"label": "United Kingdom", "weight_pct": 40.0},
    ]
    assert result["top_holdings"][0]["isin"] == "US5949181045"


@pytest.mark.usefixtures("meta")
def test_instrument_allocation_for_single_share_is_itself():
    result = look_through.instrument_allocation("MSFT.N")

    assert result["kind"] == "security"
    assert result["countries"] == [{"label": "United States", "weight_pct": 100.0}]
    assert result["top_holdings"] == [
        {
            "name": "Microsoft",
            "isin": "US5949181045",
            "weight_pct": 100.0,
            "country": "United States",
            "sector": look_through.UNKNOWN_LABEL,
        }
    ]


@pytest.mark.usefixtures("meta")
def test_instrument_allocation_for_uncovered_fund_and_cash():
    infra = look_through.instrument_allocation("INFRA.L")
    gold = look_through.instrument_allocation("GOLD.L")
    cash = look_through.instrument_allocation("CASH.GBP")

    assert infra["kind"] == "fund_uncovered"
    assert infra["countries"] == [{"label": look_through.NOT_LOOKED_THROUGH, "weight_pct": 100.0}]
    assert gold["countries"] == [{"label": look_through.COMMODITIES_COUNTRY, "weight_pct": 100.0}]
    assert cash["kind"] == "cash"
    assert cash["top_holdings"] == []


def test_manual_block_keeps_its_own_document_url(monkeypatch):
    block = {
        "source": "manual",
        "source_url": "https://example.com/factsheet.pdf",
        "as_of": "2026-06-30",
        "fetched": "2026-10-07",
        "countries": {"Europe": 100.0},
        "sectors": {"Real Estate": 100.0},
    }
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: {"isin": "GB00BY7R8K77", "look_through": block})

    result = look_through.instrument_allocation("SERE.L")

    assert result["kind"] == "fund"
    assert result["source_url"] == "https://example.com/factsheet.pdf"
    assert result["countries"] == [{"label": "Europe", "weight_pct": 100.0}]


def test_manual_block_without_holdings_keeps_the_fund_as_one_line(monkeypatch):
    block = {"source": "manual", "countries": {"United Kingdom": 100.0}, "sectors": {"Utilities": 100.0}}
    meta = {"UKW.L": {"name": "Greencoat UK Wind", "isin": "GB00B8SC6K54", "look_through": block}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))
    monkeypatch.setattr(look_through, "aggregate_by_ticker", lambda _p: _rows(("UKW.L", 500.0, "Utilities", "UK")))

    result = look_through.compute_look_through({"accounts": []})

    assert [(h["key"], h["kind"], h["value_gbp"]) for h in result["holdings"]] == [("GB00B8SC6K54", "fund", 500.0)]
    assert _by_label(result["countries"]) == {"United Kingdom": 500.0}
    assert result["coverage"]["not_covered"] == []
    # Coverage buckets partition the total: the fund counts once, as looked through.
    cov = result["coverage"]
    assert cov["looked_through_value_gbp"] == 500.0
    assert cov["direct_value_gbp"] == 0.0
    parts = ("looked_through_value_gbp", "direct_value_gbp", "not_covered_value_gbp", "cash_value_gbp")
    assert sum(cov[k] for k in parts) == result["total_value_gbp"]


def test_zero_holdings_limit_returns_no_holding_rows(portfolio, monkeypatch):
    monkeypatch.setattr(look_through, "aggregate_by_ticker", lambda _p: _rows(("WRLD.L", 1000.0, None, None)))
    assert look_through.compute_look_through({"accounts": []}, holdings_limit=0)["holdings"] == []


def test_direct_share_with_uk_region_joins_the_united_kingdom_bucket(portfolio, monkeypatch):
    meta = {**META, "SHEL.L": {"name": "Shell", "instrumentType": "Equity"}}
    block = {**FUND_BLOCK, "countries": {"United Kingdom": 100.0}}
    meta["WRLD.L"] = {**META["WRLD.L"], "look_through": block}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))
    result = portfolio(("SHEL.L", 100.0, "Energy", "UK"), ("WRLD.L", 100.0, None, None))

    assert _by_label(result["countries"]) == {"United Kingdom": 200.0}


# A justETF-style top-N breakdown that covers only 80% of the fund (#9979).
PARTIAL_BLOCK = {
    "source": "justetf",
    "countries": {"United States": 50.0, "Japan": 30.0},
    "sectors": {"Information Technology": 60.0, "Financials": 20.0},
}


def _with_block(monkeypatch, block):
    meta = {**META, "WRLD.L": {**META["WRLD.L"], "look_through": block}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))


def test_partial_breakdown_reports_uncovered_part_as_other(portfolio, monkeypatch):
    _with_block(monkeypatch, PARTIAL_BLOCK)
    result = portfolio(("WRLD.L", 1000.0, None, None), ("CASH.GBP", 250.0, "Cash", None))

    other = look_through.OTHER_LABEL
    assert _by_label(result["countries"]) == {"United States": 500.0, "Japan": 300.0, other: 200.0, "Cash": 250.0}
    assert _by_label(result["sectors"]) == {
        "Information Technology": 600.0,
        "Financials": 200.0,
        other: 200.0,
        "Cash": 250.0,
    }
    for key in ("countries", "sectors", "holdings"):
        assert sum(b["value_gbp"] for b in result[key]) == pytest.approx(1250.0), key
    assert result["total_value_gbp"] == 1250.0


def test_partial_breakdown_merges_into_a_published_other_row(portfolio, monkeypatch):
    _with_block(monkeypatch, {**PARTIAL_BLOCK, "countries": {"United States": 70.0, "Other": 10.0}})
    result = portfolio(("WRLD.L", 1000.0, None, None))

    assert _by_label(result["countries"]) == {"United States": 700.0, look_through.OTHER_LABEL: 300.0}


def test_full_breakdown_has_no_other_bucket(portfolio):
    result = portfolio(("WRLD.L", 1000.0, None, None))

    assert look_through.OTHER_LABEL not in _by_label(result["countries"])
    assert look_through.OTHER_LABEL not in _by_label(result["sectors"])


def test_rounding_short_of_100_is_rescaled_not_other(portfolio, monkeypatch):
    _with_block(monkeypatch, {**PARTIAL_BLOCK, "countries": {"United States": 59.99, "Japan": 39.99}})
    result = portfolio(("WRLD.L", 1000.0, None, None))

    assert set(_by_label(result["countries"])) == {"United States", "Japan"}
    assert sum(_by_label(result["countries"]).values()) == pytest.approx(1000.0)


def test_fraction_scale_breakdown_is_rescaled_unchanged(portfolio, monkeypatch):
    _with_block(monkeypatch, {**PARTIAL_BLOCK, "countries": {"United States": 0.6, "Japan": 0.4}})
    result = portfolio(("WRLD.L", 1000.0, None, None))

    assert _by_label(result["countries"]) == {"United States": 600.0, "Japan": 400.0}


def test_instrument_allocation_shows_uncovered_part_as_other(monkeypatch):
    block = {"isin": "IE00B0000001", "look_through": PARTIAL_BLOCK}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: block)

    result = look_through.instrument_allocation("WRLD.L")

    assert result["countries"] == [
        {"label": "United States", "weight_pct": 50.0},
        {"label": "Japan", "weight_pct": 30.0},
        {"label": look_through.OTHER_LABEL, "weight_pct": 20.0},
    ]
    assert {r["label"]: r["weight_pct"] for r in result["sectors"]}[look_through.OTHER_LABEL] == 20.0


# Indirect exposure through funds (#11476).

UK_BLOCK = {
    "source": "justetf",
    "as_of": "2026-10-31",
    "countries": {"United Kingdom": 100.0},
    "sectors": {"Health Care": 100.0},
    "holdings_count": 100,
    "top_holdings": [
        {"name": "AstraZeneca PLC", "isin": "GB0009895292", "weight_pct": 8.0},
        {"name": "GSK PLC", "isin": "GB00BN7SWP63", "weight_pct": 5.0},
    ],
}
# A hand-entered block whose top holdings carry no ISIN.
NAME_ONLY_BLOCK = {
    "source": "manual",
    "source_url": "https://example.com/factsheet.pdf",
    "as_of": "2026-09-30",
    "countries": {"United Kingdom": 100.0},
    "sectors": {"Health Care": 100.0},
    "top_holdings": [{"name": "GSK plc", "isin": None, "weight_pct": 2.5}],
}
EXPOSURE_META = {
    "GSK.L": {"name": "GSK plc ORD GBP0.3125", "instrumentType": "EQUITY", "isin": "GB00BN7SWP63"},
    "UKEQ.L": {"name": "UK Equity ETF", "instrumentType": "ETF", "isin": "IE00B0000010", "look_through": UK_BLOCK},
    "INC.L": {"name": "Income Trust", "instrumentType": "Investment Trust", "look_through": NAME_ONLY_BLOCK},
    "WRLD.L": META["WRLD.L"],
}


def _owner_portfolio(**accounts):
    return {
        "accounts": [
            {"account_type": acct, "holdings": [{"ticker": t, "name": t, "market_value_gbp": v} for t, v in rows]}
            for acct, rows in accounts.items()
        ]
    }


@pytest.fixture
def exposure_meta(monkeypatch):
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: EXPOSURE_META.get(t, {}))


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("GSK plc ORD GBP0.3125", "GSK"),
        ("GSK PLC", "GSK"),
        ("gsk", "GSK"),
        ("Rio Tinto Ltd.", "RIO TINTO"),
        ("BT-A", "BT A"),
        ("PLC", "PLC"),
    ],
)
def test_normalise_holding_name(raw, expected):
    assert look_through.normalise_holding_name(raw) == expected


def test_top_holding_matches_by_isin_before_name():
    names = {"GSK"}
    assert look_through.top_holding_matches({"name": "x", "isin": "GB00BN7SWP63"}, "GB00BN7SWP63", names) == "isin"
    # Both sides have an ISIN and they differ: a similar name is not enough.
    assert look_through.top_holding_matches({"name": "GSK PLC", "isin": "US0000000001"}, "GB00BN7SWP63", names) is None
    assert look_through.top_holding_matches({"name": "GSK plc", "isin": None}, "GB00BN7SWP63", names) == "name"
    assert look_through.top_holding_matches({"name": "GSK PLC", "isin": "GB00BN7SWP63"}, None, names) == "name"
    assert look_through.top_holding_matches({"name": "Haleon PLC", "isin": None}, None, names) is None


@pytest.mark.usefixtures("exposure_meta")
def test_indirect_exposure_is_fund_value_times_weight_per_account():
    pf = _owner_portfolio(isa=[("GSK.L", 300.0), ("UKEQ.L", 1000.0)], sipp=[("UKEQ.L", 2000.0), ("INC.L", 400.0)])

    result = look_through.indirect_exposure(pf, "gsk.l")

    rows = [(r["account"], r["fund_ticker"], r["matched_by"], r["exposure_gbp"]) for r in result["funds"]]
    assert rows == [("sipp", "UKEQ.L", "isin", 100.0), ("isa", "UKEQ.L", "isin", 50.0), ("sipp", "INC.L", "name", 10.0)]
    assert result["direct_value_gbp"] == 300.0
    assert result["indirect_value_gbp"] == 160.0
    assert result["total_value_gbp"] == 460.0
    sipp = result["funds"][0]
    assert sipp["weight_pct"] == 5.0
    assert sipp["fund_value_gbp"] == 2000.0
    assert sipp["as_of"] == "2026-10-31"
    assert sipp["source"] == "justetf"
    assert sipp["top_holdings_count"] == 2
    assert sipp["top_holdings_weight_pct"] == 13.0
    assert result["funds"][2]["source_url"] == "https://example.com/factsheet.pdf"


@pytest.mark.usefixtures("exposure_meta")
def test_indirect_exposure_matches_allocation_page_via_funds(monkeypatch):
    pf = _owner_portfolio(isa=[("GSK.L", 300.0), ("UKEQ.L", 1000.0)])
    rows = [
        {"ticker": "GSK.L", "name": "GSK", "market_value_gbp": 300.0},
        {"ticker": "UKEQ.L", "name": "UK Equity ETF", "market_value_gbp": 1000.0},
    ]
    monkeypatch.setattr(look_through, "aggregate_by_ticker", lambda _p: rows)

    allocation = look_through.compute_look_through(pf)
    gsk = next(h for h in allocation["holdings"] if h["isin"] == "GB00BN7SWP63")
    exposure = look_through.indirect_exposure(pf, "GSK.L")

    assert exposure["indirect_value_gbp"] == gsk["via_funds_value_gbp"]
    assert exposure["direct_value_gbp"] == gsk["direct_value_gbp"]


@pytest.mark.usefixtures("exposure_meta")
def test_indirect_exposure_empty_when_no_fund_holds_it():
    pf = _owner_portfolio(isa=[("GSK.L", 300.0), ("WRLD.L", 1000.0), ("CASH.GBP", 50.0)])

    result = look_through.indirect_exposure(pf, "GSK.L")

    assert result == {"direct_value_gbp": 300.0, "indirect_value_gbp": 0.0, "total_value_gbp": 300.0, "funds": []}


@pytest.mark.usefixtures("exposure_meta")
def test_fund_holds_instrument_prefilter():
    assert look_through.fund_holds_instrument("UKEQ.L", "GSK.L") is True
    assert look_through.fund_holds_instrument("WRLD.L", "GSK.L") is False
    assert look_through.fund_holds_instrument("GSK.L", "GSK.L") is False


def test_fund_holdings_with_name_variants_aggregate_as_one(portfolio, monkeypatch):
    block_a = {**UK_BLOCK, "top_holdings": [{"name": "Acme PLC", "isin": None, "weight_pct": 10.0}]}
    block_b = {**UK_BLOCK, "top_holdings": [{"name": "ACME plc.", "isin": None, "weight_pct": 20.0}]}
    meta = {"A.L": {"look_through": block_a}, "B.L": {"look_through": block_b}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))

    result = portfolio(("A.L", 1000.0, None, None), ("B.L", 1000.0, None, None))

    acme = next(h for h in result["holdings"] if h["key"] == "NAME:ACME")
    assert acme["via_funds_value_gbp"] == 300.0


def test_indirect_exposure_sums_every_matching_top_holding(monkeypatch):
    # Two rows for one company (e.g. two share classes): both count, as on the Allocation page.
    block = {
        **UK_BLOCK,
        "top_holdings": [
            {"name": "GSK PLC", "isin": "GB00BN7SWP63", "weight_pct": 3.0},
            {"name": "GSK plc", "isin": None, "weight_pct": 1.0},
        ],
    }
    meta = {**EXPOSURE_META, "UKEQ.L": {**EXPOSURE_META["UKEQ.L"], "look_through": block}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))

    row = look_through.indirect_exposure(_owner_portfolio(isa=[("UKEQ.L", 1000.0)]), "GSK.L")["funds"][0]

    assert row["weight_pct"] == 4.0
    assert row["exposure_gbp"] == 40.0
    assert row["matched_by"] == "isin"
    assert row["holding_name"] == "GSK PLC, GSK plc"


def test_indirect_exposure_reads_top_holdings_without_country_or_sector_maps(monkeypatch):
    block = {"source": "justetf", "top_holdings": [{"name": "GSK PLC", "isin": "GB00BN7SWP63", "weight_pct": 5.0}]}
    meta = {**EXPOSURE_META, "UKEQ.L": {**EXPOSURE_META["UKEQ.L"], "look_through": block}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))

    result = look_through.indirect_exposure(_owner_portfolio(isa=[("UKEQ.L", 1000.0)]), "GSK.L")

    assert result["indirect_value_gbp"] == 50.0


def test_indirect_exposure_skips_unusable_rows_capped_weights_and_zero_values(monkeypatch):
    block = {
        **UK_BLOCK,
        "top_holdings": [
            {"name": "No weight", "isin": None},
            {"name": "GSK PLC", "isin": "GB00BN7SWP63", "weight_pct": 60.0},
            {"name": "Big Co", "isin": None, "weight_pct": 40.0},
            # Past 100% of the fund: ignored, so GSK is not counted twice.
            {"name": "GSK plc", "isin": None, "weight_pct": 5.0},
        ],
    }
    meta = {**EXPOSURE_META, "UKEQ.L": {**EXPOSURE_META["UKEQ.L"], "look_through": block}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))
    pf = _owner_portfolio(isa=[("UKEQ.L", 1000.0), ("INC.L", 0.0)])

    result = look_through.indirect_exposure(pf, "GSK.L")

    assert [(r["fund_ticker"], r["weight_pct"], r["exposure_gbp"]) for r in result["funds"]] == [
        ("UKEQ.L", 60.0, 600.0)
    ]
    assert result["funds"][0]["top_holdings_weight_pct"] == 100.0


GILT_BLOCK = {
    "source": "justetf",
    "holdings_grouping": "government",
    "countries": {"United Kingdom": 98.0, "Other": 2.0},
    "sectors": {"Sovereign": 98.0, "Other": 2.0},
    "top_holdings": [{"name": "UK Treasury 4% 2030", "isin": "GB00BMBL1G81", "weight_pct": 9.0}],
    "holdings_count": 60,
}
EURO_GOVT_BLOCK = {
    "source": "morningstar",
    "holdings_grouping": "government",
    "countries": {"France": 50.0, "DE": 30.0, "Cash": 20.0},
    "sectors": {"Fixed Income": 80.0, "Cash": 20.0},
    "top_holdings": [],
}


def test_government_bond_funds_group_by_issuer_and_merge(portfolio, monkeypatch):
    meta = {
        **META,
        "GILT.L": {"name": "Gilts", "instrumentType": "ETF", "look_through": GILT_BLOCK},
        "SHORT.L": {"name": "Short gilts", "instrumentType": "ETF", "look_through": GILT_BLOCK},
        "EGOV.L": {"name": "Euro govt", "instrumentType": "ETF", "look_through": EURO_GOVT_BLOCK},
    }
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))
    result = portfolio(
        ("GILT.L", 1000.0, "Bonds", "UK"), ("SHORT.L", 500.0, "Bonds", "UK"), ("EGOV.L", 100.0, "B", "EU")
    )

    by_key = {h["key"]: h for h in result["holdings"]}
    uk = by_key["GOVT:United Kingdom"]
    assert uk["name"] == "United Kingdom government bonds"
    assert uk["kind"] == "government_bonds"
    assert uk["value_gbp"] == 1470.0
    assert {s["ticker"] for s in uk["sources"]} == {"GILT.L", "SHORT.L"}
    # Country codes are expanded; cash and "Other" stay in each fund's remainder.
    assert by_key["GOVT:Germany"]["value_gbp"] == 30.0
    assert by_key["GOVT:France"]["value_gbp"] == 50.0
    assert "NAME:UK TREASURY 4 2030" not in by_key and "GB00BMBL1G81" not in by_key
    other = by_key[look_through.OTHER_FUND_HOLDINGS_KEY]
    assert other["value_gbp"] == 50.0
    egov = next(p for p in other["other_breakdown"] if p["ticker"] == "EGOV.L")
    assert egov["value_gbp"] == 20.0
    assert egov["listed_count"] == 2
    assert egov["grouped"] is True
    assert egov["remaining_count"] is None
    assert sum(h["value_gbp"] for h in result["holdings"]) == pytest.approx(1600.0)


def test_holdings_past_the_limit_are_summed_into_one_row(portfolio, monkeypatch):
    many = {
        **FUND_BLOCK,
        "top_holdings": [{"name": f"Company {i}", "weight_pct": 10.0 - i} for i in range(5)],
    }
    meta = {**META, "WRLD.L": {**META["WRLD.L"], "look_through": many}}
    monkeypatch.setattr(look_through, "get_instrument_meta", lambda t: meta.get(t, {}))
    monkeypatch.setattr(look_through, "aggregate_by_ticker", lambda _p: _rows(("WRLD.L", 1000.0, "Multi", "EU")))

    result = look_through.compute_look_through({"accounts": []}, holdings_limit=2)

    keys = [h["key"] for h in result["holdings"]]
    assert keys == ["NAME:COMPANY 0", "NAME:COMPANY 1", look_through.SMALLER_HOLDINGS_KEY, "OTHER-IN-FUNDS"]
    rest = result["holdings"][2]
    assert rest["kind"] == "rest"
    assert rest["count"] == 3
    assert rest["value_gbp"] == 210.0  # (8 + 7 + 6)% of 1000
    assert rest["sources"] == [{"ticker": "WRLD.L", "value_gbp": 210.0}]
    assert sum(h["value_gbp"] for h in result["holdings"]) == pytest.approx(1000.0)
