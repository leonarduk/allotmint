"""Several cash and stocks & shares ISAs for one owner (#11551)."""

import json
from datetime import date
from unittest.mock import Mock

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from backend.allowance_guardian.projection import isa_subscribed_minor
from backend.app import create_app
from backend.common.account_identity import (
    account_type_group,
    default_display_name,
    next_account_id,
    read_display_names,
)
from backend.common.accounts_store import LocalAccountsStore, S3AccountsStore
from backend.config import config
from backend.routes import transactions

OWNER = "alice"


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _legacy_owner(root):
    """An owner as written before accounts had ids beyond their type."""
    owner_dir = root / OWNER
    _write(owner_dir / "person.json", {"owner": OWNER, "holdings": [], "viewers": []})
    _write(owner_dir / "isa.json", {"owner": OWNER, "account_type": "ISA", "currency": "GBP", "holdings": []})
    _write(
        owner_dir / "ISA_transactions.json",
        {
            "owner": OWNER,
            "account_type": "ISA",
            "transactions": [{"type": "DEPOSIT", "date": date.today().isoformat(), "amount_minor": 10000}],
        },
    )
    return owner_dir


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    return TestClient(create_app())


def _create(client, **body):
    return client.post("/accounts", json={"owner": OWNER, "account_type": "isa", **body})


def _deposit(client, account, amount_minor):
    return client.post(
        "/transactions",
        json={
            "owner": OWNER,
            "account": account,
            "type": "DEPOSIT",
            "date": date.today().isoformat(),
            "amount_minor": amount_minor,
            "reason": "subscription",
        },
    )


def test_several_isas_of_each_kind_get_their_own_ids_and_names(client, tmp_path):
    kinds = ["stocks_and_shares", "cash", "cash", "stocks_and_shares"]

    created = [_create(client, isa_kind=kind) for kind in kinds]

    assert [r.status_code for r in created] == [201] * 4
    assert [(r.json()["account"], r.json()["display_name"]) for r in created] == [
        ("isa", "Stocks & Shares ISA"),
        ("isa-2", "Cash ISA"),
        ("isa-3", "Cash ISA 2"),
        ("isa-4", "Stocks & Shares ISA 2"),
    ]
    saved = json.loads((tmp_path / OWNER / "isa-3.json").read_text())
    assert saved["account_type"] == "isa-3"
    assert saved["isa_kind"] == "cash"
    assert saved["holdings"] == []


def test_adding_an_isa_leaves_existing_files_untouched(client, tmp_path):
    owner_dir = _legacy_owner(tmp_path)
    before = {name: (owner_dir / name).read_bytes() for name in ("isa.json", "ISA_transactions.json")}

    resp = _create(client, isa_kind="cash", display_name="  Rainy day  ")

    assert resp.status_code == 201
    assert resp.json()["account"] == "isa-2"
    assert resp.json()["display_name"] == "Rainy day"
    assert {name: (owner_dir / name).read_bytes() for name in before} == before


def test_first_account_without_kind_is_written_as_before(client, tmp_path):
    resp = _create(client)

    assert resp.json() == {"status": "created", "owner": OWNER, "account": "isa", "currency": "GBP"}
    saved = json.loads((tmp_path / OWNER / "isa.json").read_text())
    assert set(saved) == {"owner", "account_type", "currency", "last_updated", "holdings"}


def test_repeat_without_kind_is_still_rejected(client, tmp_path):
    _legacy_owner(tmp_path)

    resp = _create(client)

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Account already exists"


def test_ledger_without_account_file_keeps_its_id(client, tmp_path):
    owner_dir = _legacy_owner(tmp_path)
    _write(owner_dir / "ISA-2_transactions.json", {"owner": OWNER, "transactions": []})

    assert _create(client, isa_kind="cash").json()["account"] == "isa-3"


