"""Export and import of one account's transactions as CSV (#11641). Made-up data only."""

from __future__ import annotations

import csv
import io
import json
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common import ledger_csv
from backend.common.csv_safety import escape_cell, unescape_cell
from backend.config import config

OWNER = "testowner"

ROWS = [
    {"date": "2024-01-02", "type": "DEPOSIT", "amount_minor": 500000, "reason": "opening cash", "kind": "x"},
    {
        "date": "2024-01-03",
        "type": "BUY",
        "ticker": "AAA.L",
        "units": 10.5,
        "price_gbp": 12.3456,
        "fees": 6.5,
        "stamp_duty": 0.62,
        "fx_charge": 1.25,
        "reason": '=HYPERLINK("http://example.invalid")',
        "comments": "two lines,\r\nwith a comma and £",
        "external_id": "ext-1",
    },
    # A legacy row with fields that have no column.
    {
        "date": "2024-01-04T00:00",
        "type": "PURCHASE",
        "security_ref": "ref-9",
        "shares": 200000000,
        "amount_minor": 4000.0,
        "instrument_name": "-Example Fund",
    },
]


def _write(path, payload):
    path.write_text(json.dumps(payload), encoding="utf-8")


def _account(owner_dir, account, rows=None, **metadata):
    _write(owner_dir / f"{account}.json", {"owner": OWNER, "account_type": account, "holdings": [], **metadata})
    if rows is not None:
        _write(
            owner_dir / f"{account}_transactions.json", {"owner": OWNER, "account_type": account, "transactions": rows}
        )


@pytest.fixture
def env(tmp_path, monkeypatch):
    owner_dir = tmp_path / OWNER
    owner_dir.mkdir()
    _write(owner_dir / "person.json", {"owner": OWNER})
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    app = create_app()
    app.state.accounts_root = tmp_path
    with TestClient(app) as client:
        # After startup, whose reconciliation would add rows to a ledger ahead of its holdings.
        _account(owner_dir, "isa", ROWS, isa_kind="stocks_and_shares")
        _account(owner_dir, "isa-2", isa_kind="stocks_and_shares")
        _account(owner_dir, "isa-3", isa_kind="cash")
        yield client, owner_dir


def _export(client, account="isa"):
    response = client.get(f"/accounts/{OWNER}/{account}/transactions.csv")
    assert response.status_code == 200, response.text
    return response.content


def _import(client, account, data, dry_run=None):
    form = {} if dry_run is None else {"dry_run": str(dry_run).lower()}
    return client.post(
        f"/accounts/{OWNER}/{account}/transactions/import-csv",
        data=form,
        files={"file": ("t.csv", data, "text/csv")},
    )


def _stored(owner_dir, account):
    path = owner_dir / f"{account}_transactions.json"
    return json.loads(path.read_text(encoding="utf-8"))["transactions"] if path.exists() else []


def _holdings(owner_dir, account):
    document = json.loads((owner_dir / f"{account}.json").read_text(encoding="utf-8"))
    return {h["ticker"]: h["units"] for h in document["holdings"]}


def _csv(*lines):
    return ("\r\n".join(lines) + "\r\n").encode()


@pytest.mark.parametrize("value", ["=1+1", "+x", "-x", "@x", "\tx", "'=x", "''=x", "'-5", "-5", "it's", "plain"])
def test_formula_escaping_is_reversible_and_safe(value):
    escaped = escape_cell(value)

    assert unescape_cell(escaped) == value
    assert not escaped.startswith(("=", "+", "@", "\t")) or escaped == "-5"


def test_export_neutralises_formulas(env):
    client, _ = env

    records = list(csv.DictReader(io.StringIO(_export(client).decode(), newline="")))

    assert records[1]["reason"] == '\'=HYPERLINK("http://example.invalid")'
    assert records[1]["stamp_duty"] == "0.62"
    assert records[1]["fx_charge"] == "1.25"


def test_export_round_trips_into_an_empty_account(env):
    client, owner_dir = env
    exported = _export(client)
    (owner_dir / "isa_transactions.json").unlink()

    response = _import(client, "isa-2", exported, dry_run=False)

    assert response.json()["counts"] == {"new": 3, "duplicate": 0, "error": 0}
    assert _stored(owner_dir, "isa-2") == ROWS
    assert _holdings(owner_dir, "isa-2")["AAA.L"] == pytest.approx(10.5)
    # 5000.00 deposited; trades move cash only for ledgers that opt in.
    assert _holdings(owner_dir, "isa-2")["CASH.GBP"] == pytest.approx(5000.0)


