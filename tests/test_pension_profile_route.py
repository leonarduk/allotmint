"""``PUT /pension/profile``: record an owner's date of birth (#12078)."""

import json
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common.pension import state_pension_age_uk
from backend.config import config


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    (tmp_path / "alice").mkdir()
    (tmp_path / "alice" / "person.json").write_text(
        json.dumps({"owner": "alice", "full_name": "Alice Example", "dob": "", "viewers": ["x"]})
    )
    return TestClient(create_app())


def _put(client, dob, owner="alice"):
    return client.put("/pension/profile", params={"owner": owner}, json={"dob": dob})


def test_a_date_of_birth_is_saved_and_read_back(client, tmp_path):
    resp = _put(client, "1975-06-30")

    assert resp.status_code == 200
    body = resp.json()
    assert body["dob"] == "1975-06-30"
    assert body["state_pension_age"] == state_pension_age_uk("1975-06-30")
    assert client.get("/pension/profile", params={"owner": "alice"}).json()["dob"] == "1975-06-30"


def test_every_other_detail_is_kept(client, tmp_path):
    _put(client, "1975-06-30")

    saved = json.loads((tmp_path / "alice" / "person.json").read_text())
    assert saved == {"owner": "alice", "full_name": "Alice Example", "dob": "1975-06-30", "viewers": ["x"]}


@pytest.mark.parametrize(
    "dob",
    ["1899-12-31", (date.today() + timedelta(days=1)).isoformat(), "30/06/1975", "", None],
)
def test_an_unusable_date_is_rejected_without_writing(client, tmp_path, dob):
    before = (tmp_path / "alice" / "person.json").read_text()

    assert _put(client, dob).status_code in (400, 422)
    assert (tmp_path / "alice" / "person.json").read_text() == before


def test_unknown_fields_are_rejected(client):
    resp = client.put("/pension/profile", params={"owner": "alice"}, json={"dob": "1975-06-30", "email": "x@y"})

    assert resp.status_code == 422


def test_an_unknown_owner_is_404(client, tmp_path):
    assert _put(client, "1975-06-30", "nobody").status_code == 404
    assert not (tmp_path / "nobody").exists()


def test_an_unreadable_person_file_is_never_overwritten(client, tmp_path):
    path = tmp_path / "alice" / "person.json"
    path.write_text("{not json")

    assert _put(client, "1975-06-30").status_code == 409
    assert path.read_text() == "{not json"


def test_read_only_data_is_refused(client, tmp_path, monkeypatch):
    from backend.common.accounts_store import LocalAccountsStore
    from backend.routes import transactions

    monkeypatch.setattr(
        transactions,
        "resolve_writable_store",
        lambda request: (LocalAccountsStore(root=tmp_path, is_global=True), None),
    )
    before = (tmp_path / "alice" / "person.json").read_text()

    assert _put(client, "1975-06-30").status_code == 400
    assert (tmp_path / "alice" / "person.json").read_text() == before


def test_a_date_that_does_not_read_back_is_reported_and_undone(client, tmp_path, monkeypatch):
    """Where a read-only copy of the details wins over the writable one."""
    from backend.common.account_models import PersonMetadata

    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1960-01-01"),
    )
    path = tmp_path / "alice" / "person.json"
    before = json.loads(path.read_text())

    assert _put(client, "1975-06-30").status_code == 409
    # The refused save leaves the writable copy as it was.
    assert json.loads(path.read_text()) == before


def test_an_undone_save_removes_a_date_that_was_not_there(client, tmp_path, monkeypatch):
    from backend.common.account_models import PersonMetadata

    path = tmp_path / "alice" / "person.json"
    path.write_text(json.dumps({"owner": "alice", "full_name": "Alice Example"}))
    monkeypatch.setattr(
        "backend.routes.pension.load_person_metadata",
        lambda owner, root=None: PersonMetadata(dob="1960-01-01"),
    )

    assert _put(client, "1975-06-30").status_code == 409
    assert json.loads(path.read_text()) == {"owner": "alice", "full_name": "Alice Example"}


def test_a_failed_undo_is_logged_and_the_save_still_refused(client, monkeypatch, caplog):
    from fastapi import HTTPException

    from backend.common.account_models import PersonMetadata
    from backend.routes import pension

    monkeypatch.setattr(pension, "load_person_metadata", lambda owner, root=None: PersonMetadata(dob="1960-01-01"))
    write = pension._write_dob
    calls = []

    def write_then_fail(request, owner, dob):
        calls.append(dob)
        if len(calls) > 1:
            raise HTTPException(status_code=400, detail="read-only")
        return write(request, owner, dob)

    monkeypatch.setattr(pension, "_write_dob", write_then_fail)

    assert _put(client, "1975-06-30").status_code == 409
    assert calls == ["1975-06-30", ""]
    assert "Could not undo a refused date-of-birth save" in caplog.text


def test_the_caller_must_be_allowed_the_owner(client, tmp_path, monkeypatch):
    from fastapi import HTTPException

    def deny(identity, owner, root):
        raise HTTPException(status_code=403, detail="Forbidden")

    monkeypatch.setattr("backend.routes.pension.ensure_owner_access", deny)
    before = (tmp_path / "alice" / "person.json").read_text()

    assert _put(client, "1975-06-30").status_code == 403
    assert (tmp_path / "alice" / "person.json").read_text() == before
