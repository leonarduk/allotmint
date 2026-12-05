"""Account management: owner/account removal and cash-only cash ISAs (#11615)."""

import json
from datetime import date

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import config

OWNER = "alice"
TODAY = date.today().isoformat()

CASH_ISA = {
    "owner": OWNER,
    "account_type": "ISA",
    "currency": "GBP",
    "last_updated": "2020-01-01",
    "isa_kind": "cash",
    "display_name": "Rainy day",
    "holdings": [],
}


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.fixture
def accounts_root(tmp_path):
    """One owner with a cash ISA, a stocks ISA and a SIPP, none with transactions."""
    root = tmp_path / "accounts"
    owner_dir = root / OWNER
    _write(owner_dir / "person.json", {"owner": OWNER, "full_name": "Alice", "holdings": [], "viewers": []})
    _write(owner_dir / "isa.json", CASH_ISA)
    _write(
        owner_dir / "isa-2.json",
        {
            "owner": OWNER,
            "account_type": "ISA-2",
            "isa_kind": "stocks_and_shares",
            "display_name": "Main ISA",
            "holdings": [],
        },
    )
    _write(owner_dir / "sipp.json", {"owner": OWNER, "account_type": "SIPP", "holdings": []})
    _write(owner_dir / "isa_transactions.json", {"owner": OWNER, "account_type": "ISA", "transactions": []})
    return root


@pytest.fixture
def client(tmp_path, accounts_root, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", accounts_root)
    monkeypatch.setattr(config, "disable_auth", True)
    return TestClient(create_app())


def _cash(client, account="isa", **overrides):
    body = {
        "owner": OWNER,
        "account": account,
        "date": TODAY,
        "type": "DEPOSIT",
        "amount_minor": 10_000,
        "reason": "test deposit",
        **overrides,
    }
    return client.post("/transactions", json=body)


def _buy(client, account="isa"):
    return client.post(
        "/transactions",
        json={
            "owner": OWNER,
            "account": account,
            "date": TODAY,
            "type": "BUY",
            "ticker": "VWRL.L",
            "price_gbp": 10.0,
            "units": 1.0,
            "reason": "test trade",
        },
    )


def test_cash_isa_accepts_a_cash_transaction(client):
    resp = _cash(client)

    assert resp.status_code == 201
    assert resp.json()["type"] == "DEPOSIT"


def test_cash_isa_rejects_a_trade(client):
    resp = _buy(client)

    assert resp.status_code == 400
    assert resp.json()["detail"] == "A cash ISA accepts only cash transactions"


def test_stocks_isa_still_accepts_a_trade(client):
    assert _buy(client, "isa-2").status_code == 201


def test_a_cash_row_can_be_edited(client):
    created = _cash(client).json()

    resp = client.put(
        f"/transactions/{created['id']}",
        json={"owner": OWNER, "account": "isa", "amount_minor": 12_500, "reason": "revised"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert (body["amount_minor"], body["reason"]) == (12_500, "revised")


def test_cash_isa_rejects_a_manual_holding(client):
    resp = client.post(
        "/holdings/manual",
        json={"owner": OWNER, "account": "isa", "ticker": "VWRL.L", "units": 1.0, "price_gbp": 10.0},
    )

    assert resp.status_code == 400
    assert resp.json()["detail"] == "A cash ISA accepts only cash transactions"


def test_cash_isa_cannot_become_a_stocks_and_shares_isa(client, accounts_root):
    resp = client.patch(f"/accounts/{OWNER}/isa", json={"isa_kind": "stocks_and_shares"})

    assert resp.status_code == 400
    assert resp.json()["detail"] == "A cash ISA stays a cash ISA"
    assert _read(accounts_root / OWNER / "isa.json")["isa_kind"] == "cash"


def test_cash_isa_can_still_be_renamed(client):
    resp = client.patch(f"/accounts/{OWNER}/isa", json={"display_name": "Rainy day 2"})

    assert resp.status_code == 200
    assert resp.json()["display_name"] == "Rainy day 2"


def test_deleting_an_account_with_transactions_needs_force(client, accounts_root):
    assert _cash(client).status_code == 201

    refused = client.delete(f"/accounts/{OWNER}/isa")
    assert refused.status_code == 409
    assert "1 transactions" in refused.json()["detail"]
    assert (accounts_root / OWNER / "isa.json").exists()

    forced = client.delete(f"/accounts/{OWNER}/isa", params={"force": "true"})
    assert forced.status_code == 200
    assert forced.json() == {"status": "deleted", "owner": OWNER, "account": "isa", "transactions_deleted": 1}
    assert not (accounts_root / OWNER / "isa.json").exists()
    assert not (accounts_root / OWNER / "isa_transactions.json").exists()


def test_deleting_an_empty_account_needs_no_force(client, accounts_root):
    resp = client.delete(f"/accounts/{OWNER}/sipp")

    assert resp.status_code == 200
    assert not (accounts_root / OWNER / "sipp.json").exists()


def test_deleting_an_unknown_account_is_a_404(client):
    assert client.delete(f"/accounts/{OWNER}/nope").status_code == 404


def test_creating_an_owner_scaffolds_their_person_document(client, accounts_root):
    resp = client.post("/owners", json={"owner": "bob", "full_name": "Bob B", "email": "bob@example.com"})

    assert resp.status_code == 201
    assert resp.json() == {"status": "created", "owner": "bob", "full_name": "Bob B", "email": "bob@example.com"}
    person = _read(accounts_root / "bob" / "person.json")
    assert person["owner"] == "bob"
    assert person["full_name"] == "Bob B"
    assert person["email"] == "bob@example.com"


def test_creating_an_existing_owner_is_a_409(client):
    assert client.post("/owners", json={"owner": OWNER}).status_code == 409


def test_creating_an_owner_rejects_an_invalid_email(client):
    resp = client.post("/owners", json={"owner": "carol", "email": "nope"})

    assert resp.status_code == 400
    assert resp.json()["detail"] == "Invalid email"


def test_removing_an_owner_with_accounts_is_a_409(client, accounts_root):
    resp = client.delete(f"/owners/{OWNER}")

    assert resp.status_code == 409
    assert "isa.json" in resp.json()["detail"]
    assert (accounts_root / OWNER).is_dir()


def test_removing_an_empty_owner_deletes_their_directory(client, accounts_root):
    assert client.delete(f"/owners/{OWNER}/../bob").status_code in (400, 404)

    assert client.post("/owners", json={"owner": "bob"}).status_code == 201
    resp = client.delete("/owners/bob")

    assert resp.status_code == 200
    assert resp.json() == {"status": "deleted", "owner": "bob"}
    assert not (accounts_root / "bob").exists()


def test_removing_an_unknown_owner_is_a_404(client):
    assert client.delete("/owners/nobody").status_code == 404