def test_reimporting_an_export_adds_nothing(env):
    client, owner_dir = env

    response = _import(client, "isa", _export(client), dry_run=False)

    assert response.json()["counts"] == {"new": 0, "duplicate": 3, "error": 0}
    assert _stored(owner_dir, "isa") == ROWS


def test_balancing_rows_the_app_wrote_round_trip(env):
    client, owner_dir = env
    rows = [
        {"date": "2024-03-01", "ticker": "AAA.L", "type": "SELL", "units": 1.0, "synthetic": True},
        {"date": "2024-03-01", "ticker": "CASH.GBP", "type": "SELL", "units": 5.0, "synthetic": True},
    ]
    _write(owner_dir / "isa_transactions.json", {"owner": OWNER, "account_type": "isa", "transactions": rows})
    exported = _export(client)
    (owner_dir / "isa_transactions.json").unlink()

    response = _import(client, "isa-2", exported, dry_run=False)

    assert response.json()["counts"]["new"] == 2
    assert _stored(owner_dir, "isa-2") == rows


def test_preview_is_the_default_and_writes_nothing(env):
    client, owner_dir = env
    data = _csv("date,type,amount_gbp,reason", "2024-02-01,deposit,10.00,top up")

    response = _import(client, "isa-2", data)

    body = response.json()
    assert body["dry_run"] is True
    assert body["counts"]["new"] == 1
    assert body["rows"][0]["type"] == "DEPOSIT"
    assert not (owner_dir / "isa-2_transactions.json").exists()


def test_bad_rows_are_reported_and_only_good_ones_written(env):
    client, owner_dir = env
    future = (date.today() + timedelta(days=10)).isoformat()
    data = _csv(
        "date,type,ticker,units,price_gbp,amount_gbp,fees,stamp_duty,extra",
        "2024-02-01,DEPOSIT,,,,10.00,,,",
        "01/02/2024,DEPOSIT,,,,1000,,,",
        f"{future},DEPOSIT,,,,1000,,,",
        "2024-02-01,DEPOSIT,,,,lots,,,",
        "2024-02-01,BUY,,1,2,,,,",
        "2024-02-01,BUY,AAA.L,1,2,,1,5,",
        '2024-02-01,DIVIDEND,AAA.L,,,100,,,"{""estimated"": true}"',
        '2024-02-01,DEPOSIT,,,,100,,,"{""id"": ""x""}"',
        '2024-02-01,DEPOSIT,,,,100,,,"{""synthetic"": ""maybe""}"',
        "2024-02-01,DEPOSIT,,,,,,,",
        ",DEPOSIT,,,,100,,,",
    )

    body = _import(client, "isa-2", data, dry_run=False).json()

    assert body["counts"] == {"new": 1, "duplicate": 0, "error": 10}
    assert [row["line"] for row in body["rows"] if row["status"] == "error"] == list(range(3, 13))
    assert all(row["message"] for row in body["rows"] if row["status"] == "error")
    assert _stored(owner_dir, "isa-2") == [{"date": "2024-02-01", "type": "DEPOSIT", "amount_minor": 1000}]


@pytest.mark.parametrize("column", ["amount_minor", "quantity"])
def test_a_number_too_large_for_arithmetic_is_a_bad_row(env, column):
    client, _ = env
    huge = "9" * 400
    if column == "quantity":
        data = _csv("date,type,extra", f'2024-02-01,BUY,"{{""quantity"": {huge}}}"')
    else:
        data = _csv("date,type,amount_gbp", f"2024-02-01,DEPOSIT,{huge}")
        column = "amount_gbp"

    response = _import(client, "isa-2", data)

    assert response.json()["rows"][0]["message"] == f"{column} is too large"


