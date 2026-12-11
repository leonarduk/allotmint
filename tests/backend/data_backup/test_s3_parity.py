"""A backup taken from local files restores into S3 and exports the same documents back (#12101)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

import backend.data_backup.service as backup_service
from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
from backend.common.storage import S3JSONStorage
from backend.config import config
from backend.data_backup import kinds as kinds_mod
from backend.data_backup.kinds import BackupStores
from backend.data_backup.service import (
    Caller,
    RestoreFailed,
    export_backup,
    preview_restore,
    restore_backup,
)
from tests.backend.fake_s3 import FakeS3
from tests.test_data_backup import ALICE, ALICE_EMAIL, _documents, _seed_owner, _write

BUCKET = "backup-bucket"
S3_URIS = {
    "PLANS_URI": f"s3://{BUCKET}/plans",
    "DECISION_JOURNAL_URI": f"s3://{BUCKET}/decision_journal",
    "CONTRIBUTION_SCHEDULES_URI": f"s3://{BUCKET}/contribution_schedules",
    "PLAN_BRIEFS_URI": f"s3://{BUCKET}/plan_briefs",
    "RETIREMENT_READINESS_URI": f"s3://{BUCKET}/retirement_readiness",
    "PENSION_SNAPSHOTS_URI": f"s3://{BUCKET}/pension-reports/pension_snapshots.json",
}


@pytest.fixture
def local_backup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> bytes:
    """A backup of one owner, taken from local files."""
    root = tmp_path / "local"
    _seed_owner(root, ALICE, ALICE_EMAIL, 12_000)
    snapshots = root / "pension_snapshots.json"
    _write(
        snapshots, {ALICE: {"year": 2026, "start_of_year_pot_gbp": 1, "last_pot_gbp": 2, "last_as_of": "2026-11-30"}}
    )
    for name in S3_URIS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("RETIREMENT_READINESS_URI", str(root / "retirement_readiness"))
    monkeypatch.setenv("PENSION_SNAPSHOTS_URI", f"file://{snapshots}")
    stores = BackupStores(accounts=LocalAccountsStore(root=root / "accounts"), data_root=root)
    return export_backup(stores, [ALICE]).archive


@pytest.fixture
def s3_stores(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[BackupStores, FakeS3]:
    fake = FakeS3(page_size=100)
    monkeypatch.setattr("boto3.client", lambda service, *args, **kwargs: fake)
    for name, uri in S3_URIS.items():
        monkeypatch.setenv(name, uri)
    monkeypatch.setattr(config, "disable_auth", True)
    stores = BackupStores(
        accounts=S3AccountsStore(bucket=BUCKET, client=fake),
        data_root=tmp_path / "unused",
        shared_accounts=S3AccountsStore(bucket=BUCKET, prefix="accounts", client=fake),
    )
    return stores, fake


def test_a_local_backup_restores_into_s3_and_exports_the_same(local_backup, s3_stores, tmp_path):
    stores, fake = s3_stores
    caller = Caller(identity=None, is_admin=True, accounts_root=tmp_path)

    preview = preview_restore(stores, local_backup, caller)
    results = restore_backup(stores, local_backup, caller, [ALICE], preview.archive_sha256)

    assert results[0].removed == [] and len(results[0].written) == len(_documents(local_backup))
    assert _documents(export_backup(stores, [ALICE]).archive) == _documents(local_backup)
    assert (BUCKET, f"writable-accounts/{ALICE}/isa.json") in fake.objects
    assert (BUCKET, f"plans/{ALICE}.json") in fake.objects
    assert not any(key.startswith("accounts/") for _, key in fake.objects), "the shared prefix is never written"
    assert not (tmp_path / "unused").exists(), "nothing goes to local disk when S3 is configured"


def test_a_document_only_in_the_read_only_prefix_is_exported_and_kept(local_backup, s3_stores, tmp_path):
    stores, fake = s3_stores
    fake.objects[(BUCKET, f"accounts/{ALICE}/legacy.json")] = b'{"note": "from the shared dataset"}'
    caller = Caller(identity=None, is_admin=True, accounts_root=tmp_path)

    preview = preview_restore(stores, local_backup, caller)
    changes = {c.path: c.change for c in preview.owners[0].changes}
    results = restore_backup(stores, local_backup, caller, [ALICE], preview.archive_sha256)

    assert changes["account/legacy.json"] == "kept_read_only"
    assert results[0].kept_read_only == ["account/legacy.json"]
    exported = _documents(export_backup(stores, [ALICE]).archive)
    assert exported[f"owners/{ALICE}/account/legacy.json"] == {"note": "from the shared dataset"}


def test_a_read_only_person_file_is_kept_not_shadowed_by_a_writable_copy(local_backup, s3_stores, tmp_path):
    """The app reads a shared ``person.json`` before a writable one, so a restore must leave it be."""
    stores, fake = s3_stores
    shared = {"owner": ALICE, "dob": "1975-06-01", "email": ALICE_EMAIL, "viewers": ["viewer@example.com"]}
    fake.objects[(BUCKET, f"accounts/{ALICE}/person.json")] = json.dumps(shared).encode("utf-8")
    caller = Caller(identity=None, is_admin=True, accounts_root=tmp_path)

    preview = preview_restore(stores, local_backup, caller)
    changes = {c.path: c.change for c in preview.owners[0].changes}
    results = restore_backup(stores, local_backup, caller, [ALICE], preview.archive_sha256)

    assert changes["account/person.json"] == "kept_read_only"
    assert results[0].kept_read_only == ["account/person.json"]
    assert "account/person.json" not in results[0].written
    assert (BUCKET, f"writable-accounts/{ALICE}/person.json") not in fake.objects
    assert _documents(export_backup(stores, [ALICE]).archive)[f"owners/{ALICE}/account/person.json"] == shared


def test_a_failed_restore_leaves_both_person_files_as_they_were(local_backup, s3_stores, tmp_path, monkeypatch):
    """A rollback puts back only what a restore may write: the shared person.json wins, so it is untouched."""
    stores, fake = s3_stores
    shared = {"owner": ALICE, "dob": "1975-06-01", "email": ALICE_EMAIL, "viewers": []}
    writable = {"owner": ALICE, "dob": "1975-06-01", "email": ALICE_EMAIL, "viewers": ["old@example.com"]}
    fake.objects[(BUCKET, f"accounts/{ALICE}/person.json")] = json.dumps(shared).encode("utf-8")
    fake.objects[(BUCKET, f"writable-accounts/{ALICE}/person.json")] = json.dumps(writable).encode("utf-8")
    before = dict(fake.objects)
    real_write = backup_service.write_document

    def fail_isa(stores, owner, rel, document):
        if rel == "account/isa.json":
            raise OSError("disk full")
        real_write(stores, owner, rel, document)

    monkeypatch.setattr(backup_service, "write_document", fail_isa)
    caller = Caller(identity=None, is_admin=True, accounts_root=tmp_path)
    preview = preview_restore(stores, local_backup, caller)

    with pytest.raises(RestoreFailed) as failed:
        restore_backup(stores, local_backup, caller, [ALICE], preview.archive_sha256)

    assert failed.value.rollback_problems == []
    assert fake.objects == before


def test_an_owner_with_nothing_saved_is_left_out_so_the_file_restores(local_backup, s3_stores, tmp_path):
    stores, _ = s3_stores
    caller = Caller(identity=None, is_admin=True, accounts_root=tmp_path)
    sha256 = preview_restore(stores, local_backup, caller).archive_sha256
    restore_backup(stores, local_backup, caller, [ALICE], sha256)

    result = export_backup(stores, [ALICE, "nobody"])

    assert result.owners == [ALICE]
    assert "nobody: they have nothing a backup holds, so they are not in this one" in result.problems
    assert [owner.owner for owner in preview_restore(stores, result.archive, caller).owners] == [ALICE]


SNAPSHOTS_KEY = "pension-reports/pension_snapshots.json"
ENTRY = {"year": 2026, "start_of_year_pot_gbp": 1, "last_pot_gbp": 2, "last_as_of": "2026-11-30"}


def _racing_snapshots(fake: FakeS3, races: int):
    """Snapshot storage where another owner's snapshot lands between each read and the first ``races`` writes."""
    raced: list[int] = []

    class Racing(S3JSONStorage):
        def save_if_match(self, data, etag):
            if len(raced) < races:
                raced.append(1)
                current = json.loads(fake.objects.get((BUCKET, SNAPSHOTS_KEY), b"{}"))
                current[f"other{len(raced)}"] = ENTRY
                fake.objects[(BUCKET, SNAPSHOTS_KEY)] = json.dumps(current).encode("utf-8")
            super().save_if_match(data, etag)

    return lambda: Racing(bucket=BUCKET, key=SNAPSHOTS_KEY, client=fake)


