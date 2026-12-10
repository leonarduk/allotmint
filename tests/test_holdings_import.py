import json
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import config
from backend.importers import hargreaves
from backend.utils import update_holdings_from_csv

SAMPLE_CSV = "Code,Stock,Units held,Price (pence),Cost (£)\n" "AAA,Alpha,10,150,15\n" "BBB,Beta,5,200,10\n"


def test_hargreaves_parse():
    txs = hargreaves.parse(SAMPLE_CSV.encode())
    assert len(txs) == 2
    first = txs[0]
    assert first.ticker == "AAA"
    assert first.units == 10
    assert first.price == pytest.approx(1.5)
    assert first.amount_minor == pytest.approx(1500)


@pytest.mark.parametrize(
    ("heading", "price", "expected"),
    [
        ("Price (pence)", "450", 4.5),
        ("Price (GBX)", "450", 4.5),
        ("Price (£)", "4.50", 4.5),
        ("Price (GBP)", "4.50", 4.5),
    ],
)
def test_hargreaves_parse_respects_price_units(heading, price, expected):
    csv_data = f"Code,Units held,{heading},Value (£),Cost (£)\nBP.,10,{price},45,30\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.price == pytest.approx(expected)


@pytest.mark.parametrize(
    ("heading", "price"),
    [("Price (pence)", "4.50"), ("Price (£)", "450")],
)
def test_hargreaves_parse_corrects_price_scale_using_market_value(heading, price):
    """A contradictory HL heading must not inflate a holding by 100x (#6443)."""
    csv_data = f"Code,Units held,{heading},Value (£),Cost (£)\nBP.,10,{price},45,30\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.price == pytest.approx(4.5)


@pytest.mark.parametrize("units", [0, -1, -0.5])
def test_price_in_gbp_returns_labelled_price_for_non_positive_units(units):
    """units <= 0 must short-circuit before the correction arithmetic (#6456)."""
    row = {"Price (pence)": "450", "Value (£)": "45", "Cost (£)": "30"}

    assert hargreaves._price_in_gbp(row, units) == pytest.approx(4.5)


def test_price_in_gbp_still_corrects_scale_for_fractional_positive_units():
    """Fractional units (e.g. 0.5) must still reach the correction logic (#6456)."""
    row = {"Price (£)": "450", "Value (£)": "2.25", "Cost (£)": "1"}

    assert hargreaves._price_in_gbp(row, 0.5) == pytest.approx(4.5)


def test_hargreaves_to_float_variants():
    # None or blank strings should resolve to ``None`` without raising.
    assert hargreaves._to_float(None) is None
    assert hargreaves._to_float("   ") is None

    # Comma separated numbers should be normalised before conversion.
    assert hargreaves._to_float("1,234.56") == pytest.approx(1234.56)

    # Malformed numeric values should be ignored gracefully.
    assert hargreaves._to_float("not-a-number") is None


def test_first_number_skips_blank_first_column_for_valid_later_column():
    """A blank leading column must not shadow a valid later column (#6449)."""
    row = {"Price (pence)": "", "Price (GBX)": "450"}

    assert hargreaves._first_number(row, hargreaves._PENCE_PRICE_COLUMNS) == pytest.approx(450)


def test_hargreaves_parse_uses_later_price_column_when_first_is_blank():
    """An HL export with a blank ``Price (pence)`` but populated ``Price (GBX)``
    must still resolve the price rather than silently dropping it (#6449).
    """
    csv_data = "Code,Units held,Price (pence),Price (GBX),Cost (£)\nBP.,10,,450,30\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.price == pytest.approx(4.5)


TRANSFER_CSV = (
    "Code,Stock,Units held,Price (pence),Value (£),Cost (£)\n"
    "UPS,United Parcel Service Class 'B' Com Stock US$0.01 (CDI) *R,10,1000,100,80\n"
    "BIIB,Biogen Inc *R,5,2000,100,\n"
    "AAA,Alpha,10,150,15,15\n"
)


def test_hargreaves_parse_preserves_instrument_name():
    [holding] = hargreaves.parse("Code,Stock,Units held,Price (pence),Cost (£)\nAAA,Alpha plc,10,150,15\n".encode())

    assert holding.instrument_name == "Alpha plc"


def test_hargreaves_parse_normal_row_unchanged_by_transfer_handling():
    """Rows without ``*R`` keep their previous shape: untyped, cost as booked (#8474)."""
    normal = hargreaves.parse(TRANSFER_CSV.encode())[2]

    assert normal.ticker == "AAA"
    assert normal.type is None
    assert normal.date is None
    assert normal.comments is None
    assert normal.amount_minor == pytest.approx(1500)
    assert normal.units == 10


TRANSFER_WITH_MISSING_COST = f"{hargreaves.TRANSFER_IN_COMMENT}; {hargreaves.MISSING_COST_COMMENT}"


