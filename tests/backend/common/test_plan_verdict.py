"""Stored retirement-plan verdicts (#12079): one per visit, baseline, ledger flows, brief totals."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import pytest

from backend.common import plan_verdict

T0 = dt.datetime(2026, 11, 1, 9, 0, tzinfo=dt.timezone.utc)


def _verdict(lowest: float, end_year: int = 2060, run_out_year=None) -> dict:
    return {
        "run_out_year": run_out_year,
        "end_year": end_year,
        "lowest_money_gbp": lowest,
        "lowest_year": 2050,
        "starting_savings_gbp": 10_000.0,
        "pension_pots_gbp": 20_000.0,
    }


@pytest.fixture()
def data_root(monkeypatch, tmp_path):
    monkeypatch.delenv(plan_verdict.PLAN_VERDICTS_URI_ENV, raising=False)
    return tmp_path


def test_a_reload_within_the_gap_replaces_the_visits_snapshot(data_root):
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(1.0)}, T0)
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(2.0)}, T0 + dt.timedelta(minutes=20))
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(3.0)}, T0 + dt.timedelta(hours=3))

    stored = plan_verdict.load_snapshots("alex", data_root)
    assert [s["verdict"]["lowest_money_gbp"] for s in stored] == [2.0, 3.0]
    assert stored[0]["recorded_at"] == "2026-11-01T09:20:00+00:00"
    assert stored[0]["as_of"] == "2026-11-01"
    assert (data_root / "plan_verdicts" / "alex.json").exists()


def test_a_replaced_visit_keeps_its_plan_status_checks_until_new_ones_arrive(data_root):
    def save(minutes, owner="alex", **extra):
        snapshot = {"verdict": _verdict(1.0), "inputs": {"people": [{"owner": owner}]}, **extra}
        plan_verdict.save_snapshot("alex", data_root, snapshot, T0 + dt.timedelta(minutes=minutes))
        return plan_verdict.load_snapshots("alex", data_root)[-1].get("checks")

    assert save(0, checks=["readiness"]) == ["readiness"]
    assert save(5, checks=None) == ["readiness"]
    assert save(10, checks=[]) == []
    assert save(15, owner="sam") is None


def test_baseline_is_the_latest_snapshot_older_than_the_gap(data_root):
    assert plan_verdict.baseline("alex", data_root, T0) is None
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(1.0)}, T0)
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(2.0)}, T0 + dt.timedelta(days=2))

    # Minutes after the second visit, the first is still the one to compare with.
    later = T0 + dt.timedelta(days=2, minutes=5)
    assert plan_verdict.baseline("alex", data_root, later)["verdict"]["lowest_money_gbp"] == 1.0
    much_later = T0 + dt.timedelta(days=9)
    assert plan_verdict.baseline("alex", data_root, much_later)["verdict"]["lowest_money_gbp"] == 2.0


def test_baseline_passes_over_a_snapshot_stored_with_another_measure(data_root):
    """Savings-only snapshots (before #12119) have no money at the lowest point to compare."""
    old = {k: v for k, v in _verdict(0.0).items() if k != "lowest_money_gbp"}
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(1.0)}, T0)
    plan_verdict.save_snapshot(
        "alex", data_root, {"verdict": {**old, "lowest_balance_gbp": 7.0}}, T0 + dt.timedelta(days=1)
    )

    baseline = plan_verdict.baseline("alex", data_root, T0 + dt.timedelta(days=3))
    assert baseline["verdict"]["lowest_money_gbp"] == 1.0
    plan_verdict.save_snapshot("bea", data_root, {"verdict": old}, T0)
    assert plan_verdict.baseline("bea", data_root, T0 + dt.timedelta(days=3)) is None


def test_a_reload_keeps_the_visits_split_against_the_earlier_visit(data_root):
    # The snapshot a reload replaces is never the baseline (it is under the
    # gap old), so the replacement is split against the same earlier visit
    # and the brief can still use its parts.
    parts = {"time": 0, "ledger": 0, "markets": 30, "spending": 0, "assumptions": 0}
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(1_000.0)}, T0)
    for minutes, lowest in ((0, 1_020.0), (20, 1_030.0)):
        now = T0 + dt.timedelta(days=5, minutes=minutes)
        earlier = plan_verdict.baseline("alex", data_root, now)
        change = {"previous_recorded_at": earlier["recorded_at"], "change_gbp": 30.0, "parts_gbp": parts}
        plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(lowest), "change": change}, now)

    stored = plan_verdict.load_snapshots("alex", data_root)
    assert len(stored) == 2
    change = plan_verdict.change_since(stored, T0.date())
    assert change["change_gbp"] == 30.0
    assert change["parts_gbp"]["markets"] == 30.0
    assert change["unexplained_gbp"] == 0.0