def test_import_keeps_the_history_of_a_read_only_ledger(env, tmp_path, monkeypatch):
    client, owner_dir = env
    shared = tmp_path / "shared"
    (shared / OWNER).mkdir(parents=True)
    old = {"date": "2023-01-01", "type": "DEPOSIT", "amount_minor": 100}
    _write(shared / OWNER / "isa-2_transactions.json", {"trade_cash_effects": True, "transactions": [old]})
    monkeypatch.setattr("backend.routes.transactions._global_accounts_root", lambda: shared)

    response = _import(client, "isa-2", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,0.50"), dry_run=False)

    assert response.json()["counts"]["new"] == 1
    document = json.loads((owner_dir / "isa-2_transactions.json").read_text(encoding="utf-8"))
    assert document["transactions"] == [old, {"date": "2024-02-01", "type": "DEPOSIT", "amount_minor": 50}]
    assert document["trade_cash_effects"] is True
    assert _holdings(owner_dir, "isa-2")["CASH.GBP"] == pytest.approx(1.5)


def test_cash_isa_takes_cash_rows_only(env):
    client, owner_dir = env
    data = _csv(
        "date,type,ticker,units,price_gbp,amount_gbp",
        "2024-02-01,DEPOSIT,,,,10.00",
        "2024-02-02,INTEREST,,,,0.05",
        "2024-02-03,DIVIDEND,AAA.L,,,1.00",
        "2024-02-04,BUY,AAA.L,1,2,",
    )

    body = _import(client, "isa-3", data, dry_run=False).json()

    assert [row["status"] for row in body["rows"]] == ["new", "new", "error", "error"]
    assert {row["message"] for row in body["rows"][2:]} == {ledger_csv.CASH_ISA_REASON}
    assert _holdings(owner_dir, "isa-3") == {"CASH.GBP": pytest.approx(10.05)}
    assert _stored(owner_dir, "isa") == ROWS


def test_duplicates_are_counted_not_collapsed(env):
    client, owner_dir = env
    line = "2024-02-01,DEPOSIT,1000"
    _import(client, "isa-2", _csv("date,type,amount_gbp", line), dry_run=False)

    body = _import(client, "isa-2", _csv("date,type,amount_gbp", line, line), dry_run=False).json()

    assert body["counts"] == {"new": 1, "duplicate": 1, "error": 0}
    assert len(_stored(owner_dir, "isa-2")) == 2


def test_external_id_is_matched_across_the_owners_accounts_and_within_the_file(env):
    client, _ = env
    data = _csv(
        "date,type,amount_gbp,external_id",
        "2025-02-01,DEPOSIT,1,ext-1",
        "2025-02-01,DEPOSIT,2,ext-2",
        "2025-02-02,DEPOSIT,3,ext-2",
    )

    body = _import(client, "isa-2", data).json()

    assert [row["status"] for row in body["rows"]] == ["duplicate", "new", "duplicate"]
    assert "isa" in body["rows"][0]["message"]


def test_a_row_differing_only_in_notes_is_a_duplicate(env):
    client, _ = env
    data = _csv("date,type,amount_gbp,reason", "2024-01-02,DEPOSIT,5000.00,reworded")

    assert _import(client, "isa", data).json()["rows"][0]["status"] == "duplicate"


@pytest.mark.parametrize(
    "row",
    [
        "2024-02-01,BUY,AAA.L,1,2,,true",
        "2024-02-01,BUY,AAA.L,1,,100,true",
        "2024-02-01,DEPOSIT,,,,100,true",
        "2024-02-01,BUY,AAA.L,1,,,1",
    ],
)
def test_a_file_cannot_pass_other_rows_off_as_balancing_rows(env, row):
    client, owner_dir = env
    fields, flag = row.rsplit(",", 1)
    data = _csv("date,type,ticker,units,price_gbp,amount_gbp,extra", f'{fields},"{{""synthetic"": {flag}}}"')

    body = _import(client, "isa-2", data, dry_run=False).json()

    assert body["rows"][0]["status"] == "error"
    assert "synthetic" in body["rows"][0]["message"]
    assert not (owner_dir / "isa-2_transactions.json").exists()


def test_a_row_without_the_held_rows_external_id_says_how_to_import_it(env):
    client, owner_dir = env
    header = "date,type,ticker,units,price_gbp,fees,external_id"
    line = "2024-01-03,BUY,AAA.L,10.5,12.3456,6.5,"

    row = _import(client, "isa", _csv(header, line)).json()["rows"][0]

    assert row["status"] == "duplicate"
    assert "ext-1" in row["message"] and "give it its own external_id" in row["message"]
    body = _import(client, "isa", _csv(header, f"{line}ext-other"), dry_run=False).json()
    assert body["counts"]["new"] == 1
    assert len(_stored(owner_dir, "isa")) == len(ROWS) + 1


def test_unrecognised_type_is_imported_with_a_warning(env):
    client, _ = env

    row = _import(client, "isa-2", _csv("date,type,amount_gbp", "2024-02-01,Groceries,5")).json()["rows"][0]

    assert (row["status"], row["type"]) == ("new", "Groceries")
    assert "does not change holdings or cash" in row["warning"]


@pytest.mark.parametrize(
    "data",
    [b"", b"date,amount_minor\r\n", b"date,type,colour\r\n", b'date,type\r\n"2024,DEPOSIT\r\n', b"\xff\xfe\x00"],
)
def test_unreadable_files_are_refused(env, data):
    client, _ = env

    assert _import(client, "isa-2", data).status_code == 400


def test_unknown_account_is_404(env):
    client, owner_dir = env

    assert client.get(f"/accounts/{OWNER}/sipp/transactions.csv").status_code == 404
    assert _import(client, "sipp", _csv("date,type"), dry_run=False).status_code == 404
    assert not (owner_dir / "sipp_transactions.json").exists()


def test_unreadable_ledger_is_never_overwritten(env):
    client, owner_dir = env
    path = owner_dir / "isa_transactions.json"
    path.write_text("{broken", encoding="utf-8")

    response = _import(client, "isa", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,1"), dry_run=False)

    assert response.status_code == 409
    assert path.read_text(encoding="utf-8") == "{broken"


def test_a_ledger_created_during_the_import_is_not_duplicated(env, monkeypatch):
    client, owner_dir = env
    row = {"date": "2024-02-01", "type": "DEPOSIT", "amount_minor": 1}

    def ensure_owner(self, owner):
        # Another writer creates the ledger between the first plan and the lock.
        _write(owner_dir / "isa-2_transactions.json", {"owner": OWNER, "account_type": "isa-2", "transactions": [row]})

    monkeypatch.setattr("backend.common.accounts_store.LocalAccountsStore.ensure_owner", ensure_owner)

    response = _import(client, "isa-2", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,0.01"), dry_run=False)

    assert response.json()["counts"] == {"new": 0, "duplicate": 1, "error": 0}
    assert _stored(owner_dir, "isa-2") == [row]


def test_failed_rebuild_rolls_the_rows_back(env, monkeypatch):
    client, owner_dir = env
    calls = []

    def rebuild(self, owner, account):
        calls.append(account)
        if len(calls) == 1:
            raise RuntimeError("boom")

    monkeypatch.setattr("backend.common.accounts_store.LocalAccountsStore.rebuild_portfolio", rebuild)

    with pytest.raises(RuntimeError):
        _import(client, "isa", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,1"), dry_run=False)

    assert _stored(owner_dir, "isa") == ROWS
    assert len(calls) == 2


def test_rollback_removes_only_its_own_rows(env, monkeypatch):
    client, owner_dir = env
    other = {"date": "2024-03-01", "type": "DEPOSIT", "amount_minor": 9}
    calls = []

    def rebuild(self, owner, account):
        calls.append(account)
        if len(calls) == 1:
            # Meanwhile another write drops the first row and appends one.
            _account(owner_dir, "isa", [*_stored(owner_dir, "isa")[1:], other], isa_kind="stocks_and_shares")
            raise RuntimeError("boom")

    monkeypatch.setattr("backend.common.accounts_store.LocalAccountsStore.rebuild_portfolio", rebuild)

    with pytest.raises(RuntimeError):
        _import(client, "isa", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,1"), dry_run=False)

    assert _stored(owner_dir, "isa") == [*ROWS[1:], other]


@pytest.mark.parametrize(
    "line,message",
    [
        ("2024-02-01,DEPOSIT,,,,1,,", None),
        ("2024-02-01,DEPOSIT,,,,1e999,,", "amount_gbp is too large"),
        ("2024-02-01,DEPOSIT,,,,1,,not json", "extra is not valid JSON"),
        ("2024-02-01,DEPOSIT,,,,1,,[1]", "extra must be a JSON object"),
        ("2024-02-01,DEPOSIT,,,,1,,,surplus", "more values than there are columns"),
        ('2024-02-01,DEPOSIT,,,,1,,"{""type"": ""BUY""}"', "extra repeats the column type"),
        ('2024-02-01,DEPOSIT,,,,,,"{""amount_minor"": ""lots""}"', "amount_minor is not a number"),
        ('2024-02-01,DEPOSIT,,,,,,"{""amount_minor"": NaN}"', "amount_minor is not a finite number"),
        ("2024-02-01,BUY,AAA.L,-1,2,,,", "units cannot be negative"),
        ("2024-02-01,BUY,AAA.L,,2,,,", "BUY needs units"),
        ("2024-02-01,BUY,AAA.L,1,,,,", "BUY needs price_gbp or amount_gbp"),
        ("2024-02-01,TRANSFER_IN,,,,100,,", None),
        ('2024-02-01,DEPOSIT,,,,1,,"{""synthetic"": false}"', None),
    ],
)
def test_each_row_rule_names_the_problem(env, line, message):
    client, _ = env
    data = _csv("date,type,ticker,units,price_gbp,amount_gbp,fees,extra", line)

    row = _import(client, "isa-2", data).json()["rows"][0]

    assert (row["status"], row["message"]) == ("new" if message is None else "error", message)


def test_a_value_the_api_could_not_serve_is_rejected(env):
    client, _ = env
    data = _csv("date,type,amount_gbp,extra", '2024-02-01,DEPOSIT,1,"{""instrument_name"": 5}"')

    row = _import(client, "isa-2", data).json()["rows"][0]

    assert (row["status"], row["message"]) == ("error", "Invalid value for instrument_name")


@pytest.mark.parametrize(
    "data,message",
    [
        (b"date,type,type\r\n", "A column appears more than once"),
        (_csv("date,type", *["2024-02-01,DEPOSIT"] * (ledger_csv.MAX_ROWS + 1)), "At most 20000 rows"),
    ],
    ids=["repeated column", "too many rows"],
)
def test_a_file_refused_as_a_whole_says_why(env, data, message):
    client, _ = env

    assert message in _import(client, "isa-2", data).json()["detail"]


def test_a_file_over_the_size_limit_is_refused(env, monkeypatch):
    client, _ = env
    monkeypatch.setattr("backend.routes.transactions_csv.MAX_UPLOAD_BYTES", 10)

    assert _import(client, "isa-2", _csv("date,type,amount_gbp")).status_code == 413


def test_export_keeps_values_a_column_cannot_hold(env):
    client, owner_dir = env
    rows = [{"date": "2024-02-01", "type": "DEPOSIT", "amount_minor": "12", "reason": "", "ticker": " X ", "id": "y"}]
    _write(owner_dir / "isa_transactions.json", {"owner": OWNER, "account_type": "isa", "transactions": rows})

    record = next(csv.DictReader(io.StringIO(_export(client).decode(), newline="")))

    assert record["amount_gbp"] == record["reason"] == record["ticker"] == ""
    assert json.loads(record["extra"]) == {"amount_minor": "12", "reason": "", "ticker": " X "}


def test_a_known_external_id_is_a_duplicate_even_if_the_row_changed(env):
    client, _ = env
    data = _csv("date,type,amount_gbp,external_id", "2025-02-01,DEPOSIT,7,ext-1")

    row = _import(client, "isa", data).json()["rows"][0]

    assert row["message"] == "This external id is already on this account"


@pytest.mark.parametrize("root", ["none", "unreadable", "other account"])
def test_read_only_dataset_edge_cases(env, tmp_path, monkeypatch, root):
    client, _ = env
    shared = tmp_path / "shared"
    (shared / OWNER).mkdir(parents=True)
    name = "isa-3" if root == "other account" else "isa-2"
    (shared / OWNER / f"{name}_transactions.json").write_text("{broken", encoding="utf-8")
    monkeypatch.setattr("backend.routes.transactions._global_accounts_root", lambda: None if root == "none" else shared)
    # The listing used to find external ids is not what is under test here.
    monkeypatch.setattr("backend.routes.transactions.load_all_transactions", lambda _store: [])

    response = _import(client, "isa-2", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,1"))

    assert response.status_code == (409 if root == "unreadable" else 200)


def test_a_new_ledger_without_a_transaction_list_gets_one(env, tmp_path, monkeypatch):
    client, owner_dir = env
    shared = tmp_path / "shared"
    (shared / OWNER).mkdir(parents=True)
    _write(shared / OWNER / "isa-2_transactions.json", {"transactions": None})
    monkeypatch.setattr("backend.routes.transactions._global_accounts_root", lambda: shared)

    response = _import(client, "isa-2", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,1"), dry_run=False)

    assert response.json()["counts"]["new"] == 1
    assert len(_stored(owner_dir, "isa-2")) == 1


@pytest.fixture
def demo_env(tmp_path, monkeypatch):
    """An app whose accounts root is the read-only shared dataset (demo mode)."""
    shared = tmp_path / "shared"
    (shared / OWNER).mkdir(parents=True)
    _write(shared / OWNER / "person.json", {"owner": OWNER})
    monkeypatch.setattr(config, "accounts_root", shared)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    monkeypatch.setattr("backend.routes.transactions._global_demo_root", lambda: shared.resolve())
    app = create_app()
    app.state.accounts_root = shared
    with TestClient(app) as client:
        # After startup, whose reconciliation would add rows to a ledger ahead of its holdings.
        _account(shared / OWNER, "isa", ROWS, isa_kind="stocks_and_shares")
        yield client, shared


def test_export_is_allowed_in_demo_read_only_mode(demo_env):
    """#11658: export reads only, so the read-only dataset can be exported."""
    client, shared = demo_env
    before = (shared / OWNER / "isa_transactions.json").read_bytes()

    response = client.get(f"/accounts/{OWNER}/isa/transactions.csv")

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv")
    parsed = list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))
    assert len(parsed) == len(ROWS)
    assert (shared / OWNER / "isa_transactions.json").read_bytes() == before


def test_import_is_still_refused_in_demo_read_only_mode(demo_env):
    client, shared = demo_env

    response = _import(client, "isa", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,1"), dry_run=False)

    assert response.status_code == 400
    ledger = json.loads((shared / OWNER / "isa_transactions.json").read_text())
    assert len(ledger["transactions"]) == len(ROWS)


# --- Pounds, not pence (#11776) ---------------------------------------------


def test_export_writes_pounds_with_two_decimals(env):
    client, _ = env

    records = list(csv.DictReader(io.StringIO(_export(client).decode(), newline="")))

    assert "amount_minor" not in records[0]
    assert [record["amount_gbp"] for record in records] == ["5000.00", "", "40.00"]
    # Units and per-unit prices are not money amounts in pence: unchanged.
    assert records[1]["price_gbp"] == "12.3456"
    assert records[1]["fees"] == "6.5"


@pytest.mark.parametrize(
    "pence,pounds",
    [(330, "3.30"), (5, "0.05"), (0, "0.00"), (-250, "-2.50"), (123456789, "1234567.89"), (330.0, "3.30")],
)
def test_pounds_cell_is_exact(pence, pounds):
    assert ledger_csv._pounds_cell(pence) == pounds


@pytest.mark.parametrize(
    "text,pence",
    [("3.30", 330), ("0.1", 10), ("0.30", 30), ("1234567.89", 123456789), ("19.99", 1999), ("3", 300)],
)
def test_import_reads_pounds_without_float_drift(text, pence):
    stored = ledger_csv._pence_of(text)

    assert stored == pence
    # Whole pence are stored as ints, as the UI's own write does.
    assert isinstance(stored, int)


@pytest.mark.parametrize("text", ["3.305", "0.001", "1e-3"])
def test_part_of_a_penny_is_refused_on_import(text):
    with pytest.raises(ValueError, match="more than 2 decimal places"):
        ledger_csv._pence_of(text)


def test_a_fractional_pence_ledger_value_is_exported_in_extra_unchanged(env):
    client, owner_dir = env
    rows = [{"date": "2024-03-01", "type": "INTEREST", "amount_minor": 330.5}]
    _write(owner_dir / "isa_transactions.json", {"owner": OWNER, "account_type": "isa", "transactions": rows})

    record = next(csv.DictReader(io.StringIO(_export(client).decode(), newline="")))

    assert record["amount_gbp"] == ""
    assert json.loads(record["extra"]) == {"amount_minor": 330.5}


def test_import_stores_the_same_value_as_the_ui(env):
    client, owner_dir = env
    data = _csv("date,type,amount_gbp,reason", "2024-02-01,INTEREST,3.30,interest", "2024-02-02,DEPOSIT,0.1,x")

    _import(client, "isa-3", data, dry_run=False)

    assert [row["amount_minor"] for row in _stored(owner_dir, "isa-3")] == [330, 10]


def test_a_float_sum_cannot_drift_into_the_ledger(env):
    client, owner_dir = env
    # 0.1 + 0.2 is 0.30000000000000004 as a float.
    _import(client, "isa-3", _csv("date,type,amount_gbp", "2024-02-01,DEPOSIT,0.30"), dry_run=False)

    assert _stored(owner_dir, "isa-3")[0]["amount_minor"] == 30
    assert _export(client, "isa-3").decode().splitlines()[1].split(",")[5] == "0.30"


def test_the_old_pence_header_is_rejected_with_a_clear_message(env):
    client, owner_dir = env

    response = _import(client, "isa-3", _csv("date,type,amount_minor", "2024-02-01,DEPOSIT,330"), dry_run=False)

    assert response.status_code == 400
    assert "amount_minor" in response.json()["detail"]
    assert "pence" in response.json()["detail"] and "amount_gbp" in response.json()["detail"]
    assert _stored(owner_dir, "isa-3") == []


def test_a_pence_amount_in_extra_cannot_sit_beside_a_pounds_cell(env):
    client, _ = env
    data = _csv("date,type,amount_gbp,extra", '2024-02-01,DEPOSIT,3.30,"{""amount_minor"": 330}"')

    row = _import(client, "isa-3", data).json()["rows"][0]

    assert (row["status"], row["message"]) == ("error", "extra repeats the column amount_gbp")


def test_cash_rows_round_trip_exactly_through_the_csv(env):
    client, owner_dir = env
    rows = [
        {"date": "2024-03-01", "type": "INTEREST", "amount_minor": 330, "reason": "a"},
        {"date": "2024-03-02", "type": "DEPOSIT", "amount_minor": 10, "reason": "b"},
        {"date": "2024-03-03", "type": "DEPOSIT", "amount_minor": 1999, "reason": "c"},
        {"date": "2024-03-04", "type": "INTEREST", "amount_minor": 123456789, "reason": "d"},
    ]
    _write(owner_dir / "isa_transactions.json", {"owner": OWNER, "account_type": "isa", "transactions": rows})

    _import(client, "isa-3", _export(client), dry_run=False)

    assert _stored(owner_dir, "isa-3") == rows


def test_a_fractional_pence_ledger_value_round_trips_through_extra(env):
    client, owner_dir = env
    rows = [{"date": "2024-03-01", "type": "INTEREST", "amount_minor": 330.5}]
    _write(owner_dir / "isa_transactions.json", {"owner": OWNER, "account_type": "isa", "transactions": rows})

    _import(client, "isa-3", _export(client), dry_run=False)

    assert _stored(owner_dir, "isa-3") == rows


@pytest.mark.parametrize(
    "text,message",
    [
        ("abc", "amount_gbp is not a number"),
        ("NaN", "not a finite number"),
        ("Infinity", "not a finite number"),
        ("1e20", "too large"),
    ],
)
def test_pence_of_rejects_unreadable_and_oversize_amounts(text, message):
    with pytest.raises(ValueError, match=message):
        ledger_csv._pence_of(text)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), True, "12", 1e40])
def test_pounds_cell_declines_what_it_cannot_write_exactly(value):
    assert ledger_csv._pounds_cell(value) is None or value == 1e40


def test_a_header_with_both_amount_columns_is_rejected_as_legacy(env):
    client, _ = env

    response = _import(client, "isa-3", _csv("date,type,amount_gbp,amount_minor", "2024-02-01,DEPOSIT,1.00,100"))

    assert response.status_code == 400
    assert "pence" in response.json()["detail"]