def test_hargreaves_parse_transfer_in_row_with_cost():
    """An ``*R`` row keeps its cost, loses the marker and stays untyped (#8474)."""
    transfer = hargreaves.parse(TRANSFER_CSV.encode())[0]

    assert transfer.ticker == "UPS"
    assert transfer.instrument_name == "United Parcel Service Class 'B' Com Stock US$0.01 (CDI)"
    assert transfer.type is None
    assert transfer.date is None
    assert transfer.amount_minor == pytest.approx(8000)
    assert transfer.comments == hargreaves.TRANSFER_IN_COMMENT


def test_hargreaves_parse_transfer_in_row_without_cost_is_flagged(caplog):
    """A missing cost stays missing (not 0) and is flagged (#8474)."""
    with caplog.at_level("WARNING", logger=hargreaves.logger.name):
        transfer = hargreaves.parse(TRANSFER_CSV.encode())[1]

    assert transfer.ticker == "BIIB"
    assert transfer.instrument_name == "Biogen Inc"
    assert transfer.type is None
    assert transfer.amount_minor is None
    assert transfer.comments == TRANSFER_WITH_MISSING_COST
    assert any("BIIB" in record.getMessage() for record in caplog.records)


def test_hargreaves_parse_transfer_in_zero_cost_is_not_stored_as_zero():
    csv_data = "Code,Stock,Units held,Price (pence),Cost (£)\nB,Barrick *R,5,1500,0\n"

    [transfer] = hargreaves.parse(csv_data.encode())

    assert transfer.type is None
    assert transfer.amount_minor is None
    assert transfer.comments == TRANSFER_WITH_MISSING_COST


def test_mark_transfer_in_appends_to_existing_comments():
    position = hargreaves.add_position(ticker="BIIB", price=20.0, units=5, amount_minor=None)
    position.comments = "existing note"

    hargreaves._mark_transfer_in(position)

    assert position.comments == f"existing note; {TRANSFER_WITH_MISSING_COST}"


@pytest.mark.parametrize(
    ("code", "name"),
    [("ADBE *R", "Adobe Inc"), ("ADBE*R", "Adobe Inc"), ("*R ADBE", "Adobe Inc"), ("ADBE", "*R Adobe Inc")],
)
def test_hargreaves_parse_strips_transfer_marker_from_code_or_name(code, name):
    csv_data = f"Code,Stock,Units held,Price (pence),Cost (£)\n{code},{name},5,1500,50\n"

    [transfer] = hargreaves.parse(csv_data.encode())

    assert transfer.ticker == "ADBE"
    assert transfer.instrument_name == "Adobe Inc"
    assert transfer.type is None
    assert transfer.comments == hargreaves.TRANSFER_IN_COMMENT


def test_hargreaves_parse_does_not_strip_glued_leading_marker():
    """A leading ``*R`` glued to the code ("*RADBE") is not a marker and is left alone."""
    csv_data = "Code,Stock,Units held,Price (pence),Cost (£)\n*RADBE,Adobe Inc,5,1500,50\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.ticker == "*RADBE"
    assert holding.comments is None


@pytest.mark.parametrize("code", ["FOO*R", "FOO *R"])
def test_hargreaves_parse_strips_trailing_marker_glued_or_spaced(code):
    """HL tickers never contain ``*``, so a glued trailing ``*R`` is stripped like a spaced one."""
    csv_data = f"Code,Stock,Units held,Price (pence),Cost (£)\n{code},Foo plc,5,1500,50\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.ticker == "FOO"
    assert holding.comments == hargreaves.TRANSFER_IN_COMMENT


def test_hargreaves_parse_reads_name_column_case_insensitively():
    # The header row itself must start with "Code" (skip_non_datatable_rows), so vary the name column only.
    csv_data = "Code,STOCK,Units held,Price (pence),Cost (£)\nAAA,Alpha plc,10,150,15\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.ticker == "AAA"
    assert holding.instrument_name == "Alpha plc"


def test_hargreaves_parse_without_name_column_leaves_instrument_name_unset():
    [holding] = hargreaves.parse("Code,Units held,Price (pence),Cost (£)\nAAA,10,150,15\n".encode())

    assert holding.instrument_name is None


def test_mark_transfer_in_keeps_nonzero_cost_and_flags_zero():
    costed = hargreaves.add_position(ticker="UPS", price=10.0, units=1, amount_minor=0.5)
    zero = hargreaves.add_position(ticker="B", price=10.0, units=1, amount_minor=0.0)

    hargreaves._mark_transfer_in(costed)
    hargreaves._mark_transfer_in(zero)

    assert costed.amount_minor == pytest.approx(0.5)
    assert costed.comments == hargreaves.TRANSFER_IN_COMMENT
    assert zero.amount_minor is None
    assert zero.comments == TRANSFER_WITH_MISSING_COST


