"""Undo, change log and lock for the saved Pension Forecast inputs (#12123)."""

import json
from datetime import timedelta

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common import pension_history
from backend.common.account_models import is_account_file_stem
from backend.config import config
from backend.routes import pension as pension_routes


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "skip_snapshot_warm", True)
    for owner in ("alice", "bob", "carol"):
        (tmp_path / owner).mkdir()
        (tmp_path / owner / "person.json").write_text(json.dumps({"owner": owner}))
    return TestClient(create_app())


@pytest.fixture
def no_coalescing(monkeypatch):
    monkeypatch.setattr(pension_history, "COALESCE_WINDOW", timedelta(0))


def _put(client, body, owner="alice"):
    return client.put("/pension/settings", params={"owner": owner}, json=body)


def _get(client, owner="alice"):
    return client.get("/pension/settings", params={"owner": owner}).json()


def _history(client, owner="alice"):
    return client.get("/pension/settings/history", params={"owner": owner}).json()


def _lock(client, locked=True, owner="alice"):
    return client.put("/pension/settings/lock", params={"owner": owner}, json={"locked": locked})


def _undo(client, owner="alice"):
    entry = next(e for e in _history(client, owner)["entries"] if not e["undone"])
    return client.post("/pension/settings/undo", params={"owner": owner}, json={"id": entry["id"]})


def _changes(entry):
    return [(c["field"], c["old"], c["new"]) for c in entry["changes"]]


def test_log_records_old_and_new_values_newest_first(client, no_coalescing):
    _put(client, {"retirement_age": 60})
    _put(client, {"retirement_age": 57, "death_age": 95})

    entries = _history(client)["entries"]

    assert _changes(entries[0]) == [("death_age", None, 95), ("retirement_age", 60, 57)]
    assert _changes(entries[1]) == [("retirement_age", None, 60)]
    assert entries[0]["at"]


def test_saving_the_same_values_adds_nothing(client):
    _put(client, {"retirement_age": 60})
    _put(client, {"retirement_age": 60})

    assert len(_history(client)["entries"]) == 1


def test_quick_saves_to_one_field_are_one_change(client):
    _put(client, {"monthly_savings": 100})
    _put(client, {"monthly_savings": 300})
    _put(client, {"monthly_savings": 500})

    (entry,) = _history(client)["entries"]

    assert _changes(entry) == [("monthly_savings", None, 500)]


def test_a_change_straight_back_stays_undoable(client):
    _put(client, {"retirement_age": 60})
    _put(client, {"retirement_age": 57, "death_age": 90})
    _put(client, {"retirement_age": 60, "death_age": None})

    _undo(client)

    assert _get(client) == {"retirement_age": 57, "death_age": 90}


def test_the_log_is_bounded(client, no_coalescing, monkeypatch):
    monkeypatch.setattr(pension_history, "MAX_ENTRIES", 3)
    for age in range(50, 56):
        _put(client, {"retirement_age": age})

    entries = _history(client)["entries"]

    assert [_changes(e)[0][2] for e in entries] == [55, 54, 53]


def test_undo_restores_the_stored_copy_one_change_at_a_time(client, tmp_path, no_coalescing):
    settings_file = tmp_path / "alice" / "settings.json"
    settings_file.write_text(json.dumps({"hold_days_min": 5}))
    _put(client, {"retirement_age": 60, "drawdown": {"order": "savings_first"}})
    _put(client, {"retirement_age": 57, "monthly_savings": 400})

    response = _undo(client)

    expected = {"retirement_age": 60, "drawdown": {"order": "savings_first"}}
    assert response.status_code == 200
    assert response.json()["settings"] == expected
    assert json.loads(settings_file.read_text()) == {"hold_days_min": 5, "pension_forecast": expected}
    assert [e["undone"] for e in response.json()["history"]["entries"]] == [True, False]

    assert _undo(client).json()["settings"] == {}


def test_only_the_latest_change_can_be_undone(client, no_coalescing):
    _put(client, {"retirement_age": 60})
    first = _history(client)["entries"][0]["id"]
    _put(client, {"retirement_age": 57})

    response = client.post("/pension/settings/undo", params={"owner": "alice"}, json={"id": first})

    assert response.status_code == 409
    assert _get(client) == {"retirement_age": 57}


