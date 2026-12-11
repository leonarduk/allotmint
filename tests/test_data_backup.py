"""Download all data and restore it (#12101): round trip, all-or-nothing restore, owner scoping.

Synthetic owners and figures only; every deployment lives in ``tmp_path``.
"""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path
from typing import Any, Callable

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import backend.auth as auth_module
import backend.data_backup.service as backup_service
import backend.routes.data_backup as backup_routes
from backend.app import create_app
from backend.auth import get_current_user, get_owner_check_identity
from backend.common.data_providers import ProviderUnavailable
from backend.config import config
from tests.backend.plan_brief.conftest import PLAN_DATA

ALICE = "alice"
BOB = "bob"
ALICE_EMAIL = "alice@example.com"
BOB_EMAIL = "bob@example.com"
FORECAST = {"owner": ALICE, "death_age": 90}


def _write(path: Path, document: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _cash_account(owner: str, account_type: str, pounds: float) -> dict[str, Any]:
    return {
        "owner": owner,
        "account_type": account_type,
        "currency": "GBP",
        "last_updated": "2026-12-01",
        "holdings": [{"ticker": "CASH.GBP", "units": pounds, "cost_basis_gbp": pounds}],
    }


def _seed_owner(root: Path, owner: str, email: str, pounds: float) -> None:
    """One owner with every kind of object a backup holds."""
    folder = root / "accounts" / owner
    _write(folder / "person.json", {"owner": owner, "dob": "1975-06-01", "email": email, "viewers": []})
    _write(folder / "isa.json", _cash_account(owner, "ISA", pounds))
    _write(folder / "sipp.json", _cash_account(owner, "SIPP", pounds * 4))
    _write(
        folder / "isa_transactions.json",
        {
            "owner": owner,
            "account_type": "ISA",
            "transactions": [{"date": "2026-01-05", "type": "DEPOSIT", "amount_minor": int(pounds * 100)}],
        },
    )
    _write(
        folder / "settings.json",
        {
            "hold_days_min": 30,
            "pension_forecast": {"retirement_age": 60, "monthly_spending": 2000, "death_age": 90},
            "allocation_policy": {"targets": {"equity": 60, "bond": 40}, "tolerance_pct": 5},
        },
    )
    _write(folder / "approvals.json", {"approvals": [{"ticker": "VWRL.L", "approved_on": "2026-11-02"}]})
    _write(root / "plans" / f"{owner}.json", {**PLAN_DATA, "owner": owner})
    _write(root / "decision_journal" / f"{owner}.json", {"owner": owner, "entries": []})
    _write(
        root / "contribution_schedules" / f"{owner}.json",
        {
            "owner": owner,
            "contributions": [
                {
                    "account": "isa",
                    "amount_minor": 50000,
                    "source": "isa_subscription",
                    "expected_day": 5,
                    "start_date": "2026-04-06",
                }
            ],
        },
    )
    _write(root / "retirement_readiness" / f"{owner}.json", {"runs": [{"run_date": "2026-11-01", "score": 72}]})
    _write(root / "plan_briefs" / f"{owner}.json", {"owner": owner, "briefs": [{"id": "b1", "as_of": "2026-11-01"}]})


def _sign_in_as(app: FastAPI, identity: str) -> None:
    """Make every request ``identity``.

    Some tests reload ``backend.auth``. The app's sign-in check then reads the
    reloaded ``get_current_user`` when the app is built, while routes imported
    earlier (and this module) still hold the original functions: override both.
    """
    for dependency in {
        get_current_user,
        get_owner_check_identity,
        auth_module.get_current_user,
        auth_module.get_owner_check_identity,
    }:
        app.dependency_overrides[dependency] = lambda: identity


class Deployment:
    """One app over its own data root; ``client`` is rebuilt per call so config changes apply."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.root = root
        self.monkeypatch = monkeypatch
        (root / "accounts").mkdir(parents=True, exist_ok=True)

    @property
    def snapshots(self) -> Path:
        return self.root / "pension_snapshots.json"

    def client(self, identity: str | None = None) -> TestClient:
        self.monkeypatch.setattr(config, "accounts_root", self.root / "accounts")
        # create_app reloads the config, so the data root goes in through the environment.
        self.monkeypatch.setenv("DATA_ROOT", str(self.root))
        # ``file://<path>``, the form get_storage resolves on Windows too.
        self.monkeypatch.setenv("PENSION_SNAPSHOTS_URI", f"file://{self.snapshots}")
        self.monkeypatch.setattr(config, "disable_auth", identity is None)
        app = create_app()
        if identity is not None:
            _sign_in_as(app, identity)
        return TestClient(app)

    def files(self) -> dict[str, str]:
        """Every file under the data root, by relative path."""
        return {
            path.relative_to(self.root).as_posix(): path.read_text(encoding="utf-8")
            for path in sorted(self.root.rglob("*"))
            if path.is_file()
        }


@pytest.fixture
def deployment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[str], Deployment]:
    for name in ("PLANS_URI", "DECISION_JOURNAL_URI", "CONTRIBUTION_SCHEDULES_URI", "PLAN_BRIEFS_URI"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("RETIREMENT_READINESS_URI", raising=False)
    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    return lambda name: Deployment(tmp_path / name, monkeypatch)


@pytest.fixture
def source(deployment: Callable[[str], Deployment]) -> Deployment:
    src = deployment("source")
    _seed_owner(src.root, ALICE, ALICE_EMAIL, 12_000)
    _seed_owner(src.root, BOB, BOB_EMAIL, 3_000)
    _write(
        src.snapshots,
        {
            ALICE: {"year": 2026, "start_of_year_pot_gbp": 70000, "last_pot_gbp": 80000, "last_as_of": "2026-11-30"},
            BOB: {"year": 2026, "start_of_year_pot_gbp": 9000, "last_pot_gbp": 12000, "last_as_of": "2026-11-30"},
        },
    )
    return src


def _export(client: TestClient, **params: Any) -> bytes:
    response = client.get("/data-backup/export", params=params)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    return response.content


def _upload(blob: bytes) -> dict[str, Any]:
    return {"file": ("backup.zip", blob, "application/zip")}


def _preview(client: TestClient, blob: bytes):
    return client.post("/data-backup/preview", files=_upload(blob))


def _restore(client: TestClient, blob: bytes, owners: list[str], sha256: str, confirm: bool = True):
    data = {"owners": owners, "archive_sha256": sha256, "confirm": "true" if confirm else "false"}
    return client.post("/data-backup/restore", files=_upload(blob), data=data)


def _documents(blob: bytes) -> dict[str, Any]:
    """The archive's documents, parsed, by path (the manifest and CSV copies left out)."""
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        return {
            name: json.loads(archive.read(name))
            for name in archive.namelist()
            if name.endswith(".json") and name != "manifest.json"
        }


def _manifest(blob: bytes) -> dict[str, Any]:
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        return json.loads(archive.read("manifest.json"))


def _rebuild(blob: bytes, change: Callable[[dict[str, bytes]], None]) -> bytes:
    """``blob`` with its files changed by ``change`` and the manifest's checksums recomputed."""
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    change(files)
    manifest = json.loads(files.pop("manifest.json"))
    for entry in manifest["files"]:
        data = files[entry["path"]]
        entry["sha256"], entry["bytes"] = hashlib.sha256(data).hexdigest(), len(data)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        for name, data in files.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def _dashboard(client: TestClient, owner: str) -> dict[str, Any]:
    body = client.get(f"/portfolio/{owner}").json()
    return {
        "total": body["total_value_estimate_gbp"],
        "accounts": sorted((a["account_type"], a["value_estimate_gbp"]) for a in body["accounts"]),
    }


# --- round trip -------------------------------------------------------------------


def test_round_trip_into_an_empty_deployment_keeps_totals_and_forecast(source, deployment):
    before = source.client()
    dashboard = {owner: _dashboard(before, owner) for owner in (ALICE, BOB)}
    forecast = before.get("/pension/forecast", params=FORECAST).json()
    settings = before.get("/pension/settings", params={"owner": ALICE}).json()
    blob = _export(before)
    assert dashboard[ALICE]["total"] == 60_000

    target = deployment("target")
    after = target.client()
    preview = _preview(after, blob)
    assert preview.status_code == 200, preview.text
    owners = {entry["owner"]: entry for entry in preview.json()["owners"]}
    assert set(owners) == {ALICE, BOB}
    assert all(entry["restorable"] and entry["new_owner"] for entry in owners.values())
    assert {change["change"] for change in owners[ALICE]["changes"]} == {"added"}
    assert target.files() == {}, "a preview never writes"

    restored = _restore(after, blob, [ALICE, BOB], preview.json()["archive_sha256"])
    assert restored.status_code == 200, restored.text

    assert {owner: _dashboard(after, owner) for owner in (ALICE, BOB)} == dashboard
    assert after.get("/pension/forecast", params=FORECAST).json() == forecast
    assert after.get("/pension/settings", params={"owner": ALICE}).json() == settings
    assert _documents(_export(after)) == _documents(blob)


def test_export_lists_every_object_with_checksums_and_csv_copies(source):
    blob = _export(source.client())
    manifest = _manifest(blob)
    paths = {entry["path"] for entry in manifest["files"]}

    assert manifest["format"] == "allotmint-backup" and manifest["schema_version"] == 1
    assert manifest["owners"] == [ALICE, BOB]
    assert manifest["problems"] == []
    for rel in (
        "account/person.json",
        "account/isa.json",
        "account/isa_transactions.json",
        "account/settings.json",
        "account/approvals.json",
        "investment_plan.json",
        "decision_journal.json",
        "contribution_schedule.json",
        "retirement_readiness.json",
        "plan_briefs.json",
        "pension_snapshot.json",
        "csv/isa_transactions.csv",
        "csv/isa_holdings.csv",
    ):
        assert f"owners/{ALICE}/{rel}" in paths
    assert all(len(entry["sha256"]) == 64 for entry in manifest["files"])
    assert {item["what"].split(" ")[0] for item in manifest["not_included"]} >= {"Moneyhub"}


def test_export_never_includes_secrets(source):
    tokens = source.root / "accounts" / ALICE / "moneyhub_tokens.txt"
    tokens.write_text("refresh-token-value", encoding="utf-8")

    blob = _export(source.client())

    assert b"refresh-token-value" not in blob
    assert all(not name.endswith(".txt") for name in zipfile.ZipFile(io.BytesIO(blob)).namelist())


def test_restore_replaces_an_owner_and_leaves_the_others_alone(source, deployment):
    blob = _export(source.client(), owner=ALICE)
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    _seed_owner(target.root, BOB, BOB_EMAIL, 700)
    _write(target.root / "accounts" / ALICE / "extra.json", _cash_account(ALICE, "GIA", 1))
    bob_before = {path: text for path, text in target.files().items() if f"/{BOB}" in path or BOB in path}
    client = target.client()

    preview = _preview(client, blob).json()
    changes = {c["path"]: c["change"] for c in preview["owners"][0]["changes"]}
    assert changes["account/isa.json"] == "changed"
    assert changes["account/extra.json"] == "removed"
    assert changes["account/person.json"] == "unchanged"

    response = _restore(client, blob, [ALICE], preview["archive_sha256"])
    assert response.status_code == 200, response.text
    assert not (target.root / "accounts" / ALICE / "extra.json").exists()
    assert _dashboard(client, ALICE)["total"] == 60_000
    assert {path: text for path, text in target.files().items() if f"/{BOB}" in path or BOB in path} == bob_before


# --- nothing is written unless the whole archive is good and confirmed ---------------


def test_an_archive_with_an_invalid_document_writes_nothing(source, deployment):
    def break_settings(files: dict[str, bytes]) -> None:
        path = f"owners/{BOB}/account/settings.json"
        settings = json.loads(files[path])
        settings["pension_forecast"]["retirement_age"] = 500
        files[path] = json.dumps(settings).encode()

    blob = _rebuild(_export(source.client()), break_settings)
    target = deployment("target")
    client = target.client()

    preview = _preview(client, blob)
    restore = _restore(client, blob, [ALICE, BOB], "0" * 64)

    for response in (preview, restore):
        assert response.status_code == 422
        assert any("bob/account/settings.json" in problem for problem in response.json()["problems"])
    assert target.files() == {}


def test_a_changed_file_fails_its_checksum_and_writes_nothing(source, deployment):
    blob = _export(source.client())
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    files[f"owners/{ALICE}/account/isa.json"] = files[f"owners/{ALICE}/account/isa.json"].replace(b"12000", b"99000")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    target = deployment("target")

    response = _preview(target.client(), buffer.getvalue())

    assert response.status_code == 422
    assert any("checksum" in problem for problem in response.json()["problems"])
    assert target.files() == {}


def test_restore_needs_confirmation_and_the_previewed_archive(source, deployment):
    blob = _export(source.client())
    target = deployment("target")
    client = target.client()
    sha256 = _preview(client, blob).json()["archive_sha256"]

    assert _restore(client, blob, [ALICE], sha256, confirm=False).status_code == 400
    assert _restore(client, blob, [ALICE], "f" * 64).status_code == 409
    assert target.files() == {}


def test_a_failed_write_puts_every_owner_back(source, deployment, monkeypatch):
    blob = _export(source.client())
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    _seed_owner(target.root, BOB, BOB_EMAIL, 700)
    _write(target.snapshots, {})
    before = target.files()
    real_write = backup_service.write_document
    failures = []

    def fail_on_bob(stores, owner, rel, document):
        """Fail bob's ISA once, after alice has been written in full; putting it back works."""
        if owner == BOB and rel == "account/isa.json" and not failures:
            failures.append(rel)
            raise OSError("disk full")
        real_write(stores, owner, rel, document)

    monkeypatch.setattr(backup_service, "write_document", fail_on_bob)
    client = target.client()
    sha256 = _preview(client, blob).json()["archive_sha256"]

    response = _restore(client, blob, [ALICE, BOB], sha256)

    assert response.status_code == 500
    assert response.json() == {"detail": "The restore failed and every change was undone", "problems": []}
    after = target.files()
    assert after.keys() == before.keys()
    assert all(json.loads(after[path]) == json.loads(before[path]) for path in before)


def test_a_failed_restore_of_a_new_owner_leaves_nothing_behind(source, deployment, monkeypatch):
    blob = _export(source.client())
    target = deployment("target")
    before = target.files()
    real_write = backup_service.write_document

    def fail_isa(stores, owner, rel, document):
        if rel == "account/isa.json":
            raise OSError("disk full")
        real_write(stores, owner, rel, document)

    monkeypatch.setattr(backup_service, "write_document", fail_isa)
    client = target.client()
    sha256 = _preview(client, blob).json()["archive_sha256"]

    response = _restore(client, blob, [ALICE], sha256)

    assert response.status_code == 500
    assert response.json()["problems"] == []
    assert target.files() == before


def test_a_rollback_rewrites_person_json_first_and_removes_it_last(monkeypatch):
    """A rollback failing part-way must never leave an owner's documents without person.json."""
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(backup_service, "write_document", lambda stores, owner, rel, doc: calls.append(("write", rel)))
    monkeypatch.setattr(backup_service, "delete_document", lambda stores, owner, rel: calls.append(("delete", rel)))
    plan = backup_service._OwnerPlan(
        owner=ALICE,
        before={"account/isa.json": {"holdings": []}},
        desired={"account/person.json": {}, "account/isa.json": {"holdings": [{}]}, "plan_briefs.json": {}},
    )

    assert backup_service._put_back(None, plan) == []
    assert calls == [("write", "account/isa.json"), ("delete", "plan_briefs.json"), ("delete", "account/person.json")]


def test_a_deployment_with_no_writable_data_refuses_a_restore(source, deployment):
    blob = _export(source.client())
    target = deployment("target")
    (target.root / "accounts").rmdir()
    client = target.client()

    assert _preview(client, blob).status_code == 400
    assert _restore(client, blob, [ALICE], "0" * 64).status_code == 400
    assert target.files() == {}


def test_a_corrupt_local_document_is_reported_and_blocks_its_owners_restore(source, deployment):
    """A corrupt file is not "no document": a backup names it, and a restore will not overwrite it."""
    blob = _export(source.client())
    sha256 = hashlib.sha256(blob).hexdigest()
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    (target.root / "plan_briefs" / f"{ALICE}.json").write_text("{not json", encoding="utf-8")
    before = target.files()
    client = target.client()

    problems = client.get("/data-backup/summary").json()["problems"]
    assert any(p.startswith(f"{ALICE}/plan_briefs.json") for p in problems)
    assert _preview(client, blob).status_code == 409
    assert _restore(client, blob, [ALICE], sha256).status_code == 409
    assert target.files() == before


def test_a_document_the_export_could_not_read_is_kept_by_a_restore(source, deployment):
    """A backup missing a document because it could not be read must not remove the current copy."""
    (source.root / "plan_briefs" / f"{ALICE}.json").write_text("{not json", encoding="utf-8")
    blob = _export(source.client())
    assert _manifest(blob)["unreadable"] == [{"owner": ALICE, "path": "plan_briefs.json"}]
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    briefs = (target.root / "plan_briefs" / f"{ALICE}.json").read_text(encoding="utf-8")
    client = target.client()

    preview = _preview(client, blob).json()
    changes = {c["path"]: c["change"] for c in preview["owners"][0]["changes"]}
    restored = _restore(client, blob, [ALICE], preview["archive_sha256"])

    assert changes["plan_briefs.json"] == "kept_not_in_backup"
    assert restored.status_code == 200
    assert restored.json()["owners"][0]["kept_not_in_backup"] == ["plan_briefs.json"]
    assert (target.root / "plan_briefs" / f"{ALICE}.json").read_text(encoding="utf-8") == briefs


# --- owner access ----------------------------------------------------------------------


def test_an_export_holds_only_owners_the_user_can_see(source):
    client = source.client(identity=ALICE_EMAIL)

    blob = _export(client)

    assert _manifest(blob)["owners"] == [ALICE]
    assert all(f"/{BOB}/" not in name for name in zipfile.ZipFile(io.BytesIO(blob)).namelist())
    assert b"bob@example.com" not in blob
    assert [o["owner"] for o in client.get("/data-backup/summary").json()["owners"]] == [ALICE]
    assert client.get("/data-backup/export", params={"owner": BOB}).status_code == 403


def test_a_user_cannot_restore_an_owner_they_cannot_see(source, deployment):
    blob = _export(source.client())
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    _seed_owner(target.root, BOB, BOB_EMAIL, 700)
    before = target.files()
    client = target.client(identity=ALICE_EMAIL)

    preview = _preview(client, blob).json()
    owners = {entry["owner"]: entry for entry in preview["owners"]}
    assert owners[ALICE]["restorable"] is True
    assert owners[BOB] == {
        "owner": BOB,
        "restorable": False,
        "blocked": "not_allowed",
        "new_owner": False,
        "changes": [],
    }

    response = _restore(client, blob, [ALICE, BOB], preview["archive_sha256"])
    assert response.status_code == 403
    assert target.files() == before


def test_adding_an_owner_or_a_viewer_needs_an_admin(source, deployment):
    def add_viewer(files: dict[str, bytes]) -> None:
        path = f"owners/{ALICE}/account/person.json"
        person = json.loads(files[path])
        person["viewers"] = ["someone@example.com"]
        files[path] = json.dumps(person).encode()

    blob = _rebuild(_export(source.client()), add_viewer)
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    client = target.client(identity=ALICE_EMAIL)

    owners = {entry["owner"]: entry for entry in _preview(client, blob).json()["owners"]}

    assert owners[ALICE]["blocked"] == "needs_admin"
    assert owners[BOB]["blocked"] == "not_allowed", "a new owner reads the same as one the user cannot see"


def test_a_backup_without_person_json_cannot_remove_it_without_an_admin(source, deployment):
    """Restoring a backup that lacks person.json would remove who may see the owner: an admin's call."""
    person = f"owners/{ALICE}/account/person.json"

    def drop_person(files: dict[str, bytes]) -> None:
        del files[person]
        manifest = json.loads(files["manifest.json"])
        manifest["files"] = [entry for entry in manifest["files"] if entry["path"] != person]
        files["manifest.json"] = json.dumps(manifest).encode()

    blob = _rebuild(_export(source.client()), drop_person)
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    before = target.files()
    client = target.client(identity=ALICE_EMAIL)

    preview = _preview(client, blob).json()
    owners = {entry["owner"]: entry for entry in preview["owners"]}

    assert owners[ALICE]["blocked"] == "needs_admin"
    assert _restore(client, blob, [ALICE], preview["archive_sha256"]).status_code == 403
    assert target.files() == before


# --- edge cases ----------------------------------------------------------------------------


def test_documents_that_would_not_restore_are_reported_before_a_download(source):
    _write(source.root / "accounts" / ALICE / "settings.json", {"hold_days_min": -1})
    client = source.client()

    summary_problems = client.get("/data-backup/summary").json()["problems"]
    manifest_problems = _manifest(_export(client))["problems"]

    assert any(p.startswith(f"{ALICE}/account/settings.json: ") for p in summary_problems)
    assert any(p.startswith(f"{ALICE}/account/settings.json: ") for p in manifest_problems)


@pytest.mark.parametrize("error", [ValueError("bad row"), KeyError("date"), RecursionError()])
def test_a_ledger_that_cannot_be_copied_to_csv_is_still_backed_up(source, monkeypatch, error):
    """The CSV copies are only a reading aid, so no failure making one can stop a download."""

    def broken(rows):
        raise error

    monkeypatch.setattr(backup_service, "export_csv", broken)

    blob = _export(source.client())

    assert f"{ALICE}/account/isa_transactions.json: no CSV copy could be made" in _manifest(blob)["problems"]
    assert f"owners/{ALICE}/account/isa_transactions.json" in _documents(blob)


def test_holdings_csv_writes_blanks_and_nested_values_safely():
    text = backup_service._holdings_csv([{"ticker": "=X", "units": None, "meta": {"note": "a"}}])

    assert text.splitlines() == ["ticker,units,meta", '\'=X,,"{""note"": ""a""}"']


def test_an_empty_ledger_or_holdings_list_gets_no_spreadsheet_copy():
    documents = {"account/isa.json": {"holdings": []}, "account/isa_transactions.json": {"transactions": []}}

    assert backup_service._csv_copies(ALICE, documents) == ([], [])


def test_a_document_the_backup_does_not_hold_is_removed(source, deployment):
    (source.root / "retirement_readiness" / f"{ALICE}.json").unlink()
    blob = _export(source.client())
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    client = target.client()
    sha256 = _preview(client, blob).json()["archive_sha256"]

    response = _restore(client, blob, [ALICE], sha256)

    assert response.status_code == 200
    assert "retirement_readiness.json" in response.json()["owners"][0]["removed"]
    assert not (target.root / "retirement_readiness" / f"{ALICE}.json").exists()


def test_a_rollback_that_cannot_put_a_document_back_says_so(source, deployment, monkeypatch):
    blob = _export(source.client())
    target = deployment("target")
    _seed_owner(target.root, ALICE, ALICE_EMAIL, 500)
    real_write = backup_service.write_document

    def always_fail_isa(stores, owner, rel, document):
        if rel == "account/isa.json":
            raise OSError("disk full")
        real_write(stores, owner, rel, document)

    monkeypatch.setattr(backup_service, "write_document", always_fail_isa)
    client = target.client()
    sha256 = _preview(client, blob).json()["archive_sha256"]

    response = _restore(client, blob, [ALICE], sha256)

    assert response.status_code == 500
    assert response.json() == {
        "detail": "The restore failed and some changes could not be undone",
        "problems": [f"{ALICE}/account/isa.json: could not be put back"],
    }


def test_a_corrupt_account_file_is_reported_as_unreadable(source):
    (source.root / "accounts" / ALICE / "isa.json").write_text("{not json", encoding="utf-8")

    problems = source.client().get("/data-backup/summary").json()["problems"]

    assert f"{ALICE}/account/isa.json: could not be read" in problems


def test_restoring_an_owner_the_backup_does_not_list_is_refused(source):
    client = source.client()
    blob = _export(client)
    sha256 = _preview(client, blob).json()["archive_sha256"]

    response = _restore(client, blob, ["carol"], sha256)

    assert response.status_code == 422
    assert response.json()["problems"] == ["carol: not in this backup"]


def test_uploads_that_are_empty_or_too_large_are_refused(source, monkeypatch):
    client = source.client()

    assert _preview(client, b"").status_code == 400
    monkeypatch.setattr(backup_routes, "MAX_ARCHIVE_BYTES", 10)
    assert _preview(client, b"x" * 11).status_code == 413


def test_export_with_no_owners_is_not_found(deployment):
    assert deployment("empty").client().get("/data-backup/export").status_code == 404


def test_an_unavailable_data_provider_is_reported(source, monkeypatch):
    def unavailable(*args, **kwargs):
        raise ProviderUnavailable("down")

    monkeypatch.setattr(backup_routes.data_loader, "list_plots", unavailable)

    assert source.client().get("/data-backup/summary").status_code == 503