def test_hargreaves_transfer_in_rows_do_not_add_units_in_replay():
    """``*R`` rows from an undated holdings export must not double-count dated BUYs (#8474).

    Imported via /transactions/import, an undated TRANSFER_IN would replay
    last and add its units on top of the ledger's existing BUY.
    """
    from backend.common.holdings_rebuild import replay_transactions
    from backend.routes.transactions import _tx_data_from_parsed

    # No TRANSFER_IN type is intentional -- see the revised Success criteria on #8474.
    ledger = [{"type": "BUY", "ticker": "UPS", "units": 10, "amount_minor": 7500, "date": "2020-01-02"}]
    imported = [_tx_data_from_parsed(tx) for tx in hargreaves.parse(TRANSFER_CSV.encode())]

    replay = replay_transactions([*ledger, *imported], warn=False)

    assert replay.positions["UPS"].units == pytest.approx(10)
    assert replay.positions["UPS"].cost == pytest.approx(75.0)
    assert "BIIB" not in replay.positions
    assert "AAA" not in replay.positions


def test_update_holdings_from_csv_keeps_transfer_in_cost(tmp_path: Path, monkeypatch):
    """The holdings-snapshot path keeps an ``*R`` row's booked cost under a clean ticker (#8474)."""
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(update_holdings_from_csv, "resolve_instrument_ticker", lambda ticker: None)
    update_holdings_from_csv.update_from_csv(
        owner="alice", account="isa", provider="hargreaves", data=TRANSFER_CSV.encode()
    )
    data = json.loads((tmp_path / "alice" / "isa.json").read_text())
    h = {h["ticker"]: h for h in data["holdings"]}

    assert set(h) == {"UPS.L", "BIIB.L", "AAA.L"}
    assert h["UPS.L"]["cost_basis_gbp"] == 80


