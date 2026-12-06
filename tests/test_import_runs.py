"""Per-run import summaries and ``GET /import-runs`` (#11769)."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from backend import importers
from backend.app import create_app
from backend.common import import_runs
from backend.common.import_runs import RowOutcome, list_import_runs, record_import_run, safe_source_name
from backend.config import config
from backend.routes.transactions import Transaction

NOW = datetime(2025, 1, 2, 3, 4, 5, tzinfo=timezone.utc)


def _client(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    (tmp_path / "alice").mkdir(exist_ok=True)
    return TestClient(create_app())


def _buy(**fields) -> Transaction:
    base = dict(owner="alice", account="isa", date="2024-05-01", type="BUY", ticker="PFE", price=10.5, units=2)
    return Transaction(**{**base, **fields})


def _upload(client, provider="hargreaves", name="statement.csv", **form):
    return client.post(
        "/transactions/import",
        data={"provider": provider, **form},
        files={"file": (name, b"unused", "text/csv")},
    )


def _runs(client, **params):
    resp = client.get("/import-runs", params={"owner": "alice", **params})
    assert resp.status_code == 200, resp.text
    return resp.json()["runs"]


def test_clean_run_is_recorded(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)
    monkeypatch.setattr(importers, "parse", lambda provider, data: [_buy(), _buy(ticker="BP.L")])

    assert _upload(client).status_code == 200

    [run] = _runs(client)
    assert run["status"] == "succeeded"
    assert run["provider"] == "hargreaves"
    assert run["source_file"] == "statement.csv"
    assert (run["rows_read"], run["rows_accepted"], run["rows_rejected"], run["rows_duplicate"]) == (2, 2, 0, 0)
    assert run["accounts"] == ["isa"]
    assert run["rejects"] == []
    assert run["unmapped_symbols"] == []
    assert run["error"] is None
    assert run["finished_at"] >= run["started_at"]


def test_run_with_rejected_rows_is_partial_and_lists_them(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)
    rows = [_buy(), _buy(date=None, ticker=None, instrument_name="Mystery Fund"), _buy(type="")]
    monkeypatch.setattr(importers, "parse", lambda provider, data: rows)

    assert _upload(client).status_code == 200

    [run] = _runs(client)
    assert run["status"] == "partial"
    assert (run["rows_read"], run["rows_accepted"], run["rows_rejected"]) == (3, 1, 2)
    assert {r["reason"] for r in run["rejects"]} == {"missing date", "missing type"}
    assert run["unmapped_symbols"] == ["Mystery Fund"]


def test_already_imported_rows_count_as_duplicates(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)
    monkeypatch.setattr(importers, "parse", lambda provider, data: [_buy(external_id="x-1")])

    assert _upload(client).status_code == 200
    assert _upload(client).status_code == 200

    newest, oldest = _runs(client)
    assert (oldest["rows_accepted"], oldest["rows_duplicate"]) == (1, 0)
    assert (newest["rows_accepted"], newest["rows_duplicate"], newest["rows_read"]) == (0, 1, 1)
    assert newest["status"] == "succeeded"


def test_failed_parse_is_recorded_and_still_400(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)

    def boom(provider, data):
        raise ValueError("CSV missing required columns: amount")

    monkeypatch.setattr(importers, "parse", boom)

    resp = _upload(client, owner="alice")
    assert resp.status_code == 400

    [run] = _runs(client)
    assert run["status"] == "failed"
    assert "missing required columns" in run["error"]
    assert (run["rows_read"], run["rows_accepted"]) == (0, 0)


def test_unknown_provider_is_recorded_as_failed(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)

    assert _upload(client, provider="nope", owner="alice").status_code == 400

    [run] = _runs(client)
    assert (run["status"], run["provider"]) == ("failed", "nope")
    assert "Unknown provider" in run["error"]


def test_holdings_import_reports_rows_without_a_ticker(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)
    (tmp_path / "alice" / "isa.json").write_text('{"holdings": []}')
    csv_data = "Code,Stock,Units held,Price (pence),Cost (£)\nAAA,Alpha,10,150,15\n,Orphan Fund,5,200,10\n"

    resp = client.post(
        "/holdings/import",
        data={"owner": "alice", "account": "isa", "provider": "hargreaves"},
        files={"file": ("hl.csv", csv_data.encode(), "text/csv")},
    )
    assert resp.status_code == 200, resp.text

    [run] = _runs(client, account="isa")
    assert run["status"] == "partial"
    assert (run["rows_read"], run["rows_accepted"], run["rows_rejected"]) == (2, 1, 1)
    assert run["unmapped_symbols"] == ["Orphan Fund"]
    assert run["rejects"][0]["name"] == "Orphan Fund"


def test_filters_by_account_and_source(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)
    monkeypatch.setattr(importers, "parse", lambda provider, data: [_buy()])
    _upload(client, name="a.csv")
    monkeypatch.setattr(importers, "parse", lambda provider, data: [_buy(account="sipp")])
    _upload(client, provider="moneyhub", name="b.csv")

    assert [r["source_file"] for r in _runs(client, account="SIPP")] == ["b.csv"]
    assert [r["source_file"] for r in _runs(client, source="A.CSV")] == ["a.csv"]
    assert [r["source_file"] for r in _runs(client, source="moneyhub")] == ["b.csv"]
    assert _runs(client, source="nothing") == []
    assert len(_runs(client, limit=1)) == 1


def test_unknown_owner_is_404(tmp_path, monkeypatch):
    client = _client(tmp_path, monkeypatch)
    assert client.get("/import-runs", params={"owner": "nobody"}).status_code == 404


def test_records_are_split_per_owner_and_hold_no_file_contents(tmp_path, monkeypatch):
    outcomes = [
        RowOutcome(owner="alice", status="accepted", account="isa", ticker="PFE"),
        RowOutcome(owner="bob", status="rejected", account="isa", reason="missing date", ticker="BP.L"),
    ]
    record_import_run(provider="moneyhub", source_file="x.csv", outcomes=outcomes, started_at=NOW)

    [alice] = list_import_runs("alice")
    [bob] = list_import_runs("bob")
    assert (alice.rows_read, alice.rows_rejected, alice.rejects) == (1, 0, [])
    assert (bob.rows_read, bob.rows_rejected, bob.status) == (1, 1, "partial")


def test_history_is_trimmed_and_newest_first(tmp_path, monkeypatch):
    monkeypatch.setattr(import_runs, "MAX_RUNS", 3)
    for day in range(1, 6):
        record_import_run(
            provider="p",
            source_file=f"{day}.csv",
            outcomes=[],
            started_at=datetime(2025, 1, day, tzinfo=timezone.utc),
            fallback_owner="alice",
        )

    assert [r.source_file for r in list_import_runs("alice")] == ["5.csv", "4.csv", "3.csv"]


def test_rejects_and_unmapped_lists_are_capped_but_counts_stay_exact(tmp_path, monkeypatch):
    monkeypatch.setattr(import_runs, "MAX_REJECTS", 2)
    monkeypatch.setattr(import_runs, "MAX_UNMAPPED", 2)
    outcomes = [RowOutcome(owner="alice", status="rejected", reason="bad", name=f"Fund {i}") for i in range(5)]

    [run] = record_import_run(provider="p", source_file=None, outcomes=outcomes, started_at=NOW)

    assert run.rows_rejected == 5
    assert len(run.rejects) == 2
    assert len(run.unmapped_symbols) == 2


def test_run_with_no_owner_to_file_it_under_is_not_written(tmp_path, monkeypatch):
    assert record_import_run(provider="p", source_file=None, outcomes=[], started_at=NOW) == []


def test_storage_failure_does_not_raise(tmp_path, monkeypatch):
    def broken(_owner):
        raise OSError("disk full")

    monkeypatch.setattr(import_runs, "_storage", broken)

    assert record_import_run(provider="p", source_file=None, outcomes=[], started_at=NOW, fallback_owner="a") == []


@pytest.mark.parametrize("owner", ["../evil", "a/b", ".hidden", ""])
def test_unsafe_owner_names_never_reach_storage(owner):
    with pytest.raises(ValueError):
        import_runs._storage(owner)


@pytest.mark.parametrize(
    ("filename", "expected"),
    [
        ("statement.csv", "statement.csv"),
        ("C:\\Users\\me\\hl.csv", "hl.csv"),
        ("../../etc/passwd", "passwd"),
        (None, None),
        ("", None),
    ],
)
def test_safe_source_name_strips_paths(filename, expected):
    assert safe_source_name(filename) == expected
