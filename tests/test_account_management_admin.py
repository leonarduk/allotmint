"""Account management: owner/account removal and cash-only cash ISAs (#11615)."""

import json
from datetime import date

import pytest
from fastapi.testclient import TestClient

from backend import importers
from backend.app import create_app
from backend.common.accounts_store import LocalAccountsStore
from backend.common.data_loader import list_plots, load_hidden_demo_owner
from backend.common.portfolio import _hidden_demo_plots
from backend.config import config
from backend.routes.transactions import Transaction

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


@pytest.mark.parametrize("tx_type", ["WITHDRAWAL", "INTEREST", "FEES"])
def test_cash_isa_accepts_every_other_cash_type(client, tx_type):
    assert _cash(client, type=tx_type).status_code == 201


def test_cash_isa_rejects_a_dividend(client):
    assert _cash(client, type="DIVIDEND").status_code == 400


def test_cash_isa_stored_in_upper_case_still_rejects_a_trade(client, accounts_root):
    (accounts_root / OWNER / "isa.json").rename(accounts_root / OWNER / "ISA.json")

    assert _buy(client, "isa").status_code == 400


def test_a_trade_cannot_be_moved_into_a_cash_isa(client, accounts_root):
    created = _buy(client, "isa-2").json()

    resp = client.put(
        f"/transactions/{created['id']}",
        json={
            "owner": OWNER,
            "account": "isa",
            "ticker": "VWRL.L",
            "date": TODAY,
            "price_gbp": 10.0,
            "units": 1.0,
            "reason": "move",
        },
    )

    assert resp.status_code == 400
    assert len(_read(accounts_root / OWNER / "isa-2_transactions.json")["transactions"]) == 1


def test_editing_a_trade_ignores_amount_minor(client, accounts_root):
    created = _buy(client, "isa-2").json()

    resp = client.put(
        f"/transactions/{created['id']}",
        json={
            "owner": OWNER,
            "account": "isa-2",
            "ticker": "VWRL.L",
            "date": TODAY,
            "price_gbp": 10.0,
            "units": 2.0,
            "amount_minor": 999,
            "reason": "revised",
        },
    )

    assert resp.status_code == 200
    assert "amount_minor" not in _read(accounts_root / OWNER / "isa-2_transactions.json")["transactions"][0]


def test_cash_isa_accepts_a_cash_manual_holding(client):
    resp = client.post(
        "/holdings/manual",
        json={"owner": OWNER, "account": "isa", "ticker": "CASH.GBP", "units": 5.0, "price_gbp": 1.0},
    )

    assert resp.status_code == 200


def test_import_skips_trades_aimed_at_a_cash_isa(client, accounts_root, monkeypatch):
    rows = [
        Transaction(owner=OWNER, account="isa", date=TODAY, type="BUY", ticker="VWRL.L", units=1.0, price=10.0),
        Transaction(owner=OWNER, account="isa", date=TODAY, type="INTEREST", amount_minor=100),
    ]
    monkeypatch.setattr(importers, "parse", lambda provider, data: rows)

    resp = client.post("/transactions/import", data={"provider": "test"}, files={"file": ("x.csv", b"x")})

    assert resp.status_code == 200
    assert [row["type"] for row in resp.json()["persisted"]] == ["INTEREST"]
    assert [row["skip_reason"] for row in resp.json()["skipped"]] == ["A cash ISA accepts only cash transactions"]


def test_holdings_import_refuses_investments_in_a_cash_isa(client, accounts_root, monkeypatch):
    rows = [Transaction(owner=OWNER, account="isa", ticker="VWRL.L", units=1.0)]
    monkeypatch.setattr(importers, "parse", lambda provider, data: rows)

    resp = client.post(
        "/holdings/import",
        data={"owner": OWNER, "account": "isa", "provider": "test"},
        files={"file": ("x.csv", b"x")},
    )

    assert resp.status_code == 400
    assert _read(accounts_root / OWNER / "isa.json")["holdings"] == []


def test_deleting_an_account_finds_a_differently_cased_ledger(client, accounts_root):
    _write(accounts_root / OWNER / "SIPP_transactions.json", {"transactions": [{"type": "DEPOSIT"}]})

    assert client.delete(f"/accounts/{OWNER}/sipp").status_code == 409
    assert client.delete(f"/accounts/{OWNER}/sipp", params={"force": "true"}).status_code == 200
    assert not (accounts_root / OWNER / "SIPP_transactions.json").exists()


def test_removing_an_owner_with_only_a_ledger_is_a_409(client, accounts_root):
    _write(accounts_root / "bob" / "person.json", {"owner": "bob"})
    _write(accounts_root / "bob" / "isa_transactions.json", {"transactions": [{"type": "DEPOSIT"}]})

    assert client.delete("/owners/bob").status_code == 409
    assert (accounts_root / "bob").is_dir()


def test_a_new_owner_is_listed_and_can_create_a_first_account(client):
    assert client.post("/owners", json={"owner": "bob"}).status_code == 201

    assert "bob" in [entry["owner"] for entry in client.get("/owners").json()]
    assert client.get("/portfolio/bob").json()["accounts"] == []
    assert client.post("/accounts", json={"owner": "bob", "account_type": "isa"}).status_code == 201


