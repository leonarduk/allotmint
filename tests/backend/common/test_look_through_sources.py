"""Parsing and source fallback for fund look-through data (#9974). No network access."""

from datetime import date

import pytest
import requests

from backend.common import feed_status
from backend.common import look_through_sources as src

TODAY = date(2026, 10, 7)


def _breakdown(values, **extra):
    return {"SalePosition": "N", "BreakdownValues": [{"Type": k, "Value": v} for k, v in values.items()], **extra}


def _snapshot(**portfolio):
    suppressed = {"Date": "2026-08-31T00:00:00", "Holdings": "Suppressed"}
    return {"Portfolios": [suppressed, {"Date": "2026-08-31T00:00:00", "Holdings": "Unsuppressed", **portfolio}]}


MIXED_FUND = _snapshot(
    AssetAllocations=[
        {"Type": "MorningStarDefault", **_breakdown({"1": 60.0, "3": 30.0, "7": 10.0, "99": -0.0})},
        {"Type": "MorningStarDefault", "SalePosition": "S", "BreakdownValues": [{"Type": "1", "Value": 5.0}]},
    ],
    CountryExposure=[
        _breakdown({"USA": 75.0, "GBR": 25.0}, Type="Equity"),
        _breakdown({"GBR": 100.0}, Type="Bond"),
    ],
    GlobalStockSectorBreakdown=[_breakdown({"311": 50.0, "103": 50.0})],
    PortfolioHoldings=[
        {
            "SecurityName": "Apple Inc",
            "ISIN": "US0378331005",
            "Weighting": 3.0,
            "CountryId": "USA",
            "GlobalSectorId": "311",
        },
        {"SecurityName": "UK Gilt 4%", "ISIN": "GB00B0000001", "Weighting": 5.0, "CountryId": "GBR"},
        {"SecurityName": "Zero weight", "Weighting": 0},
    ],
    HoldingAggregates=[{"SalePosition": "N", "NumberOfHolding": 1234}],
)


def test_morningstar_snapshot_scales_sleeves_to_whole_fund():
    block = src.parse_morningstar_snapshot(MIXED_FUND, "0P0000TEST", TODAY)

    assert block["source"] == "morningstar"
    assert block["as_of"] == "2026-08-31"
    assert block["fetched"] == "2026-10-07"
    assert block["asset_mix"] == {"equity": 60.0, "bond": 30.0, "cash": 10.0}
    assert block["countries"] == {"United Kingdom": 45.0, "United States": 45.0, "Cash": 10.0}
    assert block["sectors"] == {
        "Information Technology": 30.0,
        "Financials": 30.0,
        "Fixed Income": 30.0,
        "Cash": 10.0,
    }
    assert block["holdings_count"] == 1234


def test_morningstar_holdings_sorted_with_labels():
    holdings = src.parse_morningstar_snapshot(MIXED_FUND, "X", TODAY)["top_holdings"]

    assert [h["name"] for h in holdings] == ["UK Gilt 4%", "Apple Inc"]
    assert holdings[1] == {
        "name": "Apple Inc",
        "isin": "US0378331005",
        "weight_pct": 3.0,
        "country": "United States",
        "sector": "Information Technology",
    }
    assert holdings[0]["sector"] is None


def test_morningstar_leverage_is_rescaled_to_100():
    snap = _snapshot(
        AssetAllocations=[{"Type": "MorningStarDefault", **_breakdown({"1": 103.0, "7": -3.0})}],
        CountryExposure=[_breakdown({"USA": 100.0}, Type="Equity")],
    )
    block = src.parse_morningstar_snapshot(snap, "X", TODAY)

    assert block["asset_mix"] == {"equity": 100.0}
    assert block["countries"] == {"United States": 100.0}
    # Equity with no sector breakdown is still accounted for.
    assert block["sectors"] == {"Other": 100.0}


def test_morningstar_without_breakdown_is_not_covered():
    assert src.parse_morningstar_snapshot(_snapshot(PortfolioHoldings=[]), "X", TODAY) is None
    assert src.parse_morningstar_snapshot({}, "X", TODAY) is None