def test_snapshots_are_capped(data_root):
    for day in range(plan_verdict.MAX_SNAPSHOTS + 5):
        plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(float(day))}, T0 + dt.timedelta(days=day))
    stored = plan_verdict.load_snapshots("alex", data_root)
    assert len(stored) == plan_verdict.MAX_SNAPSHOTS
    assert stored[0]["verdict"]["lowest_money_gbp"] == 5.0


def test_an_unreadable_history_is_never_overwritten(data_root):
    path = data_root / "plan_verdicts" / "alex.json"
    path.parent.mkdir(parents=True)
    path.write_text("{not json", encoding="utf-8")

    # Reading for the digest or the brief shows no change...
    assert plan_verdict.load_snapshots("alex", data_root) == []
    # ...but a save refuses rather than replace the history with one snapshot.
    with pytest.raises(plan_verdict.VerdictStoreUnavailable):
        plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(1.0)}, T0)
    assert path.read_text(encoding="utf-8") == "{not json"


def test_an_s3_read_error_is_not_read_as_no_history(monkeypatch, tmp_path):
    from botocore.exceptions import ClientError

    from backend.common.storage import S3JSONStorage

    monkeypatch.setenv(plan_verdict.PLAN_VERDICTS_URI_ENV, "s3://bucket/plan_verdicts")
    denied = ClientError({"Error": {"Code": "AccessDenied"}}, "GetObject")
    writes: list[str] = []

    def refuse(self):
        raise denied

    monkeypatch.setattr(S3JSONStorage, "load_existing", refuse)
    monkeypatch.setattr(S3JSONStorage, "save", lambda self, data: writes.append(self.key))

    assert plan_verdict.load_snapshots("alex", tmp_path) == []
    with pytest.raises(plan_verdict.VerdictStoreUnavailable):
        plan_verdict.save_snapshot("alex", tmp_path, {"verdict": _verdict(1.0)}, T0)
    assert writes == []

    # A key that does not exist yet is a first visit, stored under the prefix.
    monkeypatch.setattr(S3JSONStorage, "load_existing", lambda self: None)
    plan_verdict.save_snapshot("alex", tmp_path, {"verdict": _verdict(1.0)}, T0)
    assert writes == ["plan_verdicts/alex.json"]


def test_invalid_owner_is_rejected(data_root):
    with pytest.raises(ValueError):
        plan_verdict.load_snapshots("../x", data_root)


SAVINGS_KINDS = json.loads(
    (Path(__file__).parents[2] / "data" / "savings_account_kinds.json").read_text(encoding="utf-8")
)["counts_as_savings"]


@pytest.mark.parametrize("kind, expected", sorted(SAVINGS_KINDS.items()))
def test_savings_flows_count_the_accounts_the_forecast_counts_as_savings(kind, expected):
    # The same list frontend/tests/unit/utils/isaSavings.test.ts checks.
    assert plan_verdict._is_savings_account(kind) is expected


def test_flows_split_pension_and_savings_and_skip_the_rest():
    rows = [
        {"account": "SIPP", "type": "DEPOSIT", "date": "2026-11-05", "amount_minor": 50_000},
        {"account": "sipp", "type": "WITHDRAWAL", "date": "2026-11-06", "amount_minor": 10_000},
        {"account": "ISA", "type": "DEPOSIT", "date": "2026-11-07", "amount_minor": 20_000},
        # Holdings transferred in count at their GBP value.
        {"account": "gia", "type": "TRANSFER_IN", "date": "2026-11-08", "ticker": "X", "units": 10, "price_gbp": 3},
        # Trades, a Junior ISA, a defined benefit scheme and rows outside the window are not flows.
        {"account": "ISA", "type": "BUY", "date": "2026-11-07", "amount_minor": 20_000},
        {"account": "jisa", "type": "DEPOSIT", "date": "2026-11-07", "amount_minor": 5_000},
        {"account": "db-pension", "type": "DEPOSIT", "date": "2026-11-07", "amount_minor": 5_000},
        {"account": "ISA", "type": "DEPOSIT", "date": "2026-11-01", "amount_minor": 99_999},
        {"account": "ISA", "type": "DEPOSIT", "date": "2026-12-12", "amount_minor": 99_999},
        {"account": "ISA", "type": "DEPOSIT", "date": None, "amount_minor": 1},
        {"account": "ISA", "type": "DEPOSIT", "date": "2026-11-09", "currency": "USD", "amount_minor": 1},
    ]
    flows = plan_verdict.account_flows_between(rows, dt.date(2026, 11, 1), dt.date(2026, 12, 11))
    assert flows == {"pension_gbp": 400.0, "savings_gbp": 230.0, "skipped": 2}