def test_undoing_a_link_removes_it_from_both_people(client):
    _put(client, {"partner": "bob"})

    assert _undo(client).status_code == 200

    assert _get(client) == {}
    assert _get(client, "bob") == {}


def test_undoing_an_unlink_links_both_people_again(client, no_coalescing):
    _put(client, {"partner": "bob"})
    _put(client, {})

    assert _undo(client).status_code == 200

    assert _get(client) == {"partner": "bob"}
    assert _get(client, "bob") == {"partner": "alice"}


def test_undoing_a_link_gives_the_third_party_back(client, no_coalescing):
    _put(client, {"partner": "carol"}, owner="bob")
    _put(client, {"partner": "bob"})
    assert _get(client, "carol") == {}

    assert _undo(client).status_code == 200

    assert _get(client) == {}
    assert _get(client, "bob") == {"partner": "carol"}
    assert _get(client, "carol") == {"partner": "bob"}


def test_undo_is_refused_whole_when_a_third_party_has_locked_since(client, no_coalescing):
    _put(client, {"partner": "carol"}, owner="bob")
    _put(client, {"partner": "bob"})
    _lock(client, owner="carol")

    assert _undo(client).status_code == 423

    assert _get(client) == {"partner": "bob"}
    assert _get(client, "bob") == {"partner": "alice"}
    assert _history(client)["entries"][0]["undone"] is False


def test_the_partners_log_shows_the_link(client):
    _put(client, {"partner": "bob"})

    assert _changes(_history(client, "bob")["entries"][0]) == [("partner", None, "alice")]


def test_a_locked_plan_cannot_be_changed_or_undone(client):
    _put(client, {"retirement_age": 60})
    assert _lock(client).json()["locked"] is True

    assert _put(client, {"retirement_age": 57}).status_code == 423
    assert _undo(client).status_code == 423
    assert _get(client) == {"retirement_age": 60}

    _lock(client, False)
    assert _put(client, {"retirement_age": 57}).status_code == 200


def test_linking_cannot_rewrite_a_locked_partner(client):
    _lock(client, owner="bob")

    assert _put(client, {"partner": "bob"}).status_code == 423
    assert _get(client) == {}
    assert _get(client, "bob") == {}


def test_linking_cannot_rewrite_a_locked_third_party(client):
    _put(client, {"partner": "carol"}, owner="bob")
    _lock(client, owner="carol")

    assert _put(client, {"partner": "bob"}).status_code == 423
    assert _get(client, "bob") == {"partner": "carol"}


@pytest.mark.parametrize(
    "method, path, body",
    [
        ("get", "/pension/settings/history", None),
        ("put", "/pension/settings/lock", {"locked": True}),
        ("post", "/pension/settings/undo", {"id": "x"}),
    ],
)
def test_history_follows_owner_access(client, tmp_path, monkeypatch, method, path, body):
    _put(client, {"retirement_age": 60})
    stored = (tmp_path / "alice" / pension_history.HISTORY_FILE).read_text()

    def deny(*args, **kwargs):
        raise HTTPException(status_code=403, detail="Access denied")

    monkeypatch.setattr(pension_routes, "ensure_owner_access", deny)
    kwargs = {"json": body} if body is not None else {}
    response = getattr(client, method)(path, params={"owner": "alice"}, **kwargs)

    assert response.status_code == 403
    assert (tmp_path / "alice" / pension_history.HISTORY_FILE).read_text() == stored


def test_unreadable_history_blocks_writes(client, tmp_path):
    path = tmp_path / "alice" / pension_history.HISTORY_FILE
    path.write_text("not json")

    assert _put(client, {"retirement_age": 57}).status_code == 409
    assert _get(client) == {}
    assert path.read_text() == "not json"


@pytest.mark.parametrize("filename", ["settings.json", pension_history.HISTORY_FILE])
def test_an_unreadable_partner_does_not_block_the_owners_save(client, tmp_path, filename):
    (tmp_path / "bob" / filename).write_text("not json")

    assert _put(client, {"partner": "bob"}).status_code == 200

    assert _get(client) == {"partner": "bob"}
    assert (tmp_path / "bob" / filename).read_text() == "not json"