def test_taken_display_name_is_rejected(client):
    assert _create(client, isa_kind="cash", display_name="Savings pot").status_code == 201

    resp = _create(client, isa_kind="cash", display_name="savings POT")

    assert resp.status_code == 422
    assert "display name" in resp.json()["detail"]


@pytest.mark.parametrize(
    "body, status",
    [
        ({"account_type": "sipp", "isa_kind": "cash"}, 400),
        ({"account_type": "isa", "isa_kind": "bonds"}, 422),
        ({"account_type": "isa", "display_name": "x" * 61}, 422),
    ],
)
def test_invalid_requests_create_nothing(client, tmp_path, body, status):
    resp = client.post("/accounts", json={"owner": OWNER, **body})

    assert resp.status_code == status
    assert not list(tmp_path.glob(f"{OWNER}/*.json"))


@pytest.fixture
def global_isa(tmp_path_factory, monkeypatch):
    """A named ``isa.json`` held only in a global dataset apart from the writable store."""
    root = tmp_path_factory.mktemp("global")
    _write(root / OWNER / "isa.json", {"owner": OWNER, "display_name": "Shared pot", "holdings": []})
    monkeypatch.setattr(transactions, "_global_accounts_root", lambda: root)


def test_global_account_is_not_shadowed(client, tmp_path, global_isa):
    resp = _create(client)

    assert resp.status_code == 409
    assert not (tmp_path / OWNER / "isa.json").exists()
    assert _create(client, isa_kind="cash").json()["account"] == "isa-2"


def test_display_name_taken_in_global_dataset_is_rejected(client, global_isa):
    assert _create(client, isa_kind="cash", display_name="shared POT").status_code == 422


def test_account_can_be_created_without_a_global_dataset(client, monkeypatch):
    monkeypatch.setattr(transactions, "_global_accounts_root", lambda: None)

    assert _create(client).status_code == 201
    assert _create(client).status_code == 409


def test_file_that_appears_during_creation_is_not_truncated(tmp_path, monkeypatch):
    """The other request writes after any existence check this one could have made."""
    store = LocalAccountsStore(root=tmp_path)
    path = tmp_path / OWNER / "isa-2.json"
    _write(path, {"display_name": "First"})
    monkeypatch.setattr(type(path), "exists", lambda self, **_: False)

    assert store.create_document(OWNER, "isa-2.json", {"display_name": "Second"}) is False
    assert json.loads(path.read_text())["display_name"] == "First"


def test_failed_creation_leaves_no_file(tmp_path):
    store = LocalAccountsStore(root=tmp_path)

    with pytest.raises(TypeError):
        store.create_document(OWNER, "isa.json", {"unserialisable": object()})

    assert not (tmp_path / OWNER / "isa.json").exists()


@pytest.mark.parametrize("code", ["PreconditionFailed", "ConditionalRequestConflict", "AccessDenied"])
def test_s3_creation_is_conditional_on_the_object_being_new(code):
    client = Mock()
    store = S3AccountsStore(bucket="bucket", client=client)
    assert store.create_document(OWNER, "isa.json", {}) is True
    assert client.put_object.call_args.kwargs["IfNoneMatch"] == "*"
    client.put_object.side_effect = ClientError({"Error": {"Code": code}}, "PutObject")

    if code == "AccessDenied":
        with pytest.raises(ClientError):
            store.create_document(OWNER, "isa.json", {})
    else:
        assert store.create_document(OWNER, "isa.json", {}) is False


def test_account_claimed_meanwhile_is_not_overwritten(tmp_path):
    store = LocalAccountsStore(root=tmp_path)
    _write(tmp_path / OWNER / "isa-2.json", {"owner": OWNER, "display_name": "First"})

    with pytest.raises(Exception) as excinfo:
        transactions._write_new_account(store, OWNER, "isa-2", {"display_name": "Second"})

    assert excinfo.value.status_code == 409
    assert json.loads((tmp_path / OWNER / "isa-2.json").read_text())["display_name"] == "First"


