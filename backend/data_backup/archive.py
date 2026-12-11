"""The backup archive: a zip of stored JSON documents with a manifest (#12101).

Layout::

    manifest.json
    owners/<owner>/account/<file>.json      every JSON document in the owner's folder
    owners/<owner>/<kind>.json              the owner's plan, journal, schedule, ...
    owners/<owner>/csv/<name>.csv           spreadsheet copies, for reading only

The manifest names the format and schema version and lists every other file
with its SHA-256 and size. Reading an archive checks all of that before any
document is looked at, and collects every problem rather than stopping at the
first, so one upload reports everything that is wrong with it.
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import zipfile
import zlib
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Final, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from backend.data_backup.problems import model_problem

FORMAT: Final = "allotmint-backup"
SCHEMA_VERSION = 1
SUPPORTED_SCHEMA_VERSIONS = frozenset({1})
MANIFEST_NAME = "manifest.json"
OWNERS_DIR = "owners"

#: Upload cap. On AWS the HTTP API passes a zip upload to Lambda base64-encoded, and a Lambda
#: request may be at most 6 MB, so 4 MB (about 5.4 MB once encoded, plus multipart headers) fits.
MAX_ARCHIVE_BYTES = 4 * 1024 * 1024
MAX_ENTRIES = 5000
MAX_ENTRY_BYTES = 32 * 1024 * 1024
MAX_TOTAL_BYTES = 256 * 1024 * 1024

FileKind = Literal["document", "csv_copy"]

# Same owner-id shape as investment plans and the decision journal.
OWNER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$")
_PATH_RE = re.compile(r"^owners/(?P<owner>[^/]+)/(?P<rel>(?:account/|csv/)?[A-Za-z0-9][A-Za-z0-9._ -]{0,127})$")
_DOCUMENT_REL_RE = re.compile(r"^(?:account/)?[A-Za-z0-9][A-Za-z0-9._ -]{0,127}\.json$")


class ArchiveError(ValueError):
    """The upload is not a usable backup; ``problems`` lists every reason found."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("; ".join(problems))
        self.problems = problems


class ManifestFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str
    owner: str
    kind: FileKind
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    bytes: int = Field(ge=0)


class NotIncluded(BaseModel):
    model_config = ConfigDict(extra="forbid")

    what: str
    reason: str


class ManifestUnreadable(BaseModel):
    """A document the export could not read: a restore keeps the owner's current copy of it."""

    model_config = ConfigDict(extra="forbid")

    owner: str
    path: str


class Manifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    format: Literal["allotmint-backup"]
    schema_version: int
    created_at: datetime
    owners: list[str]
    files: list[ManifestFile]
    not_included: list[NotIncluded] = Field(default_factory=list)
    #: Documents that did not pass the restore checks when exported.
    problems: list[str] = Field(default_factory=list)
    #: Documents the export could not read, so they are not in the archive.
    unreadable: list[ManifestUnreadable] = Field(default_factory=list)


@dataclass(frozen=True)
class ArchiveEntry:
    """One file to put in an archive, at ``owners/<owner>/<rel>``."""

    owner: str
    rel: str
    data: bytes
    kind: FileKind = "document"

    @property
    def path(self) -> str:
        return f"{OWNERS_DIR}/{self.owner}/{self.rel}"


@dataclass
class ParsedArchive:
    """A checked archive: its manifest and every owner's documents, parsed."""

    manifest: Manifest
    sha256: str
    #: owner -> archive-relative path (``account/person.json``) -> document.
    documents: dict[str, dict[str, Any]] = field(default_factory=dict)
    #: owner -> archive-relative paths the export could not read.
    unreadable: dict[str, set[str]] = field(default_factory=dict)


