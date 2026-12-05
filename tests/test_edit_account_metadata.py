"""Naming an account that already exists, and giving an ISA its kind (#11559)."""

import json
from datetime import date

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import config
from backend.routes import transactions

OWNER = "alice"
LEGACY_ISA = {
    "owner": OWNER,
    "account_type": "ISA",
    "currency": "GBP",
    "last_updated": "2020-01-01",
    # Cash only, so the ISA may be marked either kind (#11615).
    "holdings": [{"ticker": "CASH.GBP", "units": 30, "cost_basis_gbp": 30.0}],
    "note": "kept as it is",
}


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _files(owner_dir):
    return {path.name: path.read_bytes() for path in owner_dir.iterdir() if path.is_file()}


@pytest.fixture
def owner_dir(tmp_path):
    """An owner whose ISA predates ``isa_kind``/``display_name``, plus a SIPP."""
    root = tmp_path / OWNER
    _write(root / "person.json", {"owner": OWNER, "holdings": [], "viewers": []})
    _write(root / "isa.json", LEGACY_ISA)
    _write(root / "sipp.json", {"owner": OWNER, "account_type": "SIPP", "holdings": []})
    _write(
        root / "ISA_transactions.json",
        {
            "owner": OWNER,
            "account_type": "ISA",
            "transactions": [{"type": "DEPOSIT", "date": date.today().isoformat(), "amount_minor": 10000}],
        },
    )
    return root


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    return TestClient(create_app())


def _patch(client, account="isa", **body):
    return client.patch(f"/accounts/{OWNER}/{account}", json=body)


def test_legacy_isa_gets_a_kind_and_name_and_nothing_else_changes(client, owner_dir):
    before = _files(owner_dir)

    resp = _patch(client, "ISA", isa_kind="cash", display_name="  Rainy day ")

    assert resp.status_code == 200
    assert resp.json() == {
        "status": "updated",
        "owner": OWNER,
        "account": "isa",
        "isa_kind": "cash",
        "display_name": "Rainy day",
    }
    assert _read(owner_dir / "isa.json") == {**LEGACY_ISA, "isa_kind": "cash", "display_name": "Rainy day"}
    after = _files(owner_dir)
    assert sorted(after) == sorted(before)
    assert {name: data for name, data in after.items() if name != "isa.json"} == {
        name: data for name, data in before.items() if name != "isa.json"
    }
    accounts = {a["account_type"]: a for a in client.get(f"/portfolio/{OWNER}").json()["accounts"]}
    assert accounts["ISA"]["display_name"] == "Rainy day"


@pytest.mark.parametrize(
    "evidence",
    [
        {"isa.json": {**LEGACY_ISA, "holdings": [{"ticker": "VWRL.L", "units": 3}]}},
        {"ISA_transactions.json": {"transactions": [{"type": "SELL", "ticker": "VWRL.L", "units": 3}]}},
    ],
)
def test_an_isa_with_investments_cannot_be_marked_cash(client, owner_dir, evidence):
    for name, document in evidence.items():
        _write(owner_dir / name, document)
    before = _files(owner_dir)

    resp = _patch(client, isa_kind="cash")

    assert resp.status_code == 400
    assert resp.json()["detail"] == "This ISA has investments, so it cannot become a cash ISA"
    assert _files(owner_dir) == before


def test_omitted_fields_are_left_as_they_are(client, owner_dir):
    _patch(client, isa_kind="cash", display_name="Rainy day")

    # A cash ISA keeps its kind (#11615), so only the name is resent here.
    assert _patch(client, display_name="Broker").json()["isa_kind"] == "cash"
    renamed = _patch(client, isa_kind="cash").json()

    assert (renamed["isa_kind"], renamed["display_name"]) == ("cash", "Broker")


def test_kind_without_a_name_takes_the_default_name(client, owner_dir):
    client.post("/accounts", json={"owner": OWNER, "account_type": "isa", "isa_kind": "cash"})

    assert _patch(client, isa_kind="cash").json()["display_name"] == "Cash ISA 2"
    assert _patch(client, display_name=" ").json()["display_name"] == "Cash ISA 2"