def test_a_failed_history_write_keeps_the_previous_file(client, tmp_path, monkeypatch):
    _put(client, {"retirement_age": 60})
    path = tmp_path / "alice" / pension_history.HISTORY_FILE
    stored = path.read_text()

    def fail(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(pension_history.os, "replace", fail)
    with pytest.raises(OSError):
        pension_history.save_history("alice", pension_history.PlanHistory(locked=True), tmp_path)

    assert path.read_text() == stored
    assert list(path.parent.glob("*.tmp")) == []


def test_the_history_file_is_not_an_account():
    assert not is_account_file_stem("pension_history")


def _history_file(tmp_path, owner="alice"):
    return tmp_path / owner / pension_history.HISTORY_FILE


def test_recording_nothing_adds_nothing():
    history = pension_history.PlanHistory()

    history.record([])

    assert history.entries == []


def test_links_to_one_person_are_kept_as_where_they_started_and_ended():
    history = pension_history.PlanHistory()
    change = [pension_history.FieldChange(field="partner", old=None, new="bob")]
    history.record(change, [pension_history.LinkChange(owner="bob", old="carol", new="alice")])
    again = [pension_history.FieldChange(field="partner", old="bob", new="dave")]

    history.record(again, [pension_history.LinkChange(owner="bob", old="alice", new="dave")])

    (entry,) = history.entries
    assert [(link.owner, link.old, link.new) for link in entry.links] == [("bob", "carol", "dave")]


def test_a_history_file_that_does_not_fit_the_schema_is_unreadable(client, tmp_path):
    _history_file(tmp_path).write_text(json.dumps({"locked": "maybe"}))

    assert _put(client, {"retirement_age": 57}).status_code == 409
    assert client.get("/pension/settings/history", params={"owner": "alice"}).status_code == 409
    assert _lock(client).status_code == 409
    assert client.post("/pension/settings/undo", params={"owner": "alice"}, json={"id": "x"}).status_code == 409


def test_undo_is_refused_when_the_earlier_value_is_no_longer_valid(client, tmp_path):
    _put(client, {"retirement_age": 57})
    path = _history_file(tmp_path)
    data = json.loads(path.read_text())
    data["entries"][0]["changes"][0]["old"] = 500
    path.write_text(json.dumps(data))

    response = _undo(client)

    assert response.status_code == 409
    assert _get(client) == {"retirement_age": 57}


def test_a_partner_who_locks_before_the_link_is_written_is_left_alone(client, tmp_path):
    _lock(client, owner="bob")
    settings = pension_routes.load_pension_settings("bob", tmp_path)

    pension_routes._write_partner_link("alice", "bob", "alice", tmp_path, None)

    assert pension_routes.load_pension_settings("bob", tmp_path) == settings
    assert _get(client, "bob") == {}


def test_a_partner_the_caller_cannot_access_is_not_linked(client, tmp_path, monkeypatch):
    def deny_bob(identity, owner, accounts_root=None):
        if owner == "bob":
            raise HTTPException(status_code=403, detail="Access denied")

    monkeypatch.setattr(pension_routes, "ensure_owner_access", deny_bob)

    assert _put(client, {"partner": "bob"}).status_code == 200

    assert _get(client) == {"partner": "bob"}
    assert not (tmp_path / "bob" / "settings.json").exists()


def test_undoing_a_link_that_displaced_a_third_party_restores_all_three_sides(client, no_coalescing):
    # bob and carol start linked; alice then takes bob, which unlinks carol.
    _put(client, {"partner": "carol"}, owner="bob")
    assert (_get(client), _get(client, "bob"), _get(client, "carol")) == (
        {},
        {"partner": "carol"},
        {"partner": "bob"},
    )
    _put(client, {"partner": "bob"})
    assert (_get(client), _get(client, "bob"), _get(client, "carol")) == (
        {"partner": "bob"},
        {"partner": "alice"},
        {},
    )

    assert _undo(client).status_code == 200

    # Each side is back as it was before alice linked bob, with no one-way link.
    assert (_get(client), _get(client, "bob"), _get(client, "carol")) == (
        {},
        {"partner": "carol"},
        {"partner": "bob"},
    )
