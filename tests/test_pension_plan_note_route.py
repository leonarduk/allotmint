import json
from datetime import date

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import config
from backend.data_backup import kinds

NOTE = {"text": "Leaving it as it is.", "look_again": "2027-06"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    (tmp_path / "alice").mkdir()
    (tmp_path / "alice" / "person.json").write_text(json.dumps({"owner": "alice"}))
    return TestClient(create_app())


def _call(client, method, **kwargs):
    return client.request(method, "/pension/plan-note", params={"owner": "alice"}, **kwargs)


def _saved(note=NOTE):
    return {"note": {**note, "noted_on": date.today().isoformat()}}


def test_nothing_saved_reads_as_no_note(client):
    assert _call(client, "GET").json() == {"note": None}


def test_save_read_and_clear(client, tmp_path):
    path = tmp_path / "alice" / "settings.json"
    path.write_text(json.dumps({"hold_days_min": 5}))

    assert _call(client, "PUT", json=NOTE).json() == _saved()
    assert _call(client, "GET").json() == _saved()

    assert _call(client, "DELETE").json() == {"note": None}
    assert _call(client, "GET").json() == {"note": None}
    assert json.loads(path.read_text()) == {"hold_days_min": 5}


def test_note_without_a_month_has_none(client):
    _call(client, "PUT", json={"text": "  Looked, no change.  "})

    assert _call(client, "GET").json()["note"] == {
        "text": "Looked, no change.",
        "look_again": None,
        "noted_on": date.today().isoformat(),
    }


def test_note_survives_a_settings_save(client):
    _call(client, "PUT", json=NOTE)

    resp = client.put("/pension/settings", params={"owner": "alice"}, json={"death_age": 95})

    assert resp.status_code == 200
    assert _call(client, "GET").json() == _saved()


def test_locked_plan_refuses_save_and_clear(client):
    _call(client, "PUT", json=NOTE)
    client.put("/pension/settings/lock", params={"owner": "alice"}, json={"locked": True})

    assert _call(client, "PUT", json={"text": "Changed."}).status_code == 423
    assert _call(client, "DELETE").status_code == 423
    assert _call(client, "GET").json() == _saved()


@pytest.mark.parametrize(
    "body",
    [{"text": "   "}, {"text": "x" * 201}, {"text": "ok", "look_again": "2027-13"}, {"text": "ok", "noted_on": "x"}],
)
def test_invalid_note_is_rejected(client, body):
    assert _call(client, "PUT", json=body).status_code == 422
    assert _call(client, "GET").json() == {"note": None}


def test_unreadable_note_is_reported_not_overwritten(client, tmp_path):
    path = tmp_path / "alice" / "settings.json"
    path.write_text("{not json")

    assert _call(client, "GET").status_code == 409
    assert _call(client, "PUT", json=NOTE).status_code == 409
    assert path.read_text() == "{not json"


def test_a_note_of_the_wrong_shape_is_reported_and_blocks_a_restore(client, tmp_path):
    document = {"pension_plan_note": {"text": "no date"}}
    (tmp_path / "alice" / "settings.json").write_text(json.dumps(document))

    assert _call(client, "GET").status_code == 409
    assert kinds._FOLDER_VALIDATORS["settings.json"]("alice", document).startswith("pension_plan_note: ")