def test_dividend_attribution_is_refused_on_a_cash_isa(client, accounts_root):
    ledger = accounts_root / OWNER / "isa_transactions.json"
    _write(ledger, {"transactions": [{"date": TODAY, "type": "DIVIDEND", "amount_minor": 100}]})
    before = _read(ledger)

    resp = client.post(
        f"/transactions/{OWNER}:isa:0/attribute-dividend",
        json={"parts": [{"ticker": "AAA.L", "amount_minor": 100}]},
    )

    assert resp.status_code == 400
    assert _read(ledger) == before


@pytest.mark.parametrize(
    ("method", "path"),
    [("post", "/owners"), ("delete", f"/owners/{OWNER}")],
)
def test_only_an_admin_may_create_or_remove_owners(client, accounts_root, monkeypatch, method, path):
    monkeypatch.setattr("backend.routes.transactions.is_admin_identity", lambda identity: False)

    resp = client.request(method, path, json={"owner": "bob"})

    assert resp.status_code == 403
    assert (accounts_root / OWNER).is_dir()
    assert not (accounts_root / "bob").exists()


@pytest.mark.parametrize("path", [f"/accounts/{OWNER}/sipp", "/owners/bob"])
def test_a_delete_the_store_does_not_perform_is_a_500(client, accounts_root, monkeypatch, path):
    _write(accounts_root / "bob" / "person.json", {"owner": "bob"})
    monkeypatch.setattr(LocalAccountsStore, "delete_document", lambda self, owner, filename: False)
    monkeypatch.setattr(LocalAccountsStore, "delete_owner", lambda self, owner: False)

    assert client.delete(path).status_code == 500


def test_deleting_an_account_with_an_unreadable_ledger_is_a_409(client, accounts_root):
    (accounts_root / OWNER / "sipp_transactions.json").write_text("not json", encoding="utf-8")

    assert client.delete(f"/accounts/{OWNER}/sipp", params={"force": "true"}).status_code == 409
    assert (accounts_root / OWNER / "sipp.json").exists()


@pytest.fixture
def demo_dir(accounts_root, monkeypatch):
    """A demo owner beside a real one, with an empty ISA and metadata files (#11640)."""
    monkeypatch.setattr(config, "demo_identity", "demo")
    directory = accounts_root / "demo"
    _write(directory / "person.json", {"owner": "demo", "full_name": "Demo Account", "holdings": [], "viewers": []})
    _write(directory / "isa.json", {"owner": "demo", "account_type": "isa", "holdings": []})
    _write(directory / "demo_transactions.json", {"account_type": "demo", "transactions": []})
    for name in ("approvals", "approval_requests", "settings", "config", "notes", "pension-forecast"):
        _write(directory / f"{name}.json", {})
    return directory


def _listed_owners(client):
    return {entry["owner"] for entry in client.get("/owners").json()}


def test_the_demo_owner_portfolio_shows_its_accounts_beside_real_owners(client, demo_dir):
    resp = client.get("/portfolio/demo")

    assert resp.status_code == 200
    assert [account["account_type"] for account in resp.json()["accounts"]] == ["isa"]


def test_metadata_files_are_not_named_as_accounts_blocking_removal(client, demo_dir):
    resp = client.delete("/owners/demo")

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Owner still holds accounts: isa.json"


def test_the_demo_owner_can_be_emptied_and_then_removed(client, demo_dir):
    assert client.delete("/accounts/demo/isa").status_code == 200
    assert "demo" in _listed_owners(client)
    assert client.get("/portfolio/demo").json()["accounts"] == []

    assert client.delete("/owners/demo").status_code == 200

    assert not demo_dir.exists()
    assert _listed_owners(client) == {OWNER}
    assert client.get("/portfolio/demo").status_code == 404


@pytest.mark.parametrize(
    "narrowing", ["backend.auth.is_demo_request", "backend.auth.owner_access_enforced_under_disable_auth"]
)
def test_a_hidden_demo_owner_is_not_built_where_access_is_narrowed(accounts_root, demo_dir, monkeypatch, narrowing):
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(narrowing, lambda: True)

    assert _hidden_demo_plots("demo", accounts_root) == []


def test_a_hidden_demo_owner_is_not_built_with_auth_enabled(accounts_root, demo_dir, monkeypatch):
    monkeypatch.setattr(config, "disable_auth", False)

    assert _hidden_demo_plots("demo", accounts_root) == []


def test_a_hidden_demo_owner_is_not_built_on_aws(accounts_root, demo_dir, monkeypatch):
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "aws")

    assert _hidden_demo_plots("demo", accounts_root) == []


def test_a_hidden_demo_owner_is_built_where_nothing_narrows_access(accounts_root, demo_dir):
    assert [plot.owner for plot in _hidden_demo_plots("demo", accounts_root)] == ["demo"]


def test_the_recovered_demo_owner_stays_out_of_aggregates(client, accounts_root, demo_dir):
    assert client.get("/portfolio/demo").status_code == 200

    assert "demo" not in {plot.owner for plot in list_plots(accounts_root)}
    assert "demo" not in client.get("/portfolio-group/all").json()["members"]


def test_only_a_demo_alias_is_recovered_as_a_hidden_owner(accounts_root, demo_dir):
    assert load_hidden_demo_owner(OWNER, accounts_root) is None
    assert load_hidden_demo_owner("demo", accounts_root).accounts == ["isa"]
