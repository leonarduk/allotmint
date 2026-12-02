"""A corporate-actions file that cannot be read is never overwritten (#11524)."""

import logging

import pandas as pd
import pytest

from backend.timeseries import corporate_actions as ca
from backend.timeseries import fetch_yahoo_timeseries as fy


def _dividend(day: str, value: float) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "Date": [pd.Timestamp(day)],
            "Action": [ca.DIVIDEND],
            "Value": [value],
            "Currency": ["USD"],
            "Source": ["Yahoo"],
        }
    )


def _stored_path(base: str):
    assert ca.record_corporate_actions("ABC", "L", _dividend("2025-03-03", 1.0), base=base) is True
    return ca.corporate_actions_path("ABC", "L", base=base)


def _fail_reads(monkeypatch, error: Exception) -> None:
    def fail(*_args, **_kwargs):
        raise error

    monkeypatch.setattr(ca.pd, "read_parquet", fail)


@pytest.mark.parametrize("error", [PermissionError("locked"), OSError("io"), ValueError("bad parquet")])
def test_record_leaves_an_unreadable_file_untouched(tmp_path, monkeypatch, error):
    path = _stored_path(str(tmp_path))
    with open(path, "rb") as handle:
        before = handle.read()
    _fail_reads(monkeypatch, error)

    with pytest.raises(ca.UnreadableActionsError):
        ca.record_corporate_actions("ABC", "L", _dividend("2026-12-01", 1.8), base=str(tmp_path))

    with open(path, "rb") as handle:
        assert handle.read() == before


def test_record_leaves_a_corrupt_file_untouched(tmp_path):
    path = _stored_path(str(tmp_path))
    with open(path, "wb") as handle:
        handle.write(b"not a parquet file")

    with pytest.raises(ca.UnreadableActionsError):
        ca.record_corporate_actions("ABC", "L", _dividend("2026-12-01", 1.8), base=str(tmp_path))

    with open(path, "rb") as handle:
        assert handle.read() == b"not a parquet file"


def test_readers_treat_an_unreadable_file_as_no_data(tmp_path, monkeypatch, caplog):
    _stored_path(str(tmp_path))
    _fail_reads(monkeypatch, PermissionError("locked"))

    with caplog.at_level(logging.WARNING):
        assert ca.load_corporate_actions("ABC", "L", base=str(tmp_path)).empty
        assert ca.stored_dividends("ABC", "L", base=str(tmp_path)) is None
        assert ca.dividends_confirmed_from("ABC", "L", base=str(tmp_path)) is None

    assert "Could not read corporate actions" in caplog.text


def test_price_fetch_survives_an_unreadable_file(monkeypatch, caplog):
    def refuse(*_args, **_kwargs):
        raise ca.UnreadableActionsError("Could not read corporate actions")

    monkeypatch.setattr(fy, "record_corporate_actions", refuse)

    with caplog.at_level(logging.WARNING):
        fy._store_actions("ABC", "L", _dividend("2026-12-01", 1.8))

    assert "Could not store corporate actions" in caplog.text


def test_record_creates_a_missing_file(tmp_path):
    path = _stored_path(str(tmp_path))

    assert path.startswith(str(tmp_path))
    assert len(ca.load_corporate_actions("ABC", "L", base=str(tmp_path))) == 1


@pytest.mark.parametrize(
    ("read_error", "writes"),
    [(FileNotFoundError("no such key"), 1), (PermissionError("access denied"), 0)],
)
def test_s3_store_writes_only_when_the_object_is_missing(monkeypatch, read_error, writes):
    written: list[str] = []
    _fail_reads(monkeypatch, read_error)
    monkeypatch.setattr(pd.DataFrame, "to_parquet", lambda _frame, path, **_kwargs: written.append(path))

    def record():
        return ca.record_corporate_actions("ABC", "L", _dividend("2026-12-01", 1.8), base="s3://bucket/timeseries")

    if writes:
        assert record() is True
    else:
        with pytest.raises(ca.UnreadableActionsError):
            record()

    assert len(written) == writes
    assert all(path.startswith("s3://bucket/timeseries/corporate_actions/") for path in written)