JUSTETF_HTML = """
<html><body>
<div data-testid="etf-holdings_top-holdings_container"><table>
  <tr><td><a href="/en/stock-profiles/US67066G1040">NVIDIA Corp.</a></td><td>4.77%</td></tr>
  <tr><td>Unlisted thing</td><td>1.00%</td></tr>
</table></div>
<div data-testid="etf-holdings_countries_container"><table>
  <tr><td>United States</td><td>59.77%</td></tr><tr><td>Other</td><td>40.23%</td></tr>
</table></div>
<div data-testid="etf-holdings_sectors_container"><table>
  <tr><td>Technology</td><td>36.04%</td></tr><tr><td>Finance</td><td>18.63%</td></tr>
  <tr><td>Other</td><td>45.33%</td></tr>
</table></div>
<p>As of 31/08/2026</p>
</body></html>
"""


def test_justetf_profile_parsed_and_labels_normalised():
    block = src.parse_justetf_profile(JUSTETF_HTML, "IE00B3RBWM25", TODAY)

    assert block["source"] == "justetf"
    assert block["as_of"] == "2026-08-31"
    assert block["countries"] == {"United States": 59.77, "Other": 40.23}
    assert block["sectors"] == {"Other": 45.33, "Information Technology": 36.04, "Financials": 18.63}
    assert block["top_holdings"][0]["isin"] == "US67066G1040"
    assert block["top_holdings"][1]["isin"] is None


def test_justetf_page_without_breakdown_is_not_covered():
    assert src.parse_justetf_profile("<html></html>", "X", TODAY) is None


class _Resp:
    def __init__(self, status=200, text="", payload=None, redirect=False, content=b""):
        self.content = content
        self.status_code = status
        self.text = text
        self.is_redirect = redirect
        self._payload = payload

    def json(self):
        return self._payload


class _Session:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    def get(self, url, params=None, timeout=None, allow_redirects=True):
        self.calls.append(url)
        for marker, resp in self.responses.items():
            if marker in url:
                if isinstance(resp, Exception):
                    raise resp
                return resp
        raise AssertionError(f"unexpected url {url}")


def test_justetf_redirect_means_not_covered():
    session = _Session({"justetf": _Resp(302, redirect=True)})
    assert src.fetch_justetf("GB00BJLP1Y77", session, TODAY) is None


def test_morningstar_resolves_isin_then_reads_snapshot():
    session = _Session(
        {
            "screener": _Resp(
                payload={"rows": [{"SecId": "0PX", "isin": "IE00TEST0001"}, {"SecId": "0PY", "isin": "OTHER"}]}
            ),
            "security_details/0PX": _Resp(payload=[MIXED_FUND]),
        }
    )
    block = src.fetch_look_through("IE00TEST0001", session, TODAY)

    assert block["source_id"] == "0PX"
    assert not any("justetf" in c for c in session.calls)


def test_falls_back_to_justetf_when_morningstar_fails():
    session = _Session(
        {"screener": requests.ConnectionError("down"), "justetf": _Resp(text=JUSTETF_HTML)},
    )
    assert src.fetch_look_through("IE00B3RBWM25", session, TODAY)["source"] == "justetf"


def test_http_error_from_last_source_propagates():
    session = _Session({"screener": _Resp(payload={"rows": []}), "justetf": _Resp(403)})
    with pytest.raises(src.LookThroughFetchError):
        src.fetch_look_through("IE00B3RBWM25", session, TODAY)


def test_morningstar_cash_sleeve_is_counted_once_even_with_a_country_split():
    snap = _snapshot(
        AssetAllocations=[{"Type": "MorningStarDefault", **_breakdown({"1": 90.0, "7": 10.0})}],
        CountryExposure=[
            _breakdown({"USA": 100.0}, Type="Equity"),
            _breakdown({"GBR": 100.0}, Type="Cash"),
        ],
    )
    block = src.parse_morningstar_snapshot(snap, "X", TODAY)

    assert block["countries"] == {"United States": 90.0, "Cash": 10.0}
    assert sum(block["countries"].values()) == pytest.approx(100.0)


# ──────────────────────────────────────────────────────────────
# Fund provider holdings files (#11484)
# ──────────────────────────────────────────────────────────────
SPDR_META = {"ticker": "ZPRX.DE", "name": "SPDR MSCI Europe Small Cap Value Weighted UCITS ETF", "isin": "IE00BSPLC298"}
SPDR_HEADER = (
    "ISIN",
    "SEDOL",
    "Security Name",
    "Currency",
    "Number of Shares",
    "Percent of Fund",
    "Trade Country Name",
    "Local Price",
    "Sector Classification",
    "Industry Classification",
    "Base Market Value",
)