def test_update_holdings_from_csv(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    result = update_holdings_from_csv.update_from_csv(
        owner="alice",
        account="isa",
        provider="hargreaves",
        data=SAMPLE_CSV.encode(),
    )
    acct_file = tmp_path / "alice" / "isa.json"
    assert acct_file.exists()
    data = json.loads(acct_file.read_text())
    assert len(data["holdings"]) == 2
    h = {h["ticker"]: h for h in data["holdings"]}
    assert h["AAA.L"]["units"] == 10
    assert h["AAA.L"]["cost_basis_gbp"] == 15
    assert h["AAA.L"]["value_gbp"] == pytest.approx(15.0)
    assert Path(result["path"]).resolve() == acct_file.resolve()


def test_hargreaves_import_uses_persisted_foreign_ticker(monkeypatch):
    monkeypatch.setattr(
        update_holdings_from_csv,
        "resolve_instrument_ticker",
        lambda ticker: "MSFT.US" if ticker == "MSFT" else None,
    )

    assert update_holdings_from_csv._normalise_ticker("MSFT", "hargreaves") == "MSFT.US"
    assert update_holdings_from_csv._normalise_ticker("3IN", "hargreaves") == "3IN.L"


def test_hargreaves_import_warns_when_falling_back_to_l_suffix(monkeypatch, caplog):
    """An unresolvable bare ticker must still fall back to .L (CSV import can't
    block on a live lookup) but should log so it can be reconciled later (#6310)."""
    monkeypatch.setattr(update_holdings_from_csv, "resolve_instrument_ticker", lambda ticker: None)

    with caplog.at_level("WARNING", logger=update_holdings_from_csv.logger.name):
        result = update_holdings_from_csv._normalise_ticker("3IN", "hargreaves")

    assert result == "3IN.L"
    assert any("3IN" in record.getMessage() for record in caplog.records)


def test_update_holdings_from_csv_aggregates_duplicate_ticker_rows(tmp_path: Path, monkeypatch):
    """Two CSV rows for the same ticker must collapse into one holding (#6264)."""
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    csv_data = "Code,Stock,Units held,Price (pence),Cost (£)\n" "AAA,Alpha,10,150,15\n" "AAA,Alpha,5,150,7.5\n"
    update_holdings_from_csv.update_from_csv(
        owner="alice", account="isa", provider="hargreaves", data=csv_data.encode()
    )
    data = json.loads((tmp_path / "alice" / "isa.json").read_text())
    assert len(data["holdings"]) == 1
    holding = data["holdings"][0]
    assert holding["ticker"] == "AAA.L"
    assert holding["units"] == pytest.approx(15.0)
    assert holding["cost_basis_gbp"] == pytest.approx(22.5)
    assert holding["value_gbp"] == pytest.approx(22.5)


def test_update_holdings_from_csv_merges_into_existing_document(tmp_path: Path, monkeypatch):
    """Fields already on the stored document must survive a CSV import (#6264)."""
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    acct_dir = tmp_path / "alice"
    acct_dir.mkdir(parents=True)
    existing = {
        "owner": "alice",
        "account_type": "isa",
        "currency": "GBP",
        "last_updated": "2020-01-01",
        "holdings": [{"ticker": "OLD.L", "units": 1, "value_gbp": 1, "cost_basis_gbp": 1}],
        "notes": "keep me",
    }
    (acct_dir / "isa.json").write_text(json.dumps(existing))

    update_holdings_from_csv.update_from_csv(
        owner="alice", account="isa", provider="hargreaves", data=SAMPLE_CSV.encode()
    )

    data = json.loads((acct_dir / "isa.json").read_text())
    assert data["notes"] == "keep me"
    assert {h["ticker"] for h in data["holdings"]} == {"AAA.L", "BBB.L"}
    assert data["last_updated"] != "2020-01-01"


def test_update_from_csv_is_not_clobbered_by_stale_transactions_file(tmp_path: Path, monkeypatch):
    """Regression test for #6263: importing a CSV must not be silently
    overwritten by a rebuild from an unrelated, stale ``*_transactions.json``
    ledger for the same account.
    """
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir(parents=True)
    stale_tx = {
        "transactions": [
            {"type": "BUY", "ticker": "OLD", "units": 999, "date": "2020-01-01"},
        ]
    }
    (owner_dir / "isa_transactions.json").write_text(json.dumps(stale_tx))

    update_holdings_from_csv.update_from_csv(
        owner="alice",
        account="isa",
        provider="hargreaves",
        data=SAMPLE_CSV.encode(),
    )

    data = json.loads((owner_dir / "isa.json").read_text())
    tickers = {h["ticker"] for h in data["holdings"]}
    assert tickers == {"AAA.L", "BBB.L"}
    assert "OLD" not in tickers


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    app = create_app()
    app.state.accounts_root = tmp_path
    with TestClient(app) as c:
        yield c


def test_holdings_import_endpoint(client: TestClient, tmp_path: Path):
    files = {"file": ("holdings.csv", SAMPLE_CSV.encode())}
    data = {"provider": "hargreaves", "owner": "alice", "account": "isa"}
    resp = client.post("/holdings/import", data=data, files=files)
    assert resp.status_code == 200
    body = resp.json()
    acct_file = tmp_path / "alice" / "isa.json"
    assert Path(body["path"]).resolve() == acct_file.resolve()
    assert acct_file.exists()


def test_holdings_reconcile_hargreaves_is_read_only(client: TestClient, tmp_path: Path):
    account_file = tmp_path / "alice" / "isa.json"
    account_file.parent.mkdir(parents=True)
    original = {
        "owner": "alice",
        "account_type": "isa",
        "currency": "GBP",
        "holdings": [
            {"ticker": "AAA.L", "units": 8, "current_price_gbp": 1.4},
            {"ticker": "OLD.L", "units": 2, "current_price_gbp": 3},
            {"ticker": "CASH.GBP", "units": 100, "cost_basis_gbp": 100},
        ],
    }
    account_file.write_text(json.dumps(original, indent=2))
    broker_csv = (
        "Code,Stock,Units held,Price (pence),Cost (£)\n"
        "AAA,Alpha,10,150,15\n"
        "NEW,New holding,5,200,10\n"
        "CASH.GBP,Cash,110,100,110\n"
    )

    before = account_file.read_bytes()
    response = client.post(
        "/holdings/reconcile",
        data={"provider": "hargreaves", "owner": "alice", "account": "ISA"},
        files={"file": ("holdings.csv", broker_csv.encode(), "text/csv")},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["added"] == [{"ticker": "NEW.L", "units": 5.0, "value_gbp": 10.0}]
    assert body["removed"] == [{"ticker": "OLD.L", "units": 2.0, "value_gbp": 6.0}]
    assert body["quantity_changed"] == [{"ticker": "AAA.L", "stored_units": 8.0, "imported_units": 10.0, "delta": 2.0}]
    assert body["value_changed"] == [
        {"ticker": "AAA.L", "stored_value_gbp": 11.2, "imported_value_gbp": 15.0, "delta_gbp": 3.8}
    ]
    assert body["cash_balance"] == {"stored_gbp": 100.0, "imported_gbp": 110.0, "delta_gbp": 10.0}
    assert account_file.read_bytes() == before


@pytest.mark.parametrize(
    ("code", "expected"),
    [("BP.", "BP.L"), ("av.", "AV.L"), ("SN. *R", "SN.L"), ("AZN.L", "AZN.L"), ("VWRL", "VWRL")],
)
def test_hargreaves_parse_canonicalises_padded_lse_epics(code, expected):
    csv_data = f"Code,Stock,Units held,Price (pence),Cost (£)\n{code},Some plc,10,100,9\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.ticker == expected


def test_hargreaves_parse_derives_price_from_value_when_labelled_price_disagrees():
    """A price ~27% off ``Value (£) / units`` (e.g. quoted in USD) must not pass through (#9679)."""
    csv_data = "Code,Units held,Price (£),Value (£),Cost (£)\nMSFT,10,127.00,1000,900\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.price == pytest.approx(100.0)
    assert holding.comments == hargreaves.PRICE_FROM_VALUE_COMMENT


def test_hargreaves_parse_keeps_labelled_price_within_value_tolerance():
    """Small rounding gaps against ``Value (£)`` keep the labelled price and add no flag."""
    csv_data = "Code,Units held,Price (pence),Value (£),Cost (£)\nBP.,10,460,45,30\n"

    [holding] = hargreaves.parse(csv_data.encode())

    assert holding.price == pytest.approx(4.6)
    assert holding.comments is None


def test_price_in_gbp_returns_value_per_unit_when_neither_scale_agrees():
    row = {"Price (pence)": "12700", "Value (£)": "1000"}

    assert hargreaves._price_in_gbp(row, 10) == pytest.approx(100.0)


ISSUE_10906_CSV = "Code,Units held,Price (pence),Cost (£)\n" "3IN,597,350,1800\n" "AAA,10,150,15\n"


def _write_account(tmp_path: Path, holdings: list[dict], account_type: str = "ISA") -> Path:
    account_file = tmp_path / "steve" / "isa.json"
    account_file.parent.mkdir(parents=True, exist_ok=True)
    account_file.write_text(
        json.dumps({"owner": "steve", "account_type": account_type, "currency": "GBP", "holdings": holdings})
    )
    return account_file


@pytest.fixture()
def no_ticker_lookup(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(update_holdings_from_csv, "resolve_instrument_ticker", lambda ticker: None)


def _import_10906(csv_data: str = ISSUE_10906_CSV) -> None:
    update_holdings_from_csv.update_from_csv(
        owner="steve", account="isa", provider="hargreaves", data=csv_data.encode()
    )


def test_update_from_csv_preserves_stored_holding_fields(tmp_path: Path, no_ticker_lookup):
    """A units change keeps acquired_date and other stored fields on every holding (#10906)."""
    account_file = _write_account(
        tmp_path,
        [
            {"ticker": "3IN.L", "units": 596, "acquired_date": "2025-06-03", "cost_basis_gbp": 1797, "note": "x"},
            {"ticker": "AAA.L", "units": 10, "acquired_date": "2024-01-02", "cost_basis_gbp": 15},
        ],
    )

    _import_10906()

    h = {h["ticker"]: h for h in json.loads(account_file.read_text())["holdings"]}
    assert h["3IN.L"]["units"] == pytest.approx(597)
    assert h["3IN.L"]["cost_basis_gbp"] == pytest.approx(1800)
    assert h["3IN.L"]["value_gbp"] == pytest.approx(2089.5)
    assert h["3IN.L"]["acquired_date"] == "2025-06-03"
    assert h["3IN.L"]["note"] == "x"
    assert h["AAA.L"]["acquired_date"] == "2024-01-02"


def test_update_from_csv_keeps_account_type_casing(tmp_path: Path, no_ticker_lookup):
    account_file = _write_account(tmp_path, [], account_type="ISA")

    _import_10906()

    assert json.loads(account_file.read_text())["account_type"] == "ISA"


def test_update_from_csv_without_cash_line_keeps_cash(tmp_path: Path, no_ticker_lookup):
    cash = {"ticker": "CASH.GBP", "units": 8367.63, "cost_basis_gbp": 8367.63}
    account_file = _write_account(tmp_path, [{"ticker": "AAA.L", "units": 10, "cost_basis_gbp": 15}, cash])

    _import_10906()

    h = {h["ticker"]: h for h in json.loads(account_file.read_text())["holdings"]}
    assert h["CASH.GBP"] == cash


def test_update_from_csv_with_cash_line_updates_cash(tmp_path: Path, no_ticker_lookup):
    account_file = _write_account(tmp_path, [{"ticker": "CASH.GBP", "units": 100, "cost_basis_gbp": 100}])

    _import_10906(ISSUE_10906_CSV + "CASH.GBP,110,100,110\n")

    h = {h["ticker"]: h for h in json.loads(account_file.read_text())["holdings"]}
    assert h["CASH.GBP"]["units"] == pytest.approx(110)
    assert h["CASH.GBP"]["value_gbp"] == pytest.approx(110)


def test_update_from_csv_adds_new_and_removes_missing_tickers(tmp_path: Path, no_ticker_lookup):
    account_file = _write_account(
        tmp_path,
        [
            {"ticker": "3IN.L", "units": 597, "acquired_date": "2025-06-03", "cost_basis_gbp": 1800},
            {"ticker": "OLD.L", "units": 2, "acquired_date": "2020-01-01", "cost_basis_gbp": 4},
        ],
    )

    _import_10906()

    h = {h["ticker"]: h for h in json.loads(account_file.read_text())["holdings"]}
    assert set(h) == {"3IN.L", "AAA.L"}
    assert "acquired_date" not in h["AAA.L"]


def test_update_from_csv_keeps_lot_dates_for_multi_lot_ticker(tmp_path: Path, no_ticker_lookup):
    """Unchanged units leave each lot's units and date alone; cost/value are split across lots."""
    account_file = _write_account(
        tmp_path,
        [
            {"ticker": "AAA.L", "units": 6, "acquired_date": "2023-05-01", "cost_basis_gbp": 6},
            {"ticker": "AAA.L", "units": 4, "acquired_date": "2024-01-20", "cost_basis_gbp": 6},
        ],
    )

    _import_10906("Code,Units held,Price (pence),Cost (£)\nAAA,10,150,24\n")

    lots = json.loads(account_file.read_text())["holdings"]
    assert [(lot["acquired_date"], lot["units"]) for lot in lots] == [("2023-05-01", 6), ("2024-01-20", 4)]
    assert [lot["value_gbp"] for lot in lots] == pytest.approx([9.0, 6.0])
    assert [lot["cost_basis_gbp"] for lot in lots] == pytest.approx([12.0, 12.0])


@pytest.mark.parametrize(
    ("units", "expected"),
    [
        (12, [("2023-05-01", 6), ("2024-01-20", 6)]),
        (5, [("2023-05-01", 5)]),
        (8, [("2023-05-01", 6), ("2024-01-20", 2)]),
    ],
)
def test_update_from_csv_resizes_latest_lot_first(tmp_path: Path, no_ticker_lookup, units, expected):
    account_file = _write_account(
        tmp_path,
        [
            {"ticker": "AAA.L", "units": 6, "acquired_date": "2023-05-01", "cost_basis_gbp": 6},
            {"ticker": "AAA.L", "units": 4, "acquired_date": "2024-01-20", "cost_basis_gbp": 4},
        ],
    )

    _import_10906(f"Code,Units held,Price (pence),Cost (£)\nAAA,{units},150,{units}\n")

    lots = json.loads(account_file.read_text())["holdings"]
    assert [(lot["acquired_date"], lot["units"]) for lot in lots] == [(d, pytest.approx(u)) for d, u in expected]


def test_reconcile_preview_agrees_with_import_when_csv_has_no_cash(client: TestClient, tmp_path: Path):
    """Preview reports no cash change and the import then leaves cash alone (#10906)."""
    account_file = _write_account(
        tmp_path,
        [
            {"ticker": "AAA.L", "units": 10, "acquired_date": "2024-01-02", "cost_basis_gbp": 15},
            {"ticker": "CASH.GBP", "units": 8367.63, "cost_basis_gbp": 8367.63},
        ],
    )
    csv_data = "Code,Units held,Price (pence),Cost (£)\nAAA,11,150,16.5\n"
    form = {"provider": "hargreaves", "owner": "steve", "account": "isa"}

    preview = client.post("/holdings/reconcile", data=form, files={"file": ("h.csv", csv_data.encode())}).json()
    imported = client.post("/holdings/import", data=form, files={"file": ("h.csv", csv_data.encode())})

    assert preview["removed"] == []
    assert preview["cash_balance"] == {"stored_gbp": 8367.63, "imported_gbp": 8367.63, "delta_gbp": 0.0}
    assert imported.status_code == 200
    stored = json.loads(account_file.read_text())
    h = {h["ticker"]: h for h in stored["holdings"]}
    assert set(h) == {"AAA.L", "CASH.GBP"}
    assert h["AAA.L"]["units"] == pytest.approx(11)
    assert h["AAA.L"]["acquired_date"] == "2024-01-02"
    assert stored["account_type"] == "ISA"


def test_update_from_csv_adds_cash_line_to_account_without_cash(tmp_path: Path, no_ticker_lookup):
    account_file = _write_account(tmp_path, [{"ticker": "AAA.L", "units": 10, "cost_basis_gbp": 15}])

    _import_10906(ISSUE_10906_CSV + "CASH.GBP,50,100,50\n")

    h = {h["ticker"]: h for h in json.loads(account_file.read_text())["holdings"]}
    assert h["CASH.GBP"]["units"] == pytest.approx(50)


def test_update_from_csv_uses_form_account_when_stored_type_missing(tmp_path: Path, no_ticker_lookup):
    account_file = tmp_path / "steve" / "isa.json"
    account_file.parent.mkdir(parents=True)
    account_file.write_text(json.dumps({"owner": "steve", "holdings": []}))

    _import_10906()

    assert json.loads(account_file.read_text())["account_type"] == "isa"


def test_update_from_csv_shrinks_three_lots_below_first_lot(tmp_path: Path, no_ticker_lookup):
    lots = [
        {"ticker": "AAA.L", "units": 6, "acquired_date": "2022-01-01", "cost_basis_gbp": 6},
        {"ticker": "AAA.L", "units": 4, "acquired_date": "2023-01-01", "cost_basis_gbp": 4},
        {"ticker": "AAA.L", "units": 2, "acquired_date": "2024-01-01", "cost_basis_gbp": 2},
    ]
    account_file = _write_account(tmp_path, lots)

    _import_10906("Code,Units held,Price (pence),Cost (£)\nAAA,3,150,3\n")

    stored = json.loads(account_file.read_text())["holdings"]
    assert [(lot["acquired_date"], lot["units"]) for lot in stored] == [("2022-01-01", pytest.approx(3))]


def test_resize_lots_clamps_negative_target_to_zero():
    kept = update_holdings_from_csv._resize_lots([{"units": 6}, {"units": 4}], -1)

    assert kept == [{"units": 0.0}]


# --- #10917: CSV units changes are recorded as ledger transfers ------------


def _write_ledger(tmp_path: Path, transactions: list[dict]) -> Path:
    ledger = tmp_path / "steve" / "isa_transactions.json"
    ledger.parent.mkdir(parents=True, exist_ok=True)
    ledger.write_text(json.dumps({"owner": "steve", "account_type": "isa", "transactions": transactions}))
    return ledger


def _ledger_rows(tmp_path: Path) -> list[dict]:
    return json.loads((tmp_path / "steve" / "isa_transactions.json").read_text())["transactions"]


_BOUGHT_3IN = {"type": "BUY", "ticker": "3IN.L", "date": "2025-06-03", "units": 596, "price_gbp": 3.0}
_TRACKED_3IN = {"ticker": "3IN.L", "units": 596, "acquired_date": "2025-06-03", "cost_basis_gbp": 1788}
_UNTRACKED_AAA = {"ticker": "AAA.L", "units": 10, "acquired_date": "2024-01-02", "cost_basis_gbp": 15}


def _post_unrelated_transaction(tmp_path: Path) -> dict[str, dict]:
    """Write an unrelated transaction the way the API does; it rebuilds the holdings from the ledger."""
    from backend.common.accounts_store import LocalAccountsStore
    from backend.routes import transactions

    unrelated = {"type": "BUY", "ticker": "ZZZ.L", "date": "2025-07-01", "units": 1, "price_gbp": 2.0}
    transactions._persist_transaction(LocalAccountsStore(root=tmp_path), "steve", "isa", unrelated)
    holdings = json.loads((tmp_path / "steve" / "isa.json").read_text())["holdings"]
    return {h["ticker"]: h for h in holdings}


def test_update_from_csv_records_transfer_in_that_survives_rebuild(tmp_path: Path, no_ticker_lookup):
    from backend.common.ledger_transfers import CSV_IMPORT_REASON

    _write_account(tmp_path, [_TRACKED_3IN, _UNTRACKED_AAA])
    _write_ledger(tmp_path, [_BOUGHT_3IN])

    _import_10906()

    new_rows = _ledger_rows(tmp_path)[1:]
    assert new_rows == [
        {
            "type": "TRANSFER_IN",
            "ticker": "3IN.L",
            "date": date.today().isoformat(),
            "units": 1.0,
            "reason": CSV_IMPORT_REASON,
        }
    ]

    h = _post_unrelated_transaction(tmp_path)
    assert h["3IN.L"]["units"] == pytest.approx(597)
    # The transfer has no price, so the CSV's cost survives the rebuild.
    assert h["3IN.L"]["cost_basis_gbp"] == pytest.approx(1800)
    assert h["AAA.L"]["units"] == pytest.approx(10)


def test_update_from_csv_records_transfer_out_for_decrease_and_removal(tmp_path: Path, no_ticker_lookup):
    old = {"ticker": "OLD.L", "units": 4, "cost_basis_gbp": 8}
    _write_account(tmp_path, [_TRACKED_3IN, _UNTRACKED_AAA, old])
    _write_ledger(
        tmp_path, [_BOUGHT_3IN, {"type": "BUY", "ticker": "OLD.L", "date": "2025-01-02", "units": 4, "price_gbp": 2}]
    )

    _import_10906("Code,Units held,Price (pence),Cost (£)\n" "3IN,595,350,1785\n" "AAA,10,150,15\n")

    new_rows = [(r["type"], r["ticker"], r["units"]) for r in _ledger_rows(tmp_path)[2:]]
    assert new_rows == [("TRANSFER_OUT", "3IN.L", 1.0), ("TRANSFER_OUT", "OLD.L", 4.0)]
    h = _post_unrelated_transaction(tmp_path)
    assert h["3IN.L"]["units"] == pytest.approx(595)
    assert "OLD.L" not in h


def test_update_from_csv_opens_untracked_holding_before_its_change(tmp_path: Path, no_ticker_lookup):
    """A holding no transaction mentions gets an opening balance first, so the
    rebuild that now tracks it lands on the imported units, not the delta alone."""
    from backend.common.ledger_transfers import CSV_IMPORT_REASON, OPENING_BALANCE_REASON

    untracked = {**_TRACKED_3IN}
    _write_account(tmp_path, [untracked, _UNTRACKED_AAA])

    _import_10906()

    rows = [(r["type"], r["ticker"], r["units"], r["date"], r["reason"]) for r in _ledger_rows(tmp_path)]
    assert rows == [
        ("TRANSFER_IN", "3IN.L", 596.0, "2025-06-03", OPENING_BALANCE_REASON),
        ("TRANSFER_IN", "3IN.L", 1.0, date.today().isoformat(), CSV_IMPORT_REASON),
    ]
    h = _post_unrelated_transaction(tmp_path)
    assert h["3IN.L"]["units"] == pytest.approx(597)
    assert h["AAA.L"]["units"] == pytest.approx(10)


def test_update_from_csv_unchanged_units_record_no_transaction(tmp_path: Path, no_ticker_lookup):
    _write_account(
        tmp_path,
        [{**_TRACKED_3IN, "units": 597}, _UNTRACKED_AAA, {"ticker": "CASH.GBP", "units": 100, "cost_basis_gbp": 100}],
    )

    _import_10906(ISSUE_10906_CSV + "CASH.GBP,120,100,120\n")

    assert not (tmp_path / "steve" / "isa_transactions.json").exists()


def test_reconcile_preview_records_no_transfer(client: TestClient, tmp_path: Path):
    _write_account(tmp_path, [_TRACKED_3IN])
    ledger = _write_ledger(tmp_path, [_BOUGHT_3IN])
    before = ledger.read_bytes()

    response = client.post(
        "/holdings/reconcile",
        data={"provider": "hargreaves", "owner": "steve", "account": "isa"},
        files={"file": ("holdings.csv", ISSUE_10906_CSV.encode(), "text/csv")},
    )

    assert response.status_code == 200
    assert response.json()["quantity_changed"][0]["delta"] == pytest.approx(1)
    assert ledger.read_bytes() == before


# --- #11779: a failed ledger write must not leave the new holdings behind ----


def _fail_transfers(monkeypatch) -> None:
    def boom(*args, **kwargs):
        raise RuntimeError("ledger is locked")

    monkeypatch.setattr(update_holdings_from_csv, "_record_import_transfers", boom)


def test_failed_transfers_restore_the_previous_holdings_file(tmp_path: Path, no_ticker_lookup, monkeypatch):
    account_file = _write_account(tmp_path, [_TRACKED_3IN])
    before = account_file.read_bytes()
    _fail_transfers(monkeypatch)

    with pytest.raises(RuntimeError, match="ledger is locked"):
        _import_10906()

    assert account_file.read_bytes() == before


def test_failed_transfers_remove_a_newly_created_holdings_file(tmp_path: Path, no_ticker_lookup, monkeypatch):
    _fail_transfers(monkeypatch)

    with pytest.raises(RuntimeError, match="ledger is locked"):
        _import_10906()

    assert not (tmp_path / "steve" / "isa.json").exists()


def test_retry_after_failed_transfers_records_them(tmp_path: Path, no_ticker_lookup, monkeypatch):
    _write_account(tmp_path, [_TRACKED_3IN])
    with monkeypatch.context() as patched:
        _fail_transfers(patched)
        with pytest.raises(RuntimeError):
            _import_10906()

    _import_10906()

    assert {row["ticker"] for row in _ledger_rows(tmp_path)} == {"3IN.L", "AAA.L"}


def test_failed_rollback_raises_holdings_written(tmp_path: Path, no_ticker_lookup, monkeypatch):
    account_file = _write_account(tmp_path, [_TRACKED_3IN])
    _fail_transfers(monkeypatch)

    def cannot_restore(acct_path, previous):
        raise OSError("read-only")

    monkeypatch.setattr(update_holdings_from_csv, "_restore_holdings", cannot_restore)

    with pytest.raises(update_holdings_from_csv.HoldingsWrittenError, match="Holdings written, ledger transfers"):
        _import_10906()

    assert len(json.loads(account_file.read_text())["holdings"]) == 2
