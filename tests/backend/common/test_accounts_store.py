"""Tests for the pluggable writable accounts store (issue #4275)."""

from __future__ import annotations

import io
import json
import logging
from datetime import date
from pathlib import Path
from unittest import mock

import pytest

from backend.common import portfolio_loader
from backend.common.accounts_store import (
    WRITABLE_ACCOUNTS_PREFIX,
    LocalAccountsStore,
    S3AccountsStore,
)
from backend.common.approvals import save_approvals
from backend.common.data_loader import ResolvedPaths
from backend.common.user_config import save_user_config
from backend.config import config
from backend.logging_setup import sanitise_log_value

# ---------------------------------------------------------------------------
# LocalAccountsStore
# ---------------------------------------------------------------------------


def test_local_store_edit_creates_and_updates(tmp_path):
    store = LocalAccountsStore(root=tmp_path)

    with store.edit_document("alice", "isa.json", default={}) as data:
        data["holdings"] = [{"ticker": "AAA", "value_gbp": 100}]

    saved = json.loads((tmp_path / "alice" / "isa.json").read_text())
    assert saved["holdings"] == [{"ticker": "AAA", "value_gbp": 100}]

    with store.edit_document("alice", "isa.json", default={}) as data:
        data["holdings"].append({"ticker": "BBB", "value_gbp": 50})

    saved = json.loads((tmp_path / "alice" / "isa.json").read_text())
    assert len(saved["holdings"]) == 2


def test_local_store_edit_discards_new_file_on_error(tmp_path):
    store = LocalAccountsStore(root=tmp_path)
    file_path = tmp_path / "alice" / "isa.json"

    with pytest.raises(RuntimeError):
        with store.edit_document("alice", "isa.json", default={}) as data:
            data["holdings"] = [{"ticker": "AAA"}]
            raise RuntimeError("boom")

    assert not file_path.exists()


def test_local_store_coerces_non_dict_to_default(tmp_path):
    owner_dir = tmp_path / "alice"
    owner_dir.mkdir()
    (owner_dir / "isa.json").write_text("[1, 2, 3]")
    store = LocalAccountsStore(root=tmp_path)

    with store.edit_document("alice", "isa.json", default={"holdings": []}) as data:
        assert data == {"holdings": []}
        data["holdings"].append({"ticker": "AAA"})

    saved = json.loads((owner_dir / "isa.json").read_text())
    assert saved["holdings"] == [{"ticker": "AAA"}]


def test_local_store_ensure_owner_scaffolds_person(tmp_path):
    store = LocalAccountsStore(root=tmp_path)
    store.ensure_owner("alice")
    person = json.loads((tmp_path / "alice" / "person.json").read_text())
    assert person["owner"] == "alice"


def test_local_store_global_is_read_only(tmp_path):
    store = LocalAccountsStore(root=tmp_path, is_global=True)
    # ensure_owner must not scaffold against a read-only/global root.
    store.ensure_owner("alice")
    assert not (tmp_path / "alice").exists()


def test_local_store_none_root_lists_empty():
    store = LocalAccountsStore(root=None)
    assert store.list_owner_files("alice") == []
    assert store.owner_exists("alice") is False
    assert list(store.iter_transaction_documents()) == []


# ---------------------------------------------------------------------------
# S3AccountsStore (in-memory fake S3 client)
# ---------------------------------------------------------------------------


