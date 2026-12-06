"""Account providers: the shared list, accounts referring to it, and its URLs (#11643)."""

import hashlib
import io
import json
from datetime import date

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.common import account_providers as account_providers_common
from backend.common.account_providers import (
    PROVIDERS_FILE,
    ProvidersBusyError,
    clean_provider_url,
    confirm_provider,
    discard_unused_provider,
    ensure_provider,
    ensure_provider_with_status,
    new_provider_id,
    read_providers,
    update_providers,
)
from backend.common.accounts_store import S3AccountsStore
from backend.common.conditional_store import FileStore, PreconditionFailed
from backend.config import config
from backend.routes import account_providers as provider_routes
from backend.routes import transactions as transactions_routes

TODAY = date.today().isoformat()


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.fixture
def accounts_root(tmp_path):
    """Two household users; one account has a provider baked into its display name only."""
    root = tmp_path / "accounts"
    for owner in ("alice", "bob"):
        _write(root / owner / "person.json", {"owner": owner, "holdings": [], "viewers": []})
    _write(
        root / "alice" / "sipp.json",
        {"owner": "alice", "account_type": "SIPP", "display_name": "Acme SIPP", "holdings": []},
    )
    return root


@pytest.fixture
def client(accounts_root, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", accounts_root)
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    return TestClient(create_app())


def _create_account(client, owner, **fields):
    return client.post("/accounts", json={"owner": owner, "account_type": "brokerage", **fields})


def _providers(client):
    return client.get("/account-providers").json()["providers"]


def test_new_name_on_an_account_adds_a_provider_and_references_it(client, accounts_root):
    response = _create_account(client, "alice", provider="  Example Bank ")

    assert response.status_code == 201
    assert response.json()["provider_id"] == "example-bank"
    assert _read(accounts_root / "alice" / "brokerage.json")["provider_id"] == "example-bank"
    assert _providers(client) == [{"id": "example-bank", "name": "Example Bank"}]


def test_existing_provider_is_shared_across_users_ignoring_case(client, accounts_root):
    _create_account(client, "alice", provider="Example Bank")

    response = _create_account(client, "bob", provider="example bank")

    assert response.json()["provider_id"] == "example-bank"
    assert len(_providers(client)) == 1


@pytest.mark.parametrize("account_type", ["sipp", "savings"])
def test_every_account_type_takes_a_provider(client, accounts_root, account_type):
    response = client.post("/accounts", json={"owner": "bob", "account_type": account_type, "provider": "Example Bank"})

    assert response.status_code == 201
    assert response.json()["provider_id"] == "example-bank"


def test_rejected_account_adds_no_provider(client, accounts_root):
    response = client.post("/accounts", json={"owner": "alice", "account_type": "sipp", "provider": "Example Bank"})

    assert response.status_code == 409
    assert not (accounts_root / PROVIDERS_FILE).exists()


def test_account_without_provider_is_stored_as_before(client, accounts_root):
    _create_account(client, "alice")

    assert "provider_id" not in _read(accounts_root / "alice" / "brokerage.json")
    assert not (accounts_root / PROVIDERS_FILE).exists()


def test_edit_sets_keeps_and_clears_the_provider(client, accounts_root):
    path = accounts_root / "alice" / "sipp.json"

    assert client.patch("/accounts/alice/sipp", json={"provider": "Example Bank"}).status_code == 200
    assert _read(path)["provider_id"] == "example-bank"
    assert _read(path)["display_name"] == "Acme SIPP"

    client.patch("/accounts/alice/sipp", json={"display_name": "Pension"})
    assert _read(path)["provider_id"] == "example-bank"

    client.patch("/accounts/alice/sipp", json={"provider": ""})
    assert "provider_id" not in _read(path)


def test_rejected_edit_adds_no_provider(client, accounts_root):
    response = client.patch("/accounts/alice/sipp", json={"isa_kind": "cash", "provider": "Example Bank"})

    assert response.status_code == 400
    assert not (accounts_root / PROVIDERS_FILE).exists()


def test_provider_survives_a_transaction_rebuild_and_reaches_the_portfolio(client, accounts_root):
    _create_account(client, "alice", provider="Example Bank")
    cash = {
        "owner": "alice",
        "account": "brokerage",
        "date": TODAY,
        "type": "DEPOSIT",
        "amount_minor": 10_000,
        "reason": "test deposit",
    }

    assert client.post("/transactions", json=cash).status_code == 201

    assert _read(accounts_root / "alice" / "brokerage.json")["provider_id"] == "example-bank"
    accounts = client.get("/portfolio/alice").json()["accounts"]
    assert [a.get("provider_id") for a in accounts if a["account_type"].lower() == "brokerage"] == ["example-bank"]


def test_existing_account_files_are_not_rewritten_by_reading(client, accounts_root):
    before = (accounts_root / "alice" / "sipp.json").read_bytes()

    client.get("/account-providers")
    client.get("/portfolio/alice")

    assert (accounts_root / "alice" / "sipp.json").read_bytes() == before


def test_rename_and_url_apply_to_the_same_id(client, accounts_root):
    _create_account(client, "alice", provider="Example Bank")

    response = client.patch(
        "/account-providers/example-bank", json={"name": "Example Platform", "url": "https://example.com/login"}
    )

    assert response.json() == {"id": "example-bank", "name": "Example Platform", "url": "https://example.com/login"}
    assert _read(accounts_root / "alice" / "brokerage.json")["provider_id"] == "example-bank"
    assert _providers(client) == [response.json()]

    cleared = client.patch("/account-providers/example-bank", json={"url": ""})
    assert cleared.json() == {"id": "example-bank", "name": "Example Platform"}


def test_create_and_clashing_names(client):
    assert client.post("/account-providers", json={"name": "Beta", "url": "http://beta.example"}).status_code == 201
    assert client.post("/account-providers", json={"name": "alpha"}).status_code == 201

    assert [p["name"] for p in _providers(client)] == ["alpha", "Beta"]
    assert client.post("/account-providers", json={"name": "BETA"}).status_code == 409
    assert client.patch("/account-providers/alpha", json={"name": "beta"}).status_code == 409
    assert client.patch("/account-providers/alpha", json={"name": "Alpha"}).status_code == 200
    assert client.post("/account-providers", json={"name": "   "}).status_code == 422
    assert client.patch("/account-providers/missing", json={"name": "x"}).status_code == 404
    assert client.delete("/account-providers/missing").status_code == 404


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "JavaScript://example.com/%0aalert(1)",
        "data:text/html,hi",
        "ftp://example.com",
        "//example.com",
        "example.com",
        "https://",
        "https://user:secret@example.com",
        "https://exa mple.com",
        "https://example.com\\@evil.example",
        "https://example.com:port",
        "https://[broken",
    ],
)
def test_only_plain_web_urls_are_accepted(client, url):
    assert client.post("/account-providers", json={"name": "Bad", "url": url}).status_code == 422
    assert _providers(client) == []