def test_a_history_that_is_not_an_object_is_never_overwritten(data_root):
    path = data_root / "plan_verdicts" / "alex.json"
    path.parent.mkdir(parents=True)
    path.write_text("[]", encoding="utf-8")

    assert plan_verdict.load_snapshots("alex", data_root) == []
    with pytest.raises(plan_verdict.VerdictStoreUnavailable):
        plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(1.0)}, T0)
    assert path.read_text(encoding="utf-8") == "[]"


def test_snapshots_with_no_readable_time_are_left_out(data_root):
    plan_verdict.save_snapshot("alex", data_root, {"verdict": _verdict(1.0)}, T0)
    path = data_root / "plan_verdicts" / "alex.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["snapshots"].append({"recorded_at": "not a time", "verdict": _verdict(2.0)})
    # A stored time with no zone is read as UTC.
    document["snapshots"].append({"recorded_at": "2026-11-03T09:00:00", "verdict": _verdict(3.0)})
    path.write_text(json.dumps(document), encoding="utf-8")

    stored = plan_verdict.load_snapshots("alex", data_root)
    assert [s["verdict"]["lowest_money_gbp"] for s in stored] == [1.0, 3.0]


def _snap(recorded_at: str, lowest: float, change=None) -> dict:
    return {
        "recorded_at": recorded_at,
        "as_of": recorded_at[:10],
        "verdict": _verdict(lowest),
        **({"change": change} if change else {}),
    }


def test_change_since_adds_up_the_stored_parts():
    snaps = [
        _snap("2026-10-01T09:00:00+00:00", 1_000.0),
        _snap(
            "2026-10-20T09:00:00+00:00",
            1_500.0,
            {
                "previous_recorded_at": "2026-10-01T09:00:00+00:00",
                "change_gbp": 500.0,
                "parts_gbp": {"time": 0, "ledger": 200, "markets": 400, "spending": -100, "assumptions": 0},
            },
        ),
        _snap(
            "2026-11-05T09:00:00+00:00",
            1_300.0,
            {
                "previous_recorded_at": "2026-10-20T09:00:00+00:00",
                "change_gbp": -200.0,
                "parts_gbp": {"time": 10, "ledger": 0, "markets": -210, "spending": 0, "assumptions": 0},
            },
        ),
    ]
    change = plan_verdict.change_since(snaps, dt.date(2026, 10, 9))
    assert change["since"] == "2026-10-01"
    assert change["as_of"] == "2026-11-05"
    assert change["change_gbp"] == 300.0
    assert change["parts_gbp"] == {
        "time": 10.0,
        "ledger": 200.0,
        "markets": 190.0,
        "spending": -100.0,
        "assumptions": 0.0,
    }
    assert change["unexplained_gbp"] == 0.0
    assert sum(change["parts_gbp"].values()) + change["unexplained_gbp"] == change["change_gbp"]


def test_a_step_split_against_another_snapshot_is_left_unexplained():
    snaps = [
        _snap("2026-10-01T09:00:00+00:00", 1_000.0),
        # Split against a snapshot that is no longer stored: its parts don't explain this step.
        _snap(
            "2026-10-20T09:00:00+00:00",
            1_500.0,
            {"previous_recorded_at": "2026-09-01T09:00:00+00:00", "change_gbp": 1.0, "parts_gbp": {"markets": 1.0}},
        ),
        _snap("2026-11-05T09:00:00+00:00", 1_300.0),
    ]
    change = plan_verdict.change_since(snaps, dt.date(2026, 10, 9))
    assert change["parts_gbp"] == dict.fromkeys(plan_verdict.PART_KEYS, 0.0)
    assert change["unexplained_gbp"] == 300.0


def test_change_since_starts_at_the_last_visit_on_the_start_day_and_explains_each_step():
    # Two visits on the brief's start day: the window starts at the later one,
    # and each step after it was split against the snapshot just before it,
    # so nothing falls into unexplained.
    parts = {"time": 0, "ledger": 0, "markets": 50, "spending": 0, "assumptions": 0}
    snaps = [
        _snap("2026-10-09T08:00:00+00:00", 900.0),
        _snap(
            "2026-10-09T18:00:00+00:00",
            1_000.0,
            {"previous_recorded_at": "2026-10-09T08:00:00+00:00", "change_gbp": 100.0, "parts_gbp": parts},
        ),
        _snap(
            "2026-10-20T09:00:00+00:00",
            1_050.0,
            {"previous_recorded_at": "2026-10-09T18:00:00+00:00", "change_gbp": 50.0, "parts_gbp": parts},
        ),
    ]
    change = plan_verdict.change_since(snaps, dt.date(2026, 10, 9))
    assert change["previous"] == snaps[1]["verdict"]
    assert change["change_gbp"] == 50.0
    assert change["parts_gbp"]["markets"] == 50.0
    assert change["unexplained_gbp"] == 0.0