def test_cash_and_trades_stay_with_the_account_they_were_posted_to(client, tmp_path):
    owner_dir = _legacy_owner(tmp_path)
    _create(client, isa_kind="cash")
    _create(client, isa_kind="stocks_and_shares", display_name="Second broker")

    assert _deposit(client, "isa-2", 25000).status_code == 201
    trade = client.post(
        "/transactions",
        json={
            "owner": OWNER,
            "account": "isa-3",
            "ticker": "VWRL.L",
            "date": date.today().isoformat(),
            "price_gbp": 10.0,
            "units": 3,
            "reason": "invest",
        },
    )
    assert trade.status_code == 201

    cash_isa = json.loads((owner_dir / "isa-2.json").read_text())
    broker_isa = json.loads((owner_dir / "isa-3.json").read_text())
    assert [(h["ticker"], h["units"]) for h in cash_isa["holdings"]] == [("CASH.GBP", 250.0)]
    assert [h["ticker"] for h in broker_isa["holdings"]] == ["VWRL.L"]
    # The rebuild keeps what the transactions cannot reproduce.
    assert (cash_isa["display_name"], cash_isa["isa_kind"]) == ("Cash ISA", "cash")
    assert broker_isa["display_name"] == "Second broker"
    listed = client.get("/transactions", params={"owner": OWNER, "account": "isa-2"}).json()
    assert [row["amount_minor"] for row in listed] == [25000]
    assert len(json.loads((owner_dir / "ISA_transactions.json").read_text())["transactions"]) == 1


def test_every_isa_counts_against_the_one_allowance(client, tmp_path):
    _legacy_owner(tmp_path)
    _create(client, isa_kind="cash")
    _deposit(client, "isa-2", 25000)

    rows = [tx for tx in transactions.load_all_transactions() if tx.owner == OWNER]

    assert isa_subscribed_minor(rows, date.today()) == 35000


def test_listings_name_new_accounts_and_leave_old_ones_as_they_were(client, tmp_path):
    _legacy_owner(tmp_path)
    _create(client, isa_kind="cash")

    owners = {row["owner"]: row for row in client.get("/owners").json()}
    portfolio = client.get(f"/portfolio/{OWNER}").json()
    saved = client.get("/holdings/manual", params={"owner": OWNER}).json()

    assert owners[OWNER]["account_labels"] == {"isa-2": "Cash ISA"}
    # Owners without a named account are listed as before.
    assert all("account_labels" not in row for name, row in owners.items() if name != OWNER)
    accounts = {a["account_type"]: a for a in portfolio["accounts"]}
    assert (accounts["isa-2"]["display_name"], accounts["isa-2"]["isa_kind"]) == ("Cash ISA", "cash")
    assert not accounts["ISA"].get("display_name")
    summaries = {a["account_type"]: a for a in saved["accounts"]}
    assert summaries["isa-2"]["display_name"] == "Cash ISA"
    assert "display_name" not in summaries["ISA"]


def test_account_id_and_name_helpers(tmp_path):
    assert next_account_id("isa", set()) == "isa"
    assert next_account_id("isa", {"isa", "isa-2"}) == "isa-3"
    assert default_display_name("cash", {"cash isa", "cash isa 2"}) == "Cash ISA 3"
    assert [account_type_group(t) for t in ("ISA-2", "isa-10", "ISA", "SIPP", "isa-old")] == [
        "ISA",
        "ISA",
        "ISA",
        "SIPP",
        "isa-old",
    ]
    _write(tmp_path / "isa.json", {"display_name": 5})
    (tmp_path / "isa-2.json").write_text("{not json", encoding="utf-8")
    _write(tmp_path / "isa-3.json", {"display_name": "Third"})
    assert read_display_names(tmp_path, ["isa", "isa-2", "ISA-3", "missing"]) == {"ISA-3": "Third"}
    assert read_display_names(None, ["isa"]) == {}