def _spdr_workbook(rows, isin="IE00BSPLC298", as_of="30-Nov-2026"):
    from io import BytesIO

    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.title = "holdings"
    for line in (
        ("Fund Name:", "SPDR MSCI Europe Small Cap Value Weighted UCITS ETF"),
        ("ISIN:", isin),
        ("Ticker Symbol:", "ZPRX GY"),
        ("Holdings As Of:", as_of),
        (),
        SPDR_HEADER,
        *rows,
        (),
        ("Marketing communication",),
    ):
        ws.append(line)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _spdr_row(isin, name, weight, country="United Kingdom", sector="Industrials"):
    return (isin, "X", name, "GBP", 1.0, weight, country, 1.0, sector, "Y", 1.0)


SPDR_ROWS = [
    _spdr_row("JE00B8KF9B49", "WPP Plc", 50.0, sector="Communication Services"),
    _spdr_row("CH0012138605", "Adecco Group AG", 30.0, country="Switzerland"),
    _spdr_row("DE0007500001", "thyssenkrupp AG", 15.0, country="Germany", sector="Materials"),
    _spdr_row("FI4000513593", "Kempower Oy", 5.0, country="Finland"),
    # Cash/FX and futures lines carry "-" instead of a weight and are skipped.
    ("Unassigned", "Unassigned", "Euro", "EUR", 1.0, "-", "European Union", 1.0, "Unassigned", "Unassigned", 1.0),
    _spdr_row("IT0005424962", "Amco Class B", 0.0, country="Italy", sector="Unassigned"),
]


def test_parse_spdr_holdings_reads_the_whole_fund():
    url = "https://example.test/zprx.xlsx"
    block = src.parse_spdr_holdings(_spdr_workbook(SPDR_ROWS), "IE00BSPLC298", TODAY, url)

    assert block["source"] == "spdr"
    assert block["source_url"] == url
    assert block["as_of"] == "2026-11-30"
    assert block["fetched"] == "2026-10-07"
    assert block["holdings_count"] == 4
    assert block["countries"] == {"United Kingdom": 50.0, "Switzerland": 30.0, "Germany": 15.0, "Finland": 5.0}
    assert block["sectors"]["Industrials"] == 35.0
    # Top holdings stop once they cover the target share of the fund.
    assert [h["name"] for h in block["top_holdings"]] == ["WPP Plc", "Adecco Group AG", "thyssenkrupp AG"]
    assert block["top_holdings"][0] == {
        "name": "WPP Plc",
        "isin": "JE00B8KF9B49",
        "weight_pct": 50.0,
        "country": "United Kingdom",
        "sector": "Communication Services",
    }


def test_parse_spdr_holdings_rejects_another_funds_file():
    assert src.parse_spdr_holdings(_spdr_workbook(SPDR_ROWS, isin="IE00OTHER001"), "IE00BSPLC298", TODAY, "u") is None


def test_parse_spdr_holdings_without_weighted_rows_is_not_covered():
    assert src.parse_spdr_holdings(_spdr_workbook([]), "IE00BSPLC298", TODAY, "u") is None


def test_parse_spdr_holdings_raises_on_a_non_workbook_body():
    with pytest.raises(src.LookThroughFetchError):
        src.parse_spdr_holdings(b"<html>not a workbook</html>", "IE00BSPLC298", TODAY, "u")


def test_parse_spdr_holdings_with_an_unreadable_date_has_no_as_of():
    block = src.parse_spdr_holdings(_spdr_workbook(SPDR_ROWS, as_of="soon"), "IE00BSPLC298", TODAY, "u")
    assert block["as_of"] is None


def test_deep_holdings_caps_rows(monkeypatch):
    monkeypatch.setattr(src, "MAX_PROVIDER_HOLDINGS", 2)
    rows = [{"name": str(i), "weight_pct": 1.0} for i in range(5)]
    assert len(src.deep_holdings(rows)) == 2


def test_spdr_urls_follow_the_listing_and_honour_an_override():
    base = "https://www.ssga.com/library-content/products/fund-data/etfs/emea/holdings-daily-emea-en-"
    assert src.spdr_holdings_urls(SPDR_META) == [f"{base}zprx-gy.xlsx"]
    assert src.spdr_holdings_urls({"ticker": "WCOS.L"}) == [f"{base}wcos-ln.xlsx", f"{base}wcos-gy.xlsx"]
    override = {"ticker": "WCOS.L", "provider_holdings_url": "https://x.test/f.xlsx"}
    assert src.spdr_holdings_urls(override) == ["https://x.test/f.xlsx"]
    assert src.spdr_holdings_urls({"ticker": "../evil.L"}) == []