@pytest.mark.parametrize("url", ["http://example.com", "HTTPS://Example.com:8443/a?b=c#d"])
def test_web_urls_are_kept_as_typed(url):
    assert clean_provider_url(f"  {url} ") == url


def test_hand_edited_unsafe_url_is_not_returned(client, accounts_root):
    _write(accounts_root / PROVIDERS_FILE, {"providers": [{"id": "x", "name": "X", "url": "javascript:alert(1)"}]})

    assert _providers(client) == [{"id": "x", "name": "X"}]


def test_unreadable_provider_file_is_left_alone(client, accounts_root):
    path = accounts_root / PROVIDERS_FILE
    path.write_text("{broken", encoding="utf-8")

    response = client.post("/account-providers", json={"name": "Example Bank"})

    assert response.status_code == 500
    assert path.read_text(encoding="utf-8") == "{broken"


def test_provider_in_use_cannot_be_removed(client, accounts_root):
    _create_account(client, "alice", provider="Example Bank")
    _create_account(client, "bob", provider="Example Bank")

    refused = client.delete("/account-providers/example-bank")

    assert refused.status_code == 409
    assert "used by 2 accounts" in refused.json()["detail"]
    assert len(_providers(client)) == 1

    client.patch("/accounts/alice/brokerage", json={"provider": ""})
    client.delete("/accounts/bob/brokerage")
    assert client.delete("/account-providers/example-bank").status_code == 200
    assert _providers(client) == []


