"""AWS read paths overlay ``writable-accounts/`` on ``accounts/`` (#11560)."""

from __future__ import annotations

import io
import json
from typing import Any, Dict

import pytest
from botocore.exceptions import ClientError
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import auth
from backend.common import data_loader
from backend.common import portfolio as portfolio_mod
from backend.common.data_providers import (
    PLOTS_PREFIX,
    WRITABLE_PLOTS_PREFIX,
    MissingData,
    ProviderUnavailable,
    S3DataProvider,
)
from backend.config import config
from backend.routes import portfolio as portfolio_routes
from backend.routes import transactions as transactions_routes

BUCKET = "data-bucket"


class _FakeS3:
    """The slice of the S3 client API the account read and write paths use."""

    def __init__(self, documents: Dict[str, Any]) -> None:
        self.objects = {key: json.dumps(doc).encode("utf-8") for key, doc in documents.items()}
        self.denied: set[str] = set()

    def get_object(self, *, Bucket: str, Key: str) -> Dict[str, Any]:
        if Key in self.denied:
            raise ClientError({"Error": {"Code": "AccessDenied"}}, "GetObject")
        if Key not in self.objects:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        return {"Body": io.BytesIO(self.objects[Key])}

    def put_object(self, *, Bucket: str, Key: str, Body: bytes, **_: Any) -> None:
        self.objects[Key] = Body

    def list_objects_v2(self, *, Bucket: str, Prefix: str, **_: Any) -> Dict[str, Any]:
        return {"Contents": [{"Key": key} for key in sorted(self.objects) if key.startswith(Prefix)]}

    def under(self, prefix: str) -> Dict[str, bytes]:
        return {key: body for key, body in self.objects.items() if key.startswith(prefix)}


def _account(owner: str, account_type: str, currency: str = "GBP") -> Dict[str, Any]:
    return {"owner": owner, "account_type": account_type, "currency": currency, "holdings": []}


@pytest.fixture()
def s3(monkeypatch: pytest.MonkeyPatch) -> _FakeS3:
    fake = _FakeS3(
        {
            # alex: a shared account, replaced by a writable copy for "sipp".
            f"{PLOTS_PREFIX}alex/person.json": {"owner": "alex", "email": "alex@example.com"},
            f"{PLOTS_PREFIX}alex/ISA.json": _account("alex", "ISA"),
            f"{PLOTS_PREFIX}alex/sipp.json": _account("alex", "sipp"),
            f"{WRITABLE_PLOTS_PREFIX}alex/sipp.json": _account("alex", "sipp", "USD"),
            f"{WRITABLE_PLOTS_PREFIX}alex/gia.json": _account("alex", "gia"),
            # The scaffold ensure_owner writes: empty identity.
            f"{WRITABLE_PLOTS_PREFIX}alex/person.json": {"owner": "alex", "email": "", "viewers": []},
            # sam exists only in the writable store.
            f"{WRITABLE_PLOTS_PREFIX}sam/person.json": {"owner": "sam", "email": "sam@example.com"},
            f"{WRITABLE_PLOTS_PREFIX}sam/isa.json": _account("sam", "isa"),
            f"{WRITABLE_PLOTS_PREFIX}sam/isa_transactions.json": {"transactions": []},
        }
    )
    monkeypatch.setattr("boto3.client", lambda *_args, **_kwargs: fake)
    monkeypatch.setattr(config, "app_env", "aws")
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "enforce_owner_access", False)
    monkeypatch.setattr(config, "allowed_emails", [])
    monkeypatch.setenv(data_loader.DATA_BUCKET_ENV, BUCKET)
    return fake


def _accounts_by_owner() -> Dict[str, list[str]]:
    return {row.owner: sorted(row.accounts) for row in data_loader.list_plots()}


def test_list_plots_merges_both_prefixes_per_account(s3: _FakeS3) -> None:
    assert _accounts_by_owner() == {"alex": ["ISA", "gia", "sipp"], "sam": ["isa"]}


def test_load_account_prefers_the_writable_copy(s3: _FakeS3) -> None:
    assert data_loader.load_account("alex", "sipp")["currency"] == "USD"
    assert data_loader.load_account("alex", "ISA")["account_type"] == "ISA"
    assert data_loader.load_account("sam", "isa")["owner"] == "sam"
    with pytest.raises(MissingData):
        data_loader.load_account("sam", "sipp")


def test_load_account_finds_the_lower_case_writable_copy(s3: _FakeS3) -> None:
    s3.put_object(Bucket=BUCKET, Key=f"{WRITABLE_PLOTS_PREFIX}alex/isa.json", Body=b'{"currency": "EUR"}')

    assert data_loader.load_account("alex", "ISA") == {"currency": "EUR"}
    assert _accounts_by_owner()["alex"] == ["ISA", "gia", "sipp"]


def test_unreadable_writable_copy_is_not_replaced_by_the_shared_one(s3: _FakeS3) -> None:
    s3.denied.add(f"{WRITABLE_PLOTS_PREFIX}alex/sipp.json")

    with pytest.raises(ProviderUnavailable):
        S3DataProvider().load_account("alex", "sipp")


@pytest.mark.parametrize(
    ("owner", "email"),
    [("alex", "alex@example.com"), ("sam", "sam@example.com")],
)
def test_person_metadata_uses_the_writable_copy_only_without_a_shared_one(s3: _FakeS3, owner: str, email: str) -> None:
    assert data_loader.load_person_meta(owner)["email"] == email
    assert data_loader.load_person_metadata(owner).email == email


def test_person_metadata_missing_from_both_prefixes(s3: _FakeS3) -> None:
    assert data_loader.load_person_meta("nobody") == {}
    with pytest.raises(ClientError) as excinfo:
        data_loader.load_person_metadata("nobody")
    assert excinfo.value.response["Error"]["Code"] == "NoSuchKey"


def test_person_metadata_reports_an_unreadable_writable_copy(s3: _FakeS3) -> None:
    s3.denied.add(f"{WRITABLE_PLOTS_PREFIX}sam/person.json")

    with pytest.raises(ClientError) as excinfo:
        data_loader.load_person_metadata("sam")
    assert excinfo.value.response["Error"]["Code"] == "AccessDenied"


def test_allowed_emails_includes_writable_only_owners(s3: _FakeS3) -> None:
    assert auth._allowed_emails() == {"alex@example.com", "sam@example.com"}


def test_account_created_through_the_api_is_listed_and_loaded(s3: _FakeS3, tmp_path) -> None:
    shared = s3.under(PLOTS_PREFIX)
    app = FastAPI()
    app.state.accounts_root = tmp_path
    app.include_router(transactions_routes.router)
    app.include_router(portfolio_routes.router)
    app.dependency_overrides[auth.get_active_user] = lambda: None
    app.dependency_overrides[auth.get_owner_check_identity] = lambda: None
    client = TestClient(app)

    created = client.post("/accounts", json={"owner": "jo", "account_type": "isa"})
    owners = client.get("/owners")
    portfolio = client.get("/portfolio/jo")

    assert created.status_code == 201, created.text
    assert owners.status_code == 200, owners.text
    assert "isa" in next(row for row in owners.json() if row["owner"] == "jo")["accounts"]
    assert portfolio.status_code == 200, portfolio.text
    assert [account["account_type"] for account in portfolio.json()["accounts"]] == ["isa"]
    assert s3.under(PLOTS_PREFIX) == shared


def test_missing_owner_directory_still_raises_outside_aws(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.setattr(config, "app_env", "local")

    with pytest.raises(FileNotFoundError):
        portfolio_mod._owner_rules("jo", tmp_path)