def test_name_alone_does_not_add_a_kind_and_blank_removes_it(client, owner_dir):
    assert _patch(client, "sipp", display_name="Work pension").status_code == 200
    assert _read(owner_dir / "sipp.json")["display_name"] == "Work pension"

    assert _patch(client, "sipp", display_name="").status_code == 200

    assert _read(owner_dir / "sipp.json") == {"owner": OWNER, "account_type": "SIPP", "holdings": []}


def test_empty_update_changes_no_values(client, owner_dir):
    assert _patch(client).status_code == 200
    assert _read(owner_dir / "isa.json") == LEGACY_ISA


@pytest.mark.parametrize("stored", ["", "  ", None])
def test_untouched_blank_metadata_stays_as_stored(client, owner_dir, stored):
    document = {**LEGACY_ISA, "display_name": stored, "isa_kind": stored}
    _write(owner_dir / "isa.json", document)

    assert _patch(client).status_code == 200
    assert _read(owner_dir / "isa.json") == document

    assert _patch(client, "sipp", display_name="Work pension").status_code == 200
    _write(owner_dir / "sipp.json", {**_read(owner_dir / "sipp.json"), "isa_kind": stored})
    assert _patch(client, "sipp", display_name="Pension").status_code == 200
    assert _read(owner_dir / "sipp.json")["isa_kind"] == stored


def test_non_isa_with_a_stray_kind_is_not_given_an_isa_name(client, owner_dir):
    _write(owner_dir / "sipp.json", {**_read(owner_dir / "sipp.json"), "isa_kind": "cash", "display_name": "Old"})

    assert _patch(client, "sipp", display_name="").status_code == 200

    saved = _read(owner_dir / "sipp.json")
    assert not saved.get("display_name")
    assert saved["isa_kind"] == "cash"


def test_numbered_isa_accepts_a_kind(client, owner_dir):
    client.post("/accounts", json={"owner": OWNER, "account_type": "isa", "isa_kind": "cash"})
    client.post("/accounts", json={"owner": OWNER, "account_type": "isa", "isa_kind": "stocks_and_shares"})

    # Towards cash is the allowed direction: only a cash ISA is locked (#11615).
    assert _patch(client, "isa-2", isa_kind="cash").status_code == 200


def test_own_name_can_be_resent_and_recased(client, owner_dir):
    _patch(client, display_name="Rainy day")

    assert _patch(client, display_name="Rainy day", isa_kind="cash").status_code == 200
    assert _patch(client, display_name="RAINY day").json()["display_name"] == "RAINY day"


@pytest.mark.parametrize(
    "account, body, status",
    [
        ("isa", {"display_name": "work PENSION"}, 422),
        ("isa", {"display_name": "x" * 61}, 422),
        ("isa", {"isa_kind": "bonds"}, 422),
        ("isa", {"holdings": []}, 422),
        ("sipp", {"isa_kind": "cash"}, 400),
        ("isa-9", {"display_name": "Ghost"}, 404),
        ("person", {"display_name": "Ghost"}, 404),
        ("ISA_transactions", {"display_name": "Ghost"}, 404),
    ],
)
def test_invalid_updates_change_nothing(client, owner_dir, account, body, status):
    _patch(client, "sipp", display_name="Work pension")
    before = _files(owner_dir)

    resp = _patch(client, account, **body)

    assert resp.status_code == status
    assert _files(owner_dir) == before


@pytest.mark.parametrize(
    "content",
    ["{not json", "\ufeff" + json.dumps(LEGACY_ISA), "", "{}", "[]", '["isa"]', '"isa"', "5", "null"],
)
def test_unreadable_account_file_is_not_overwritten(client, owner_dir, content):
    (owner_dir / "isa.json").write_text(content, encoding="utf-8")
    before = _files(owner_dir)

    resp = _patch(client, display_name="Rainy day")

    assert resp.status_code == 409
    assert _files(owner_dir) == before


def test_account_held_only_in_the_global_dataset_is_not_copied(client, owner_dir, tmp_path_factory, monkeypatch):
    root = tmp_path_factory.mktemp("global")
    _write(root / OWNER / "gia.json", {"owner": OWNER, "display_name": "Shared pot", "holdings": []})
    monkeypatch.setattr(transactions, "_global_accounts_root", lambda: root)

    assert _patch(client, "gia", display_name="Mine").status_code == 404
    assert not (owner_dir / "gia.json").exists()
    assert _patch(client, display_name="shared pot").status_code == 422