def test_managing_the_list_is_admin_only_outside_local_dev(client, monkeypatch):
    monkeypatch.setattr(config, "app_env", "test")
    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    monkeypatch.setattr(config, "allowed_emails", [])

    assert client.post("/account-providers", json={"name": "Example Bank"}).status_code == 403
    assert client.patch("/account-providers/x", json={"name": "y"}).status_code == 403
    assert client.delete("/account-providers/x").status_code == 403


def test_provider_ids_are_unique_slugs():
    assert new_provider_id("Example & Co.", set()) == "example-co"
    assert new_provider_id("Example Co", {"example-co"}) == "example-co-2"
    assert new_provider_id("???", set()) == "provider"


class _FakeS3:
    """Enough of the S3 client for one root document: get and conditional put."""

    def __init__(self):
        self.objects = {}
        self.before_put = []

    @staticmethod
    def _etag(body):
        return hashlib.md5(body).hexdigest()

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        body = self.objects[Key]
        return {"Body": io.BytesIO(body), "ETag": self._etag(body)}

    def put_object(self, Bucket, Key, Body, ContentType, IfNoneMatch=None, IfMatch=None):
        if self.before_put:
            self.before_put.pop(0)()
        held = self.objects.get(Key)
        if (IfNoneMatch and held is not None) or (IfMatch and (held is None or self._etag(held) != IfMatch)):
            raise ClientError({"Error": {"Code": "PreconditionFailed"}}, "PutObject")
        self.objects[Key] = Body


def _s3_store():
    fake = _FakeS3()
    return fake, S3AccountsStore(bucket="b", client=fake)


def _ids(store):
    return [p["id"] for p in read_providers(store)]


def test_s3_list_lives_at_the_root_of_the_writable_prefix():
    fake, store = _s3_store()

    assert ensure_provider(store, "Example Bank")["id"] == "example-bank"
    assert ensure_provider(store, "Other")["id"] == "other"

    assert list(fake.objects) == [f"writable-accounts/{PROVIDERS_FILE}"]
    assert _ids(store) == ["example-bank", "other"]


@pytest.mark.parametrize("already_saved", [False, True])
def test_a_concurrent_addition_is_not_lost(already_saved):
    fake, store = _s3_store()
    if already_saved:
        ensure_provider(store, "First")
    # Another writer saves between this one's read and its write.
    fake.before_put.append(lambda: ensure_provider(store, "Rival"))

    ensure_provider(store, "Mine")

    assert {"rival", "mine"} <= set(_ids(store))


def test_confirming_always_changes_the_stored_list():
    fake, store = _s3_store()
    provider = ensure_provider(store, "Example Bank")
    before = dict(fake.objects)

    confirm_provider(store, provider)

    assert fake.objects != before
    assert _ids(store) == ["example-bank"]


def test_confirming_restores_a_provider_removed_meanwhile():
    _, store = _s3_store()
    provider = ensure_provider(store, "Example Bank")
    update_providers(store, lambda entries: entries.clear())

    confirm_provider(store, provider)

    assert read_providers(store) == [provider]


def test_removal_recounts_when_an_account_takes_the_provider_meanwhile(client, accounts_root, monkeypatch):
    client.post("/account-providers", json={"name": "Example Bank"})
    count = provider_routes._accounts_using
    calls = []

    def count_then_lose_the_race(store, provider_id):
        used = count(store, provider_id)
        if not calls:
            _create_account(client, "alice", provider="Example Bank")
        calls.append(used)
        return used

    monkeypatch.setattr(provider_routes, "_accounts_using", count_then_lose_the_race)

    response = client.delete("/account-providers/example-bank")

    assert response.status_code == 409
    assert calls == [0, 1]
    assert [p["id"] for p in _providers(client)] == ["example-bank"]