class _FakeS3:
    """Minimal in-memory stand-in for the boto3 S3 client surface used here."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    def get_object(self, Bucket: str, Key: str):  # noqa: N803 - boto3 kwarg names
        from botocore.exceptions import ClientError

        if Key not in self.objects:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        return {"Body": io.BytesIO(self.objects[Key])}

    def put_object(self, Bucket: str, Key: str, Body: bytes, **_kwargs):  # noqa: N803
        self.objects[Key] = Body

    def list_objects_v2(self, Bucket: str, Prefix: str, **_kwargs):  # noqa: N803
        contents = [{"Key": key} for key in sorted(self.objects) if key.startswith(Prefix)]
        return {"Contents": contents, "IsTruncated": False}


@pytest.fixture
def s3_store():
    fake = _FakeS3()
    store = S3AccountsStore(bucket="data-bucket", client=fake)
    return store, fake


def test_s3_store_write_uses_writable_prefix(s3_store):
    store, fake = s3_store
    with store.edit_document("alice", "isa.json", default={"holdings": []}) as data:
        data["holdings"].append({"ticker": "AAA", "value_gbp": 100})

    expected_key = f"{WRITABLE_ACCOUNTS_PREFIX}/alice/isa.json"
    assert expected_key in fake.objects
    # Never write under the read-only shared demo prefix.
    assert not any(k.startswith("accounts/") for k in fake.objects)

    stored = json.loads(fake.objects[expected_key].decode("utf-8"))
    assert stored["holdings"] == [{"ticker": "AAA", "value_gbp": 100}]


def test_s3_store_read_missing_returns_none(s3_store):
    store, _ = s3_store
    assert store.read_document("ghost", "isa.json") is None


def test_s3_store_edit_reads_existing_then_writes(s3_store):
    store, fake = s3_store
    with store.edit_document("alice", "isa.json", default={"holdings": []}) as data:
        data["holdings"].append({"ticker": "AAA"})
    with store.edit_document("alice", "isa.json", default={"holdings": []}) as data:
        assert data["holdings"] == [{"ticker": "AAA"}]
        data["holdings"].append({"ticker": "BBB"})

    stored = json.loads(fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alice/isa.json"].decode("utf-8"))
    assert [h["ticker"] for h in stored["holdings"]] == ["AAA", "BBB"]


def test_s3_store_list_and_iter(s3_store):
    store, _ = s3_store
    with store.edit_document("alice", "isa.json", default={}) as data:
        data["holdings"] = []
    with store.edit_document("alice", "isa_transactions.json", default={}) as data:
        data["account_type"] = "isa"
        data["transactions"] = [{"ticker": "AAA"}]

    assert set(store.list_owner_files("alice")) == {
        "isa.json",
        "isa_transactions.json",
    }
    assert store.owner_exists("alice") is True
    assert store.owner_exists("bob") is False

    docs = list(store.iter_transaction_documents())
    assert len(docs) == 1
    owner, account_raw, data = docs[0]
    assert owner == "alice"
    assert account_raw == "isa"
    assert data["transactions"] == [{"ticker": "AAA"}]


@pytest.mark.parametrize("store_kind", ["local", "s3"])
def test_list_owners(store_kind, tmp_path, s3_store):
    store = LocalAccountsStore(root=tmp_path) if store_kind == "local" else s3_store[0]
    for owner in ("bob", "alice"):
        with store.edit_document(owner, "isa.json", default={}) as data:
            data["holdings"] = []

    assert store.list_owners() == ["alice", "bob"]


def test_s3_store_ensure_owner_idempotent(s3_store):
    store, fake = s3_store
    store.ensure_owner("alice")
    assert f"{WRITABLE_ACCOUNTS_PREFIX}/alice/person.json" in fake.objects
    # Second call must not overwrite / error.
    store.ensure_owner("alice")
    raw = fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alice/person.json"]
    person = json.loads(raw.decode("utf-8"))
    assert person["owner"] == "alice"


# ---------------------------------------------------------------------------
# rebuild_portfolio
# ---------------------------------------------------------------------------


def test_local_store_rebuild_portfolio(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Local store rebuild creates <account>.json from its transactions."""
    accounts_dir = tmp_path / "accounts"
    accounts_dir.mkdir()
    owner_dir = accounts_dir / "alex"
    owner_dir.mkdir()

    # Patch resolve_paths so rebuild_account_holdings can resolve.
    resolved = ResolvedPaths(tmp_path, accounts_dir, tmp_path / "virtual")
    resolved.virtual_pf_root.mkdir(parents=True, exist_ok=True)

    def _fake_resolve(*args, **kwargs):
        return resolved

    # conftest enables offline_mode globally; disable it temporarily so
    # rebuild_account_holdings actually runs.
    monkeypatch.setattr(config, "offline_mode", False)

    # build_owner_portfolio is a heavy path-based operation that fetches
    # market data; stub it out so the test stays fast and deterministic.
    with (
        mock.patch.object(portfolio_loader, "resolve_paths", _fake_resolve),
        mock.patch(
            "backend.common.accounts_store.portfolio_mod.build_owner_portfolio",
            return_value={},
        ),
    ):
        tx_data = {
            "currency": "GBP",
            "transactions": [
                {"type": "BUY", "ticker": "ABC", "shares": 100_000_000, "date": "2024-01-10"},
            ],
        }
        (owner_dir / "isa_transactions.json").write_text(json.dumps(tx_data))

        store = LocalAccountsStore(root=accounts_dir)
        store.rebuild_portfolio("alex", "isa")

        holdings_path = owner_dir / "isa.json"
        assert holdings_path.exists()
        holdings = json.loads(holdings_path.read_text())
        assert holdings["owner"] == "alex"
        assert holdings["account_type"] == "ISA"
        assert len(holdings["holdings"]) == 1
        assert holdings["holdings"][0]["ticker"] == "ABC"