def test_provider_for_recognises_spdr_only():
    assert src.provider_for(SPDR_META) == "spdr"
    assert src.provider_for({"name": "iShares Core UK Gilts"}) is None
    assert src.fetch_provider_look_through({"name": "iShares Core UK Gilts"}) is None


def test_fetch_spdr_tries_the_next_listing_after_a_404():
    workbook = _spdr_workbook(SPDR_ROWS, isin="IE00BYTRR756")
    session = _Session({"wcos-ln": _Resp(404), "wcos-gy": _Resp(content=workbook)})
    meta = {"ticker": "WCOS.L", "name": "SPDR MSCI World Consumer Staples", "isin": "IE00BYTRR756"}

    block = src.fetch_spdr(meta, session, TODAY)

    assert block["source_url"].endswith("wcos-gy.xlsx")
    assert len(session.calls) == 2


def test_fetch_spdr_http_error_raises():
    with pytest.raises(src.LookThroughFetchError):
        src.fetch_spdr(SPDR_META, _Session({"zprx-gy": _Resp(500)}), TODAY)


def test_fetch_spdr_without_isin_or_file_is_not_covered():
    assert src.fetch_spdr({"ticker": "ZPRX.DE", "name": "SPDR X"}, _Session({}), TODAY) is None
    assert src.fetch_spdr(SPDR_META, _Session({"zprx-gy": _Resp(404)}), TODAY) is None


def test_provider_session_identifies_without_personal_details():
    agent = src.provider_session().headers["User-Agent"]
    assert agent.startswith("AllotMint-lookthrough/")
    assert "@" not in agent


def test_fetch_look_through_prefers_the_provider_file(monkeypatch):
    provider = _Session({"zprx-gy": _Resp(content=_spdr_workbook(SPDR_ROWS))})
    monkeypatch.setattr(src, "provider_session", lambda: provider)
    session = _Session({})

    block = src.fetch_look_through("IE00BSPLC298", session, TODAY, meta=SPDR_META)

    assert block["source"] == "spdr"
    assert session.calls == []  # Morningstar/justETF never asked
    assert feed_status.load_record("spdr").last_success is not None


def test_fetch_look_through_falls_back_when_the_provider_fails(monkeypatch):
    monkeypatch.setattr(src, "provider_session", lambda: _Session({"zprx-gy": requests.ConnectionError("down")}))
    session = _Session({"screener": _Resp(payload={"rows": []}), "justetf": _Resp(text=JUSTETF_HTML)})

    assert src.fetch_look_through("IE00BSPLC298", session, TODAY, meta=SPDR_META)["source"] == "justetf"


def test_keep_hand_set_fields_carries_the_grouping_over():
    fresh = {"source": "morningstar"}
    assert src.keep_hand_set_fields(fresh, {"holdings_grouping": "government"}) == {
        "source": "morningstar",
        "holdings_grouping": "government",
    }
    assert src.keep_hand_set_fields(fresh, None) is fresh
    assert src.keep_hand_set_fields(fresh, {"source": "justetf"}) is fresh


def test_fetch_spdr_tries_the_next_listing_after_a_connection_error_and_raises_if_all_fail():
    workbook = _spdr_workbook(SPDR_ROWS, isin="IE00BYTRR756")
    meta = {"ticker": "WCOS.L", "name": "SPDR MSCI World Consumer Staples", "isin": "IE00BYTRR756"}

    ok = _Session({"wcos-ln": requests.ConnectionError("down"), "wcos-gy": _Resp(content=workbook)})
    assert src.fetch_spdr(meta, ok, TODAY)["source_url"].endswith("wcos-gy.xlsx")

    down = _Session({"wcos-ln": requests.ConnectionError("down"), "wcos-gy": requests.ConnectionError("down")})
    with pytest.raises(requests.ConnectionError):
        src.fetch_spdr(meta, down, TODAY)


def test_parse_spdr_holdings_ignores_a_workbook_without_a_holdings_table():
    from io import BytesIO

    from openpyxl import Workbook

    wb = Workbook()
    wb.active.append(("Some other sheet", "no table here"))
    buf = BytesIO()
    wb.save(buf)

    assert src.parse_spdr_holdings(buf.getvalue(), "IE00BSPLC298", TODAY, "u") is None
    assert src._spdr_meta([("Fund Name:", None)], "ISIN:") is None