def test_a_list_that_keeps_changing_is_not_overwritten(client, monkeypatch):
    def lose(self, key, data, *, expect_tag):
        raise PreconditionFailed()

    monkeypatch.setattr(FileStore, "write", lose)

    assert client.post("/account-providers", json={"name": "Example Bank"}).status_code == 409


def test_patch_keeps_an_omitted_url_and_rejects_a_blank_name(client):
    client.post("/account-providers", json={"name": "Example Bank", "url": "https://example.com"})

    renamed = client.patch("/account-providers/example-bank", json={"name": "Renamed"})

    assert renamed.json()["url"] == "https://example.com"
    assert client.patch("/account-providers/example-bank", json={"name": "  "}).status_code == 422


def test_patch_rejects_a_null_url_and_keeps_the_stored_one(client):
    client.post("/account-providers", json={"name": "Example Bank", "url": "https://example.com"})

    refused = client.patch("/account-providers/example-bank", json={"url": None})

    assert refused.status_code == 422
    assert '""' in refused.json()["detail"]
    assert _providers(client)[0]["url"] == "https://example.com"
    # null is refused for url even alongside a valid rename, which is then not applied either.
    assert client.patch("/account-providers/example-bank", json={"name": "Renamed", "url": None}).status_code == 422
    assert _providers(client)[0]["name"] == "Example Bank"
    # null for name still means "leave unchanged".
    assert client.patch("/account-providers/example-bank", json={"name": None}).status_code == 200


class _Boom(RuntimeError):
    pass


class _FailsWhenIterated:
    def __iter__(self):
        raise _Boom("account write failed")


def test_failed_account_edit_leaves_no_orphan_provider(client, accounts_root, monkeypatch):
    monkeypatch.setattr(transactions_routes, "METADATA_FIELDS", _FailsWhenIterated())

    with pytest.raises(_Boom):
        client.patch("/accounts/alice/sipp", json={"provider": "Example Bank"})

    assert _providers(client) == []
    assert "provider_id" not in _read(accounts_root / "alice" / "sipp.json")


def test_failed_account_edit_keeps_a_provider_that_already_existed(client, accounts_root, monkeypatch):
    client.post("/account-providers", json={"name": "Example Bank"})
    monkeypatch.setattr(transactions_routes, "METADATA_FIELDS", _FailsWhenIterated())

    with pytest.raises(_Boom):
        client.patch("/accounts/alice/sipp", json={"provider": "Example Bank"})

    assert [p["id"] for p in _providers(client)] == ["example-bank"]


def test_discarding_keeps_a_provider_an_account_uses():
    _, store = _s3_store()
    provider, created = ensure_provider_with_status(store, "Example Bank")
    assert created is True
    assert ensure_provider_with_status(store, "example bank") == (provider, False)

    discard_unused_provider(store, provider, lambda _store, _id: 1)
    assert _ids(store) == ["example-bank"]

    discard_unused_provider(store, provider, lambda _store, _id: 0)
    assert _ids(store) == []


def test_discarding_a_provider_that_is_already_gone_is_a_no_op():
    _, store = _s3_store()
    provider = ensure_provider(store, "Example Bank")
    update_providers(store, lambda entries: entries.clear())

    def never_asked(_store, _provider_id):
        raise AssertionError("no provider to count")

    discard_unused_provider(store, provider, never_asked)

    assert _ids(store) == []


def test_a_failed_discard_is_logged_and_does_not_hide_the_original_error(client, accounts_root, monkeypatch, caplog):
    monkeypatch.setattr(transactions_routes, "METADATA_FIELDS", _FailsWhenIterated())

    def busy(store, change):
        raise ProvidersBusyError("busy")

    real = account_providers_common.update_providers
    calls = []

    def fail_only_the_discard(store, change):
        calls.append(change)
        return real(store, change) if len(calls) == 1 else busy(store, change)

    monkeypatch.setattr(account_providers_common, "update_providers", fail_only_the_discard)

    with caplog.at_level("WARNING"), pytest.raises(_Boom):
        client.patch("/accounts/alice/sipp", json={"provider": "Example Bank"})

    assert "Could not remove unused provider example-bank" in caplog.text