def test_s3_store_rebuild_portfolio(s3_store) -> None:
    """S3 store rebuild writes <account>.json from its transactions."""
    store, fake = s3_store

    # Seed a transaction document in the fake S3 store.
    tx_data = {
        "currency": "GBP",
        "transactions": [
            {"type": "BUY", "ticker": "ABC", "shares": 100_000_000, "date": "2024-01-10"},
            {"type": "DEPOSIT", "amount_minor": 5_000},
        ],
    }
    tx_key = f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa_transactions.json"
    fake.objects[tx_key] = json.dumps(tx_data).encode("utf-8")

    store.rebuild_portfolio("alex", "isa")

    holdings_key = f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa.json"
    assert holdings_key in fake.objects
    holdings = json.loads(fake.objects[holdings_key].decode("utf-8"))
    assert holdings["owner"] == "alex"
    assert holdings["account_type"] == "ISA"
    assert len(holdings["holdings"]) == 2  # ABC + CASH.GBP
    tickers = {h["ticker"] for h in holdings["holdings"]}
    assert tickers == {"ABC", "CASH.GBP"}


def test_s3_store_rebuild_portfolio_reads_a_mixed_case_transactions_file(s3_store) -> None:
    store, fake = s3_store
    tx_data = {"transactions": [{"type": "BUY", "ticker": "ABC", "units": 3, "date": "2024-01-10"}]}
    fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alex/ISA_transactions.json"] = json.dumps(tx_data).encode("utf-8")

    store.rebuild_portfolio("alex", "ISA")

    holdings = json.loads(fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa.json"].decode("utf-8"))
    assert [(h["ticker"], h["units"]) for h in holdings["holdings"]] == [("ABC", 3.0)]


@pytest.mark.parametrize("store_kind", ["local", "s3"])
def test_iter_transaction_documents_names_the_account_after_the_file(store_kind, tmp_path, s3_store):
    store = LocalAccountsStore(root=tmp_path) if store_kind == "local" else s3_store[0]
    with store.edit_document("alice", "isa_transactions.json", default={}) as data:
        data["account_type"] = "ISA"
        data["transactions"] = []

    assert [(owner, account) for owner, account, _ in store.iter_transaction_documents()] == [("alice", "isa")]


def test_s3_store_rebuild_portfolio_carries_forward_existing_holdings(s3_store) -> None:
    """S3 rebuild keeps value_gbp and computes cost basis instead of zeroing it."""
    store, fake = s3_store
    tx_data = {"transactions": [{"type": "BUY", "ticker": "ABC", "units": 10, "amount_minor": 12_345}]}
    existing = {"holdings": [{"ticker": "ABC", "units": 10, "value_gbp": 150.0, "cost_basis_gbp": 0.0}]}
    fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa_transactions.json"] = json.dumps(tx_data).encode("utf-8")
    fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa.json"] = json.dumps(existing).encode("utf-8")

    store.rebuild_portfolio("alex", "isa")

    holdings = json.loads(fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa.json"].decode("utf-8"))
    assert holdings["holdings"] == [{"ticker": "ABC", "units": 10, "value_gbp": 150.0, "cost_basis_gbp": 123.45}]


def test_local_rebuild_account_holdings_carries_forward_existing(tmp_path: Path) -> None:
    """The on-disk rebuild reads the current <account>.json before overwriting it."""
    owner_dir = tmp_path / "alex"
    owner_dir.mkdir()
    tx_data = {"transactions": [{"type": "TRANSFER_IN", "ticker": "OLD", "units": 5, "date": "2021-09-26"}]}
    existing = {"holdings": [{"ticker": "OLD", "units": 5, "value_gbp": 60.0, "cost_basis_gbp": 42.5}]}
    (owner_dir / "ISA_transactions.json").write_text(json.dumps(tx_data))
    (owner_dir / "isa.json").write_text(json.dumps(existing))

    portfolio_loader.rebuild_account_holdings("alex", "isa", tmp_path)

    saved = json.loads((owner_dir / "isa.json").read_text())
    assert saved["holdings"] == [
        {"ticker": "OLD", "units": 5, "value_gbp": 60.0, "cost_basis_gbp": 42.5, "acquired_date": "2021-09-26"}
    ]


def test_s3_store_rebuild_portfolio_missing_transactions(s3_store, caplog: pytest.LogCaptureFixture) -> None:
    """S3 rebuild warns and returns early when no transaction document exists."""
    store, _ = s3_store
    caplog.set_level(logging.WARNING, logger="accounts_store")

    store.rebuild_portfolio("ghost", "isa")

    assert "no transaction document" in caplog.text


def test_local_store_rebuild_portfolio_none_root(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Local rebuild warns when root is None."""
    store = LocalAccountsStore(root=None)
    caplog.set_level(logging.WARNING, logger="accounts_store")

    store.rebuild_portfolio("alex", "isa")

    assert "no local root" in caplog.text


# S3AccountsStore — full write-then-read integration (issue #4316)
# ---------------------------------------------------------------------------


class TestS3Integration:
    """Integration tests for the complete write-then-read cycle against
    ``S3AccountsStore``, exercising the actual production code paths that
    ``create_manual_holding`` and ``list_manual_holdings`` depend on."""

    @staticmethod
    def _fresh_store():
        """Return ``(S3AccountsStore, _FakeS3)`` with a clean bucket."""
        fake = _FakeS3()
        store = S3AccountsStore(bucket="data-bucket", client=fake)
        return store, fake

    def test_write_then_read_cycle_ensure_owner_and_holdings(self):
        """Simulates the production write-then-read cycle:

        1. ``ensure_owner`` scaffolds the owner under the writable prefix.
        2. Write a manual holding document via ``edit_document`` (the same
           primitive that ``_locked_account_holdings_data`` / ``create_manual_holding``
           uses).
        3. Read it back via ``read_document`` (the same primitive that
           ``list_manual_holdings`` uses).
        4. Verify ``list_owner_files`` surfaces the expected files.
        """
        store, fake = self._fresh_store()
        owner = "test@example.com"
        account_slug = "isa"

        # 1. Scaffold the owner under the writable prefix.
        store.ensure_owner(owner)
        assert f"{WRITABLE_ACCOUNTS_PREFIX}/{owner}/person.json" in fake.objects

        # 2. Write a manual holding document (mirrors ``_locked_account_holdings_data``).
        holding = {"ticker": "AAPL", "units": 10, "price": 150.0}
        with store.edit_document(owner, f"{account_slug}.json", default={}, trailing_newline=True) as data:
            data["owner"] = owner
            data["account_type"] = account_slug
            data["currency"] = "GBP"
            holdings = data.setdefault("holdings", [])
            holdings.append(holding)

        # 3. Read back via ``read_document`` and verify data integrity.
        doc = store.read_document(owner, f"{account_slug}.json")
        assert doc is not None
        assert doc["owner"] == owner
        assert doc["account_type"] == account_slug
        assert doc["currency"] == "GBP"
        assert isinstance(doc["holdings"], list)
        assert len(doc["holdings"]) == 1
        assert doc["holdings"][0] == {"ticker": "AAPL", "units": 10, "price": 150.0}

        # 4. ``list_owner_files`` surfaces the expected non-metadata files.
        files = store.list_owner_files(owner)
        assert f"{account_slug}.json" in files
        assert "person.json" in files

    def test_write_then_read_cycle_multiple_accounts(self):
        """Two different accounts for the same owner: each is independently
        readable and holds its own holdings list."""
        store, _ = self._fresh_store()
        owner = "user@example.com"

        store.ensure_owner(owner)

        # Write to account "isa".
        with store.edit_document(owner, "isa.json", default={}, trailing_newline=True) as data:
            data["holdings"] = [{"ticker": "VWRL", "units": 50, "price": 90.0}]

        # Write to account "sipp".
        with store.edit_document(owner, "sipp.json", default={}, trailing_newline=True) as data:
            data["holdings"] = [{"ticker": "AGGU", "units": 200, "price": 5.0}]

        # Read back each independently.
        isa = store.read_document(owner, "isa.json")
        assert isa is not None
        assert len(isa["holdings"]) == 1
        assert isa["holdings"][0]["ticker"] == "VWRL"

        sipp = store.read_document(owner, "sipp.json")
        assert sipp is not None
        assert len(sipp["holdings"]) == 1
        assert sipp["holdings"][0]["ticker"] == "AGGU"

    def test_write_then_read_cycle_update_existing_holding(self):
        """Updating an existing holding (replacing by ticker) and reading back
        should reflect the new value, not a duplicate entry."""
        store, _ = self._fresh_store()
        owner = "trader@example.com"
        account_slug = "gia"

        store.ensure_owner(owner)

        # Initial write.
        with store.edit_document(owner, f"{account_slug}.json", default={}, trailing_newline=True) as data:
            data["holdings"] = [{"ticker": "MSFT", "units": 20, "price": 300.0}]

        doc = store.read_document(owner, f"{account_slug}.json")
        assert doc is not None
        assert len(doc["holdings"]) == 1
        assert doc["holdings"][0]["ticker"] == "MSFT"

        # Update: replace MSFT holding.
        with store.edit_document(owner, f"{account_slug}.json", default={}, trailing_newline=True) as data:
            holdings = data.setdefault("holdings", [])
            ticker = "MSFT"
            new_holding = {"ticker": ticker, "units": 25, "price": 310.0}
            for i, existing in enumerate(holdings):
                if existing.get("ticker") == ticker:
                    holdings[i] = new_holding
                    break
            else:
                holdings.append(new_holding)

        # Verify update, not duplicate.
        doc = store.read_document(owner, f"{account_slug}.json")
        assert doc is not None
        assert len(doc["holdings"]) == 1
        assert doc["holdings"][0] == {"ticker": "MSFT", "units": 25, "price": 310.0}

    def test_write_then_read_cycle_multiple_owners_isolated(self):
        """Holdings written under one owner must not leak into another owner."""
        store, _ = self._fresh_store()

        store.ensure_owner("alice")
        store.ensure_owner("bob")

        with store.edit_document("alice", "isa.json", default={}, trailing_newline=True) as data:
            data["holdings"] = [{"ticker": "AAPL", "units": 10, "price": 150.0}]

        with store.edit_document("bob", "isa.json", default={}, trailing_newline=True) as data:
            data["holdings"] = [{"ticker": "TSLA", "units": 5, "price": 250.0}]

        alice = store.read_document("alice", "isa.json")
        assert alice is not None
        assert alice["holdings"][0]["ticker"] == "AAPL"

        bob = store.read_document("bob", "isa.json")
        assert bob is not None
        assert bob["holdings"][0]["ticker"] == "TSLA"

        # Each owner's file list is scoped to their own S3 prefix — a third
        # owner that was never written to must have an empty file list.
        assert store.list_owner_files("alice") != []
        assert store.list_owner_files("bob") != []
        assert store.list_owner_files("charlie") == []

    def test_ensure_owner_is_idempotent_under_integration(self):
        """Calling ``ensure_owner`` multiple times must not overwrite or
        corrupt existing data."""
        store, _ = self._fresh_store()
        owner = "user@example.com"

        store.ensure_owner(owner)
        store.ensure_owner(owner)

        # Write holdings after multiple ensure_owner calls.
        with store.edit_document(owner, "isa.json", default={}, trailing_newline=True) as data:
            data["holdings"] = [{"ticker": "GOOG", "units": 3, "price": 140.0}]

        doc = store.read_document(owner, "isa.json")
        assert doc is not None
        assert doc["holdings"][0]["ticker"] == "GOOG"

        # Calling ensure_owner again must not nuke the written holdings.
        store.ensure_owner(owner)
        doc = store.read_document(owner, "isa.json")
        assert doc is not None
        assert doc["holdings"][0]["ticker"] == "GOOG"


# ---------------------------------------------------------------------------
# Log injection sanitisation (issue #4562, CWE-117)
# ---------------------------------------------------------------------------


def test_accounts_store_uses_shared_sanitiser():
    """accounts_store must delegate to the shared sanitiser, not a local copy."""
    import backend.common.accounts_store as accounts_store_mod

    assert accounts_store_mod.sanitise_log_value is sanitise_log_value
    assert sanitise_log_value("evil\nINJECTED") == "evilINJECTED"


def _assert_no_injected_newlines(caplog: pytest.LogCaptureFixture) -> None:
    """Assert that no log record's formatted message contains a bare CR or LF."""
    for record in caplog.records:
        msg = record.getMessage()
        assert "\n" not in msg, f"Log injection found in record: {msg!r}"
        assert "\r" not in msg, f"Log injection found in record: {msg!r}"


def test_s3_read_document_log_injection_stripped(caplog: pytest.LogCaptureFixture) -> None:
    """A malicious owner with newlines must not produce injected log lines."""
    from botocore.exceptions import ClientError

    class _ErrorS3:
        def get_object(self, Bucket, Key):  # noqa: N803
            raise ClientError({"Error": {"Code": "ServiceUnavailable"}}, "GetObject")

    store = S3AccountsStore(bucket="b", client=_ErrorS3())
    caplog.set_level(logging.WARNING, logger="accounts_store")

    store.read_document("evil\nINJECTED", "isa.json")

    # sanitisation strips the newline; "evil\nINJECTED" becomes "evilINJECTED" in the log
    _assert_no_injected_newlines(caplog)
    assert caplog.records  # at least one warning was emitted


def test_s3_rebuild_portfolio_log_injection_stripped(caplog: pytest.LogCaptureFixture) -> None:
    """Malicious owner/account values must not appear as bare newlines in the log."""
    store = S3AccountsStore(bucket="b", client=_FakeS3())
    caplog.set_level(logging.WARNING, logger="accounts_store")

    store.rebuild_portfolio("evil\nINJECTED", "isa\nFAKE")

    _assert_no_injected_newlines(caplog)
    assert caplog.records


def test_s3_iter_keys_log_injection_stripped(caplog: pytest.LogCaptureFixture) -> None:
    """A malicious S3 prefix must not produce injected log lines."""
    from botocore.exceptions import BotoCoreError

    class _FailS3(_FakeS3):
        def list_objects_v2(self, Bucket, Prefix, **_):  # noqa: N803
            raise BotoCoreError()

    store = S3AccountsStore(bucket="b", client=_FailS3())
    caplog.set_level(logging.WARNING, logger="accounts_store")

    # list_owner_files calls _iter_keys with an owner-controlled prefix
    store.list_owner_files("evil\nINJECTED")

    _assert_no_injected_newlines(caplog)
    assert caplog.records


# ---------------------------------------------------------------------------
# Group-portfolio cache invalidation on write
# ---------------------------------------------------------------------------
#
# The cache added in backend/common/portfolio_cache.py has a 60s TTL, so
# without these hooks a user who adds a position would keep seeing the
# pre-write totals on the next page load. Each test seeds the cache, performs
# a write through the store, and asserts the entry is gone.


def _seed_group_portfolio_cache():
    from backend.common import portfolio_cache

    portfolio_cache.cached_group_portfolio("all", None, lambda: {"slug": "all", "accounts": []})
    return portfolio_cache


def test_local_store_edit_invalidates_group_portfolio_cache(tmp_path):
    portfolio_cache = _seed_group_portfolio_cache()
    builds = []

    store = LocalAccountsStore(root=tmp_path)
    with store.edit_document("alice", "isa.json", default={}) as data:
        data["holdings"] = [{"ticker": "AAA", "value_gbp": 100}]

    portfolio_cache.cached_group_portfolio("all", None, lambda: builds.append(1) or {"slug": "all"})
    assert builds == [1]


def test_local_store_edit_keeps_cache_when_the_write_is_abandoned(tmp_path):
    portfolio_cache = _seed_group_portfolio_cache()
    builds = []

    store = LocalAccountsStore(root=tmp_path)
    with pytest.raises(RuntimeError):
        with store.edit_document("alice", "isa.json", default={}) as data:
            data["holdings"] = [{"ticker": "AAA"}]
            raise RuntimeError("boom")

    # Nothing was committed, so there is nothing to invalidate -- dropping the
    # cache here would turn every failed write into a 10.7s rebuild.
    portfolio_cache.cached_group_portfolio("all", None, lambda: builds.append(1) or {"slug": "all"})
    assert builds == []


def test_local_store_rebuild_portfolio_invalidates_group_portfolio_cache(tmp_path, monkeypatch):
    portfolio_cache = _seed_group_portfolio_cache()
    builds = []

    monkeypatch.setattr(portfolio_loader, "rebuild_account_holdings", lambda *a, **k: {})
    monkeypatch.setattr("backend.common.portfolio.build_owner_portfolio", lambda *a, **k: None)

    store = LocalAccountsStore(root=tmp_path)
    store.rebuild_portfolio("alice", "isa")

    portfolio_cache.cached_group_portfolio("all", None, lambda: builds.append(1) or {"slug": "all"})
    assert builds == [1]


def test_s3_store_put_invalidates_group_portfolio_cache():
    portfolio_cache = _seed_group_portfolio_cache()
    builds = []

    store = S3AccountsStore(bucket="test-bucket")
    with mock.patch.object(S3AccountsStore, "_s3", return_value=mock.MagicMock()):
        store._put_document("alice", "isa.json", {"holdings": []})

    portfolio_cache.cached_group_portfolio("all", None, lambda: builds.append(1) or {"slug": "all"})
    assert builds == [1]


def test_local_store_rebuild_portfolio_invalidates_cache_when_the_rebuild_fails(tmp_path, monkeypatch):
    portfolio_cache = _seed_group_portfolio_cache()
    builds = []

    def _missing(*_a, **_k):
        raise FileNotFoundError("no transactions")

    monkeypatch.setattr(portfolio_loader, "rebuild_account_holdings", _missing)

    store = LocalAccountsStore(root=tmp_path)
    store.rebuild_portfolio("alice", "isa")

    # The finally block runs on the FileNotFoundError path too (#7664).
    portfolio_cache.cached_group_portfolio("all", None, lambda: builds.append(1) or {"slug": "all"})
    assert builds == [1]


def test_save_approvals_invalidates_group_portfolio_cache(tmp_path):
    (tmp_path / "alice").mkdir()
    portfolio_cache = _seed_group_portfolio_cache()
    builds = []

    save_approvals("alice", {"AAA.L": date(2026, 1, 2)}, tmp_path)

    # Approvals feed enrich_holding, so the cached group portfolio is stale (#7664).
    portfolio_cache.cached_group_portfolio("all", None, lambda: builds.append(1) or {"slug": "all"})
    assert builds == [1]


def test_save_user_config_invalidates_group_portfolio_cache(tmp_path):
    (tmp_path / "alice").mkdir()
    portfolio_cache = _seed_group_portfolio_cache()
    builds = []

    save_user_config("alice", {"hold_days_min": 10}, tmp_path)

    # Hold-day and exemption rules feed enrich_holding too (#7664).
    portfolio_cache.cached_group_portfolio("all", None, lambda: builds.append(1) or {"slug": "all"})
    assert builds == [1]


# ---------------------------------------------------------------------------
# Deleting documents and owners (#11615)
# ---------------------------------------------------------------------------


class _FakeS3WithDelete(_FakeS3):
    """Adds the delete calls; ``refuse`` makes ``delete_objects`` report an error."""

    def __init__(self, refuse: bool = False) -> None:
        super().__init__()
        self.refuse = refuse
        self.batches: list[int] = []

    def delete_object(self, Bucket: str, Key: str):  # noqa: N803
        self.objects.pop(Key, None)

    def delete_objects(self, Bucket: str, Delete: dict):  # noqa: N803
        self.batches.append(len(Delete["Objects"]))
        if self.refuse:
            return {"Errors": [{"Code": "AccessDenied"}]}
        for item in Delete["Objects"]:
            self.objects.pop(item["Key"], None)
        return {}


@pytest.fixture
def invalidations(monkeypatch):
    calls: list[bool] = []
    monkeypatch.setattr("backend.common.accounts_store.invalidate_group_portfolios", lambda: calls.append(True))
    return calls


def test_s3_store_delete_document(invalidations):
    fake = _FakeS3WithDelete()
    store = S3AccountsStore(bucket="data-bucket", client=fake)
    store.ensure_owner("alice")
    invalidations.clear()

    assert store.delete_document("alice", "isa.json") is False
    assert invalidations == []
    assert store.delete_document("alice", "person.json") is True
    assert fake.objects == {}
    assert invalidations == [True]


def test_s3_store_delete_owner_batches_and_leaves_others(invalidations):
    fake = _FakeS3WithDelete()
    store = S3AccountsStore(bucket="data-bucket", client=fake)
    fake.objects = {f"{WRITABLE_ACCOUNTS_PREFIX}/alice/{i}.json": b"{}" for i in range(1001)}
    other = f"{WRITABLE_ACCOUNTS_PREFIX}/alice-2/person.json"
    fake.objects[other] = b"{}"

    assert store.delete_owner("alice") is True
    assert fake.batches == [1000, 1]
    assert list(fake.objects) == [other]
    assert invalidations == [True]
    assert store.delete_owner("alice") is False


def test_s3_store_delete_owner_raises_when_s3_refuses(invalidations):
    fake = _FakeS3WithDelete(refuse=True)
    store = S3AccountsStore(bucket="data-bucket", client=fake)
    fake.objects = {f"{WRITABLE_ACCOUNTS_PREFIX}/alice/person.json": b"{}"}

    with pytest.raises(RuntimeError, match="AccessDenied"):
        store.delete_owner("alice")
    assert invalidations == []


def test_local_store_deletes_document_and_owner(tmp_path, invalidations):
    store = LocalAccountsStore(root=tmp_path)
    store.ensure_owner("alice")
    invalidations.clear()

    assert store.delete_document("alice", "isa.json") is False
    assert store.delete_document("alice", "person.json") is True
    assert store.delete_owner("alice") is True
    assert store.delete_owner("alice") is False
    assert invalidations == [True, True]


@pytest.mark.parametrize("root_kind", ["global", "unconfigured"])
def test_local_store_refuses_to_delete_without_a_writable_root(tmp_path, root_kind):
    (tmp_path / "alice").mkdir()
    (tmp_path / "alice" / "person.json").write_text("{}", encoding="utf-8")
    store = (
        LocalAccountsStore(root=tmp_path, is_global=True) if root_kind == "global" else LocalAccountsStore(root=None)
    )

    assert store.delete_document("alice", "person.json") is False
    assert store.delete_owner("alice") is False
    assert (tmp_path / "alice" / "person.json").exists()


@pytest.mark.parametrize("previous", ["2025-01-31", None])
def test_s3_store_rebuild_portfolio_can_keep_last_updated(s3_store, previous) -> None:
    """#12075: a rebuild the owner did not ask for leaves the date alone."""
    store, fake = s3_store
    tx_data = {"transactions": [{"type": "BUY", "ticker": "ABC", "units": 3, "date": "2024-01-10"}]}
    fake.objects[f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa_transactions.json"] = json.dumps(tx_data).encode("utf-8")
    existing = {"holdings": [], **({"last_updated": previous} if previous else {})}
    key = f"{WRITABLE_ACCOUNTS_PREFIX}/alex/isa.json"
    fake.objects[key] = json.dumps(existing).encode("utf-8")

    store.rebuild_portfolio("alex", "isa", keep_last_updated=True)

    assert json.loads(fake.objects[key].decode("utf-8")).get("last_updated") == previous


@pytest.mark.parametrize("previous", ["2025-01-31", None])
def test_local_store_rebuild_portfolio_can_keep_last_updated(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, previous
) -> None:
    """#12075: the local store leaves the date alone too."""
    owner_dir = tmp_path / "accounts" / "alex"
    owner_dir.mkdir(parents=True)
    resolved = ResolvedPaths(tmp_path, owner_dir.parent, tmp_path / "virtual")
    monkeypatch.setattr(config, "offline_mode", False)
    monkeypatch.setattr(portfolio_loader, "resolve_paths", lambda *args, **kwargs: resolved)
    monkeypatch.setattr("backend.common.accounts_store.portfolio_mod.build_owner_portfolio", lambda *a, **k: {})
    tx_data = {"transactions": [{"type": "BUY", "ticker": "ABC", "units": 3, "date": "2024-01-10"}]}
    (owner_dir / "isa_transactions.json").write_text(json.dumps(tx_data))
    existing = {"holdings": [], **({"last_updated": previous} if previous else {})}
    (owner_dir / "isa.json").write_text(json.dumps(existing))

    LocalAccountsStore(root=owner_dir.parent).rebuild_portfolio("alex", "isa", keep_last_updated=True)

    rebuilt = json.loads((owner_dir / "isa.json").read_text())
    assert [h["ticker"] for h in rebuilt["holdings"]] == ["ABC"]
    assert rebuilt.get("last_updated") == previous