def test_a_snapshot_recorded_during_a_restore_is_kept(s3_stores, monkeypatch):
    stores, fake = s3_stores
    monkeypatch.setattr(kinds_mod, "snapshots_storage", _racing_snapshots(fake, races=1))

    kinds_mod.write_document(stores, ALICE, "pension_snapshot.json", ENTRY)

    assert json.loads(fake.objects[(BUCKET, SNAPSHOTS_KEY)]) == {"other1": ENTRY, ALICE: ENTRY}


def test_a_snapshot_document_that_keeps_changing_fails_the_write(s3_stores, monkeypatch):
    stores, fake = s3_stores
    monkeypatch.setattr(kinds_mod, "snapshots_storage", _racing_snapshots(fake, races=99))

    with pytest.raises(kinds_mod.SnapshotWriteConflict):
        kinds_mod.write_document(stores, ALICE, "pension_snapshot.json", ENTRY)

    assert ALICE not in json.loads(fake.objects[(BUCKET, SNAPSHOTS_KEY)])


def test_removing_a_snapshot_keeps_one_recorded_meanwhile(s3_stores, monkeypatch):
    stores, fake = s3_stores
    fake.objects[(BUCKET, SNAPSHOTS_KEY)] = json.dumps({ALICE: ENTRY}).encode("utf-8")
    monkeypatch.setattr(kinds_mod, "snapshots_storage", _racing_snapshots(fake, races=1))

    kinds_mod.delete_document(stores, ALICE, "pension_snapshot.json")

    assert json.loads(fake.objects[(BUCKET, SNAPSHOTS_KEY)]) == {"other1": ENTRY}