# ──────────────────────────────────────────────────────────────
# iShares holdings CSV, imported by hand (#11492)
# ──────────────────────────────────────────────────────────────
ISHARES_CSV = (
    '\ufeffFund Holdings as of,"28/Nov/2026"\n'
    'Inception Date,"28/Apr/2000"\n'
    'Shares Outstanding,"123,456,789.00"\n'
    "\xa0\n"
    "Issuer Ticker,Name,Sector,Asset Class,Market Value,Weight (%),Notional Value,Nominal,Price,"
    "Location,Exchange,Market Currency\n"
    '"AZN","ASTRAZENECA PLC","Health Care","Equity","1,200,000.00","50.00","1,200,000.00","1","1",'
    '"United Kingdom","London Stock Exchange","GBP"\n'
    '"NESN","NESTLE SA","Consumer Staples","Equity","720,000.00","30.00","720,000.00","1","1",'
    '"Switzerland","SIX Swiss Exchange","CHF"\n'
    '"SAP","SAP","Information Technology","Equity","360,000.00","15.00","360,000.00","1","1",'
    '"Germany","Xetra","EUR"\n'
    '"GBP","GBP CASH","Cash and/or Derivatives","Cash","96,000.00","4.00","96,000.00","1","1",'
    '"United Kingdom","-","GBP"\n'
    '"XYZ","SMALL CO","-","Equity","24,000.00","1.00","24,000.00","1","1","-","-","GBP"\n'
    '"Z","FTSE 100 DEC 26","Cash and/or Derivatives","Futures","0.00","-0.10","0.00","1","1",'
    '"United Kingdom","-","GBP"\n'
    "\xa0\n"
    '"The content contained herein is owned or licensed by BlackRock."\n'
)


def test_parse_ishares_holdings_reads_the_whole_fund():
    block = src.parse_ishares_holdings(ISHARES_CSV, "ie00b1fzs350", TODAY, "IEFV_holdings.csv")

    assert block["source"] == "ishares"
    assert block["source_id"] == "IE00B1FZS350"
    assert block["imported_from"] == "IEFV_holdings.csv"
    assert block["as_of"] == "2026-11-28"
    assert block["fetched"] == "2026-10-07"
    # Cash counts towards the breakdown but is not a holding; negative futures lines are skipped.
    assert block["holdings_count"] == 4
    assert block["countries"] == {
        "United Kingdom": 50.0,
        "Switzerland": 30.0,
        "Germany": 15.0,
        "Cash": 4.0,
        "Unclassified": 1.0,
    }
    assert block["sectors"]["Cash"] == 4.0
    assert block["sectors"]["Other"] == 1.0
    assert [h["name"] for h in block["top_holdings"]] == ["ASTRAZENECA PLC", "NESTLE SA", "SAP"]
    assert block["top_holdings"][0] == {
        "name": "ASTRAZENECA PLC",
        "isin": None,
        "weight_pct": 50.0,
        "country": "United Kingdom",
        "sector": "Health Care",
    }


def test_parse_ishares_holdings_reads_an_isin_column_and_us_style_dates():
    text = (
        'Fund Holdings as of,"Nov 28, 2026"\n'
        "Ticker,Name,Sector,Asset Class,Weight (%),ISIN,Location\n"
        '"AAPL","APPLE INC","Information Technology","Equity","100.00","US0378331005","United States"\n'
    )
    block = src.parse_ishares_holdings(text, "IE00TEST0001", TODAY, "f.csv")

    assert block["as_of"] == "2026-11-28"
    assert block["top_holdings"][0]["isin"] == "US0378331005"


def test_parse_ishares_holdings_without_a_table_or_weights_is_not_covered():
    assert src.parse_ishares_holdings("<html>product page</html>", "IE00TEST0001", TODAY, "f.csv") is None
    no_weights = "Name,Weight (%),Asset Class\nCASH,-,Cash\n"
    assert src.parse_ishares_holdings(no_weights, "IE00TEST0001", TODAY, "f.csv") is None


def test_parse_ishares_holdings_with_an_unreadable_date_has_no_as_of():
    text = 'Fund Holdings as of,"soon"\nName,Weight (%)\n"A","100"\n'
    assert src.parse_ishares_holdings(text, "IE00TEST0001", TODAY, "f.csv")["as_of"] is None
