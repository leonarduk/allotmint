"""Tests for scripts/import_ishares_holdings.py (#11492). No network access."""

from __future__ import annotations

import json
from datetime import date

import pytest

from backend.common.look_through import look_through_is_fresh
from scripts import import_ishares_holdings as script

CSV = 'Fund Holdings as of,"28/Nov/2026"\nName,Sector,Asset Class,Weight (%),Location\n' + "".join(
    f'"CO {i}","Industrials","Equity","{w}","United Kingdom"\n' for i, w in enumerate([60, 30, 10])
)


@pytest.fixture
def fund(tmp_path):
    path = tmp_path / "instruments" / "L" / "IEFV.json"
    path.parent.mkdir(parents=True)
    meta = {
        "ticker": "IEFV.L",
        "name": "iShares Edge MSCI Europe Value Factor",
        "isin": "IE00BQN1K901",
        "look_through": {"source": "morningstar", "holdings_grouping": "government"},
    }
    path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    csv_path = tmp_path / "IEFV_holdings.csv"
    csv_path.write_text(CSV, encoding="utf-8")
    return path, csv_path


def _args(path, csv_path, *extra):
    return ["--ticker", "iefv.l", "--csv", str(csv_path), "--instruments-dir", str(path.parents[1]), *extra]


def test_dry_run_does_not_write(fund, capsys):
    path, csv_path = fund
    before = path.read_text(encoding="utf-8")

    assert script.main(_args(path, csv_path)) == 0
    assert path.read_text(encoding="utf-8") == before
    assert "Would import L/IEFV.json" in capsys.readouterr().out


def test_write_stores_the_block_and_keeps_hand_set_fields(fund):
    path, csv_path = fund

    assert script.main(_args(path, csv_path, "--write")) == 0
    block = json.loads(path.read_text(encoding="utf-8"))["look_through"]
    assert block["source"] == "ishares"
    assert block["source_id"] == "IE00BQN1K901"
    assert block["imported_from"] == "IEFV_holdings.csv"
    assert block["holdings_grouping"] == "government"
    assert [h["name"] for h in block["top_holdings"]] == ["CO 0", "CO 1"]


def test_imported_block_stays_fresh_for_scheduled_refreshes(fund):
    path, csv_path = fund
    script.main(_args(path, csv_path, "--write"))
    meta = json.loads(path.read_text(encoding="utf-8"))

    assert look_through_is_fresh(meta, date(2099, 1, 1))


def test_file_without_holdings_is_not_imported(fund):
    path, csv_path = fund
    csv_path.write_text("<html>product page</html>", encoding="utf-8")

    assert script.main(_args(path, csv_path, "--write")) == 1
    assert json.loads(path.read_text(encoding="utf-8"))["look_through"]["source"] == "morningstar"


def test_unknown_ticker_or_missing_csv_exits(fund):
    path, csv_path = fund
    with pytest.raises(SystemExit, match="no instrument"):
        script.main(["--ticker", "NOPE.L", "--csv", str(csv_path), "--instruments-dir", str(path.parents[1])])
    with pytest.raises(SystemExit, match="CSV not found"):
        script.main(_args(path, csv_path.with_name("missing.csv")))
