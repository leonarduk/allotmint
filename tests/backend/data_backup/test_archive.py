"""The backup archive format and document checks (#12101): every problem is reported, nothing is trusted."""

from __future__ import annotations

import hashlib
import io
import json
import struct
import tracemalloc
import warnings
import zipfile

import pytest

from backend.common.storage import FileJSONStorage
from backend.data_backup import archive as archive_mod
from backend.data_backup import kinds as kinds_mod
from backend.data_backup.archive import (
    ArchiveEntry,
    ArchiveError,
    ManifestUnreadable,
    build_archive,
    document_bytes,
    read_archive,
)
from backend.data_backup.kinds import validate_document

PERSON = {"owner": "alice", "dob": "1975-06-01", "viewers": []}


def _good() -> bytes:
    entry = ArchiveEntry(owner="alice", rel="account/person.json", data=document_bytes(PERSON))
    return build_archive([entry], owners=["alice"], not_included=[], problems=[])


def _zip(files: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def _manifest(files: dict[str, bytes], **overrides) -> bytes:
    manifest = {
        "format": "allotmint-backup",
        "schema_version": 1,
        "created_at": "2026-12-01T10:00:00Z",
        "owners": ["alice"],
        "files": [
            {
                "path": path,
                "owner": "alice",
                "kind": "document",
                "sha256": hashlib.sha256(data).hexdigest(),
                "bytes": len(data),
            }
            for path, data in files.items()
        ],
        **overrides,
    }
    return json.dumps(manifest).encode()


def _problems(blob: bytes) -> list[str]:
    with pytest.raises(ArchiveError) as caught:
        read_archive(blob)
    return caught.value.problems


def test_a_built_archive_reads_back_with_its_documents():
    parsed = read_archive(_good())

    assert parsed.manifest.owners == ["alice"]
    assert parsed.documents == {"alice": {"account/person.json": PERSON}}
    assert len(parsed.sha256) == 64


def test_an_owner_listed_with_nothing_in_the_backup_is_refused():
    """Restoring such an owner would remove all their data, so the archive is not usable."""
    entry = ArchiveEntry(owner="alice", rel="account/person.json", data=document_bytes(PERSON))
    blob = build_archive([entry], owners=["alice", "bob"], not_included=[], problems=[])

    assert _problems(blob) == ["bob: this backup holds no documents for them"]


def test_an_owner_whose_documents_could_not_be_read_is_listed_as_unreadable():
    blob = build_archive(
        [],
        owners=["alice"],
        not_included=[],
        problems=[],
        unreadable=[ManifestUnreadable(owner="alice", path="plan_briefs.json")],
    )

    assert read_archive(blob).unreadable == {"alice": {"plan_briefs.json"}}


def test_an_unreadable_entry_must_name_a_listed_owner_and_a_document():
    blob = build_archive(
        [ArchiveEntry(owner="alice", rel="account/person.json", data=document_bytes(PERSON))],
        owners=["alice"],
        not_included=[],
        problems=[],
        unreadable=[
            ManifestUnreadable(owner="alice", path="account/person.json"),
            ManifestUnreadable(owner="alice", path="../escape.json"),
            ManifestUnreadable(owner="carol", path="plan_briefs.json"),
        ],
    )

    assert _problems(blob) == [
        "alice/account/person.json: listed both as backed up and as unreadable",
        "unreadable alice/../escape.json: not a document a backup uses",
        "unreadable carol/plan_briefs.json: not a document a backup uses",
    ]


def test_a_file_that_is_not_a_zip_is_refused():
    assert _problems(b"not a zip") == ["The file is not a zip archive"]


def test_an_archive_without_a_manifest_is_refused():
    assert "manifest.json is missing" in _problems(_zip({"owners/alice/account/person.json": b"{}"}))[0]


def test_a_newer_schema_version_is_refused():
    files = {"owners/alice/account/person.json": document_bytes(PERSON)}
    blob = _zip({"manifest.json": _manifest(files, schema_version=99), **files})

    assert "schema version 99" in _problems(blob)[0]


def test_files_the_manifest_does_not_list_are_refused():
    files = {"owners/alice/account/person.json": document_bytes(PERSON)}
    blob = _zip({"manifest.json": _manifest(files), **files, "owners/alice/account/extra.json": b"{}"})

    assert _problems(blob) == ["owners/alice/account/extra.json: not listed in the manifest"]


def test_a_path_outside_an_owner_folder_is_refused():
    files = {"owners/alice/../../evil.json": b"{}"}
    blob = _zip({"manifest.json": _manifest(files), **files})

    assert any("not a path a backup uses" in problem for problem in _problems(blob))


def test_an_archive_over_the_size_limit_is_refused(monkeypatch):
    monkeypatch.setattr(archive_mod, "MAX_ARCHIVE_BYTES", 10)

    assert "larger than" in _problems(_good())[0]


def _entry(path: str, data: bytes, owner: str = "alice", kind: str = "document") -> dict:
    return {"path": path, "owner": owner, "kind": kind, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def _with(entries: list[dict], files: dict[str, bytes]) -> bytes:
    """A valid backup of alice's person.json, plus extra manifest ``entries`` and zip ``files``."""
    good = {"owners/alice/account/person.json": document_bytes(PERSON)}
    manifest = json.loads(_manifest(good))
    manifest["files"].extend(entries)
    return _zip({"manifest.json": json.dumps(manifest).encode(), **good, **files})


BRIEFS = "owners/alice/plan_briefs.json"


@pytest.mark.parametrize(
    ("entries", "files", "problem"),
    [
        ([_entry(BRIEFS, b"{}")], {}, f"{BRIEFS}: listed in the manifest but missing"),
        (
            [_entry("owners/bob/plan_briefs.json", b"{}", owner="bob")],
            {"owners/bob/plan_briefs.json": b"{}"},
            "owners/bob/plan_briefs.json: owner 'bob' is not listed in the manifest",
        ),
        (
            [_entry("owners/alice/csv/isa.csv", b"a")],
            {"owners/alice/csv/isa.csv": b"a"},
            "owners/alice/csv/isa.csv: kind 'document' does not match its folder",
        ),
        (
            [_entry("owners/alice/notes.txt", b"{}")],
            {"owners/alice/notes.txt": b"{}"},
            "owners/alice/notes.txt: documents must be .json files",
        ),
        ([_entry(BRIEFS, b"{bad")], {BRIEFS: b"{bad"}, f"{BRIEFS}: not valid JSON"),
    ],
)
def test_each_listed_file_is_checked(entries, files, problem):
    assert _problems(_with(entries, files)) == [problem]


def test_a_manifest_missing_a_field_is_refused():
    manifest = {"format": "allotmint-backup", "schema_version": 1, "created_at": "2026-12-01T10:00:00Z", "files": []}

    assert _problems(_zip({"manifest.json": json.dumps(manifest).encode()})) == [
        "manifest.json: owners is missing or not valid"
    ]


def test_a_file_named_twice_in_the_zip_is_refused():
    buffer = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # zipfile warns about the duplicate it is asked to write
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("owners/alice/account/person.json", b"{}")
            archive.writestr("owners/alice/account/person.json", b"{}")

    assert _problems(buffer.getvalue()) == ["owners/alice/account/person.json: appears twice"]


@pytest.mark.parametrize(
    ("limit", "value", "problem"),
    [
        ("MAX_ENTRIES", 1, "The archive holds more than 1 files"),
        ("MAX_TOTAL_BYTES", 1, "The archive expands to more than the size a backup can be"),
    ],
)
def test_an_archive_past_the_entry_limits_is_refused(monkeypatch, limit, value, problem):
    monkeypatch.setattr(archive_mod, limit, value)

    assert _problems(_good()) == [problem]


@pytest.mark.parametrize(
    ("rel", "document", "reason"),
    [
        ("account/isa_transactions.json", {"owner": "bob", "transactions": []}, "owner is 'bob'"),
        ("account/isa_transactions.json", {"transactions": [{"units": "many"}]}, "transaction 1: units"),
        (
            "account/isa_transactions.json",
            {"transactions": [{"owner": "bob", "date": "2026-01-01", "type": "DEPOSIT"}]},
            "transaction 1: owner is 'bob'",
        ),
        ("account/person.json", {"owner": "bob"}, "owner is 'bob'"),
        ("account/person.json", {"owner": "alice", "viewers": "everyone"}, "viewers is missing or not valid"),
        ("account/settings.json", {"pension_forecast": {"retirement_age": 500}}, "pension_forecast: retirement_age"),
        ("account/approvals.json", {"approvals": [{"approved_on": "2026-01-01"}]}, "needs a ticker"),
        ("account/approvals.json", {"owner": "bob", "approvals": []}, "owner is 'bob'"),
        ("investment_plan.json", {"owner": "alice"}, "is not a valid investment plan"),
        ("secrets.json", {}, "not something a backup holds"),
        ("retirement_readiness.json", [], "expected a JSON object"),
        ("retirement_readiness.json", {"runs": "x"}, "runs must be a list of objects"),
        ("decision_journal.json", [], "expected a JSON object"),
        ("account/settings.json", [], "expected a JSON object"),
        ("account/settings.json", {"owner": "bob"}, "owner is 'bob'"),
        ("account/settings.json", {"allocation_policy": "x"}, "allocation_policy must be an object"),
        ("account/settings.json", {"allocation_policy": {"targets": "x"}}, "allocation_policy: is not a valid"),
        ("account/settings.json", {"hold_days_min": -1}, "is not a valid settings document"),
        ("account/person.json", [], "expected a JSON object"),
        ("account/isa_transactions.json", [], "expected a JSON object"),
        ("account/isa_transactions.json", {"transactions": "x"}, "transactions must be a list"),
        ("account/isa_transactions.json", {"transactions": ["x"]}, "transaction 1 is not an object"),
        ("account/approvals.json", {"approvals": "x"}, "expected a list of approvals"),
        ("account/approvals.json", {"approvals": [{"ticker": "VWRL.L"}]}, "approvals entry 1 needs approved_on"),
        ("account/approvals.json", [{"ticker": "VWRL.L", "approved_on": "2026-01-01"}], "expected a JSON object"),
        (
            "account/approval_requests.json",
            {"requests": [{"ticker": "VWRL.L", "requested_on": ""}]},
            "requests entry 1 needs requested_on as a date",
        ),
        (
            "account/approval_requests.json",
            {"requests": [{"ticker": "VWRL.L", "date": "2026-01-01"}]},
            "requests entry 1 needs requested_on as a date",
        ),
        ("account/notes.json", [], "expected a JSON object"),
        ("account/isa.json", [], "expected a JSON object"),
        ("account/../isa.json", {}, "not a file name an owner folder uses"),
    ],
)
def test_documents_that_would_not_load_are_refused(rel, document, reason):
    problem = validate_document("alice", rel, document)

    assert problem is not None and reason in problem


def test_problem_texts_never_carry_exception_detail():
    """Problems are shown to the user, so they name fields, never an exception's message."""
    problem = validate_document("alice", "pension_snapshot.json", {"year": "soon"})

    assert problem == "year is missing or not valid"
    assert _problems(_zip({"manifest.json": b"{not json"})) == ["manifest.json is not valid JSON"]


def test_an_owner_named_in_a_different_case_is_the_same_owner():
    assert validate_document("alice", "account/isa.json", {"owner": "Alice", "holdings": []}) is None


def test_a_local_shared_document_is_read_as_utf8(tmp_path):
    path = tmp_path / "snapshots.json"
    path.write_bytes(json.dumps({"alice": {"note": "café"}}, ensure_ascii=False).encode("utf-8"))

    assert kinds_mod._load_existing(FileJSONStorage(path)) == {"alice": {"note": "café"}}


def test_an_approval_dated_under_date_reads_as_the_loader_reads_it():
    document = {"approvals": [{"ticker": "VWRL.L", "approved_on": None, "date": "2026-01-01"}]}

    assert validate_document("alice", "account/approvals.json", document) is None


def _understate_size(blob: bytes, name: str, size: int) -> bytes:
    """``blob`` with ``name``'s uncompressed size in its local and central headers set to ``size``."""
    raw = bytearray(blob)
    encoded = name.encode()
    # (signature, offset of the name-length field, offset of the name, offset of the uncompressed size)
    for signature, length_at, name_at, size_at in ((b"PK\x03\x04", 26, 30, 22), (b"PK\x01\x02", 28, 46, 24)):
        start = raw.find(signature)
        while start != -1:
            length = struct.unpack_from("<H", raw, start + length_at)[0]
            if raw[start + name_at : start + name_at + length] == encoded:
                struct.pack_into("<I", raw, start + size_at, size)
            start = raw.find(signature, start + 4)
    return bytes(raw)


def test_an_entry_hiding_a_large_expansion_is_refused_without_inflating_it():
    """A small entry whose header claims 2 bytes but inflates to 64 MB is never inflated in full."""
    briefs = "owners/alice/plan_briefs.json"
    files = {"owners/alice/account/person.json": document_bytes(PERSON), briefs: b"{}"}
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("owners/alice/account/person.json", files["owners/alice/account/person.json"])
        with archive.open(briefs, "w") as stream:
            stream.write(b"{")
            for _ in range(64):
                stream.write(b" " * (1024 * 1024))
            stream.write(b"}")
    patched = io.BytesIO(_understate_size(buffer.getvalue(), briefs, 2))
    with zipfile.ZipFile(patched, "a") as archive:
        archive.writestr("manifest.json", _manifest(files))
    blob = patched.getvalue()

    tracemalloc.start()
    try:
        problems = _problems(blob)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    assert len(blob) < 1024 * 1024
    assert problems == [f"{briefs}: damaged; the file cannot be read"]
    assert peak < 8 * 1024 * 1024, f"inflated {peak // (1024 * 1024)} MB"