def document_bytes(document: Any) -> bytes:
    """A document as the archive stores it: indented, keys in their stored order."""
    return (json.dumps(document, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def build_archive(
    entries: list[ArchiveEntry],
    *,
    owners: list[str],
    not_included: list[NotIncluded],
    problems: list[str],
    unreadable: Optional[list[ManifestUnreadable]] = None,
    created_at: Optional[datetime] = None,
) -> bytes:
    """Zip ``entries`` with a manifest listing each one's checksum."""
    manifest = Manifest(
        format=FORMAT,
        schema_version=SCHEMA_VERSION,
        created_at=created_at or datetime.now(timezone.utc),
        owners=sorted(owners),
        files=[
            ManifestFile(
                path=entry.path,
                owner=entry.owner,
                kind=entry.kind,
                sha256=hashlib.sha256(entry.data).hexdigest(),
                bytes=len(entry.data),
            )
            for entry in entries
        ],
        not_included=not_included,
        problems=problems,
        unreadable=unreadable or [],
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(MANIFEST_NAME, manifest.model_dump_json(indent=2) + "\n")
        for entry in entries:
            archive.writestr(entry.path, entry.data)
    return buffer.getvalue()


def read_archive(blob: bytes) -> ParsedArchive:
    """Check ``blob`` is a complete, unaltered backup and parse its documents.

    Raises :class:`ArchiveError` listing every problem. The documents are only
    parsed as JSON here; checking them against the app's models is
    :mod:`backend.data_backup.kinds`' job.
    """
    if len(blob) > MAX_ARCHIVE_BYTES:
        raise ArchiveError([f"The file is larger than {MAX_ARCHIVE_BYTES // (1024 * 1024)} MB"])
    try:
        archive = zipfile.ZipFile(io.BytesIO(blob))
    except zipfile.BadZipFile as exc:
        raise ArchiveError(["The file is not a zip archive"]) from exc
    with archive:
        infos = _checked_infos(archive)
        manifest = _read_manifest(archive, infos)
        contents = _read_listed_files(archive, infos, manifest)  # paths first, so owner checks see real ones
        _check_owners(manifest)
    unreadable: dict[str, set[str]] = {owner: set() for owner in manifest.owners}
    for item in manifest.unreadable:
        unreadable[item.owner].add(item.path)
    return ParsedArchive(
        manifest=manifest,
        sha256=hashlib.sha256(blob).hexdigest(),
        documents=_parse_documents(manifest, contents),
        unreadable=unreadable,
    )


def _check_owners(manifest: Manifest) -> None:
    """Every listed owner is a valid id with something in the backup.

    A restore replaces each chosen owner with what the backup holds, so an owner
    listed with nothing would have all their data removed: refuse such an archive.
    """
    owners = set(manifest.owners)
    problems = [f"{owner!r} is not a valid owner id" for owner in sorted(owners) if not OWNER_RE.match(owner)]
    documents = {(entry.owner, entry.path.split("/", 2)[-1]) for entry in manifest.files if entry.kind == "document"}
    for item in manifest.unreadable:
        if item.owner not in owners or not _DOCUMENT_REL_RE.match(item.path) or ".." in item.path:
            problems.append(f"unreadable {item.owner}/{item.path}: not a document a backup uses")
        elif (item.owner, item.path) in documents:
            problems.append(f"{item.owner}/{item.path}: listed both as backed up and as unreadable")
    held = {owner for owner, _ in documents} | {item.owner for item in manifest.unreadable}
    problems.extend(f"{owner}: this backup holds no documents for them" for owner in sorted(owners - held))
    if problems:
        raise ArchiveError(problems)


def _checked_infos(archive: zipfile.ZipFile) -> dict[str, zipfile.ZipInfo]:
    """The archive's entries by name, refusing oversized or oddly named ones."""
    infos = [info for info in archive.infolist() if not info.is_dir()]
    if len(infos) > MAX_ENTRIES:
        raise ArchiveError([f"The archive holds more than {MAX_ENTRIES} files"])
    if sum(info.file_size for info in infos) > MAX_TOTAL_BYTES:
        raise ArchiveError(["The archive expands to more than the size a backup can be"])
    problems = [f"{info.filename}: too large" for info in infos if info.file_size > MAX_ENTRY_BYTES]
    by_name: dict[str, zipfile.ZipInfo] = {}
    for info in infos:
        if info.filename in by_name:
            problems.append(f"{info.filename}: appears twice")
        by_name[info.filename] = info
    if problems:
        raise ArchiveError(problems)
    return by_name


# What zipfile raises for a damaged, encrypted or unsupported entry.
_DAMAGED_ENTRY = (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, RuntimeError)


def _read_entry(archive: zipfile.ZipFile, info: zipfile.ZipInfo) -> Optional[bytes]:
    """The entry's bytes, or ``None`` when it is damaged or not the size its header says.

    ``ZipFile.read`` inflates a whole entry in one step before cutting it to
    the declared size, so a small entry whose header understates its size
    could expand to gigabytes in memory. Reading at most ``file_size + 1``
    bytes holds each entry to its declared size, which :func:`_checked_infos`
    limits to ``MAX_ENTRY_BYTES`` each and ``MAX_TOTAL_BYTES`` in all; an
    entry that inflates further then fails its CRC check here.
    """
    try:
        with archive.open(info) as stream:
            data = stream.read(info.file_size + 1)
    except _DAMAGED_ENTRY:
        return None
    return data if len(data) == info.file_size else None


def _read_manifest(archive: zipfile.ZipFile, infos: dict[str, zipfile.ZipInfo]) -> Manifest:
    if MANIFEST_NAME not in infos:
        raise ArchiveError(["manifest.json is missing: this is not an AllotMint backup"])
    data = _read_entry(archive, infos[MANIFEST_NAME])
    if data is None:
        raise ArchiveError(["manifest.json is damaged"])
    try:
        raw = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ArchiveError(["manifest.json is not valid JSON"]) from exc
    if isinstance(raw, dict) and raw.get("format") == FORMAT:
        version = raw.get("schema_version")
        if version not in SUPPORTED_SCHEMA_VERSIONS:
            raise ArchiveError([f"Backup schema version {version!r} is not supported by this version of the app"])
    if problem := model_problem(Manifest, raw):
        raise ArchiveError([f"manifest.json: {problem}"])
    return Manifest.model_validate(raw)


def _read_listed_files(
    archive: zipfile.ZipFile, infos: dict[str, zipfile.ZipInfo], manifest: Manifest
) -> dict[str, bytes]:
    """Every file the manifest lists, checked against its checksum and size."""
    problems: list[str] = []
    listed = {entry.path for entry in manifest.files}
    problems.extend(f"{name}: not listed in the manifest" for name in sorted(set(infos) - listed - {MANIFEST_NAME}))
    owners = set(manifest.owners)
    contents: dict[str, bytes] = {}
    for entry in manifest.files:
        problems.extend(_path_problems(entry, owners))
        info = infos.get(entry.path)
        if info is None:
            problems.append(f"{entry.path}: listed in the manifest but missing")
            continue
        data = _read_entry(archive, info)
        if data is None:
            problems.append(f"{entry.path}: damaged; the file cannot be read")
            continue
        if len(data) != entry.bytes or hashlib.sha256(data).hexdigest() != entry.sha256:
            problems.append(f"{entry.path}: checksum does not match; the file was changed or damaged")
            continue
        contents[entry.path] = data
    if problems:
        raise ArchiveError(problems)
    return contents


def _path_problems(entry: ManifestFile, owners: set[str]) -> list[str]:
    match = _PATH_RE.match(entry.path)
    if not match or match["owner"] != entry.owner or ".." in entry.path:
        return [f"{entry.path}: not a path a backup uses"]
    problems = []
    if entry.owner not in owners:  # each listed owner's id is checked by _check_owners
        problems.append(f"{entry.path}: owner {entry.owner!r} is not listed in the manifest")
    is_csv = match["rel"].startswith("csv/")
    if is_csv != (entry.kind == "csv_copy"):
        problems.append(f"{entry.path}: kind {entry.kind!r} does not match its folder")
    elif not is_csv and not match["rel"].endswith(".json"):
        problems.append(f"{entry.path}: documents must be .json files")
    return problems


def _parse_documents(manifest: Manifest, contents: dict[str, bytes]) -> dict[str, dict[str, Any]]:
    problems: list[str] = []
    documents: dict[str, dict[str, Any]] = {owner: {} for owner in manifest.owners}
    for entry in manifest.files:
        if entry.kind != "document":
            continue
        try:
            document = json.loads(contents[entry.path].decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            problems.append(f"{entry.path}: not valid JSON")
            continue
        rel = entry.path[len(f"{OWNERS_DIR}/{entry.owner}/") :]
        documents[entry.owner][rel] = document
    if problems:
        raise ArchiveError(problems)
    return documents


__all__ = [
    "FORMAT",
    "SCHEMA_VERSION",
    "MAX_ARCHIVE_BYTES",
    "OWNER_RE",
    "ArchiveEntry",
    "ArchiveError",
    "Manifest",
    "ManifestUnreadable",
    "NotIncluded",
    "ParsedArchive",
    "build_archive",
    "document_bytes",
    "read_archive",
]