@pytest.mark.parametrize(
    "parts_gbp",
    [
        # Some causes only: none of them is credited with the step.
        {"time": 0, "ledger": 0, "markets": 50, "spending": 0},
        # A cause that is not a number.
        {"time": 0, "ledger": 0, "markets": "50", "spending": 0, "assumptions": 0},
        {"time": 0, "ledger": 0, "markets": float("nan"), "spending": 0, "assumptions": 0},
    ],
)
def test_a_step_with_unusable_stored_parts_is_left_unexplained(parts_gbp):
    snaps = [
        _snap("2026-10-01T09:00:00+00:00", 1_000.0),
        _snap(
            "2026-10-20T09:00:00+00:00",
            1_050.0,
            {"previous_recorded_at": "2026-10-01T09:00:00+00:00", "change_gbp": 50.0, "parts_gbp": parts_gbp},
        ),
    ]
    change = plan_verdict.change_since(snaps, dt.date(2026, 10, 9))
    assert change["parts_gbp"] == dict.fromkeys(plan_verdict.PART_KEYS, 0.0)
    assert change["unexplained_gbp"] == 50.0


def test_change_since_starts_at_the_first_snapshot_when_none_is_that_old():
    # The store began after the brief's start date: the change runs from the
    # first snapshot, and says so with that snapshot's own date.
    snaps = [
        _snap("2026-10-15T09:00:00+00:00", 1_000.0),
        _snap("2026-10-20T09:00:00+00:00", 1_200.0),
    ]
    change = plan_verdict.change_since(snaps, dt.date(2026, 10, 9))
    assert change["since"] == "2026-10-15"
    assert change["previous"] == snaps[0]["verdict"]
    assert change["change_gbp"] == 200.0


@pytest.mark.parametrize("as_of", [None, ""])
def test_change_since_dates_snapshots_by_when_they_were_recorded(as_of):
    # A snapshot whose as_of text is missing is not taken for one before the
    # start date: the window still starts at the visit before it.
    parts = {"time": 0, "ledger": 0, "markets": 50, "spending": 0, "assumptions": 0}
    later = _snap(
        "2026-10-20T09:00:00+00:00",
        1_050.0,
        {"previous_recorded_at": "2026-10-01T09:00:00+00:00", "change_gbp": 50.0, "parts_gbp": parts},
    )
    if as_of is None:
        del later["as_of"]
    else:
        later["as_of"] = as_of
    snaps = [_snap("2026-10-01T09:00:00+00:00", 1_000.0), later, _snap("2026-11-05T09:00:00+00:00", 1_050.0)]
    change = plan_verdict.change_since(snaps, dt.date(2026, 10, 9))
    assert change["since"] == "2026-10-01"
    assert change["previous"] == snaps[0]["verdict"]
    assert change["parts_gbp"]["markets"] == 50.0
    assert change["unexplained_gbp"] == 0.0


def test_change_since_needs_a_snapshot_after_the_start():
    assert plan_verdict.change_since([], dt.date(2026, 10, 9)) is None
    one = [_snap("2026-10-01T09:00:00+00:00", 1_000.0)]
    assert plan_verdict.change_since(one, dt.date(2026, 10, 9)) is None
    # Nothing recorded since the last brief: nothing to report.
    two = one + [_snap("2026-10-05T09:00:00+00:00", 1_200.0)]
    assert plan_verdict.change_since(two, dt.date(2026, 10, 9)) is None


def test_change_since_passes_over_snapshots_stored_with_another_measure():
    """The brief must not set a savings-only figure against the current measure."""
    old = _snap("2026-10-01T09:00:00+00:00", 0.0)
    old["verdict"]["lowest_balance_gbp"] = old["verdict"].pop("lowest_money_gbp")
    first = _snap("2026-10-20T09:00:00+00:00", 1_500.0)
    latest = _snap("2026-11-05T09:00:00+00:00", 1_300.0)

    assert plan_verdict.change_since([old, first], dt.date(2026, 10, 9)) is None
    change = plan_verdict.change_since([old, first, latest], dt.date(2026, 10, 9))
    assert change["previous"]["lowest_money_gbp"] == 1_500.0
