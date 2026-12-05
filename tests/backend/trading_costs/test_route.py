"""``GET /trading-costs/{owner}`` over the synthetic demo data root."""

import shutil
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.common import instruments
from backend.config import config
from backend.routes.trading_costs import router
from backend.trading_costs import tariffs

DEMO = Path(__file__).resolve().parents[2] / "fixtures" / "trading_costs_demo"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config, "disable_auth", True)
    monkeypatch.setattr(config, "app_env", "local")
    monkeypatch.setattr(config, "data_root", DEMO)
    monkeypatch.setattr(config, "accounts_root", DEMO / "accounts")
    instruments.get_instrument_meta.cache_clear()
    app = FastAPI()
    app.include_router(router)
    yield TestClient(app)
    instruments.get_instrument_meta.cache_clear()


def test_the_demo_owner_gets_costs_coverage_and_a_sourced_replay(client):
    response = client.get("/trading-costs/trade-demo")

    assert response.status_code == 200
    body = response.json()
    assert body["totals"]["trades"] == 9
    assert body["totals"]["trades_without_fees"] == 1
    parts = [body["totals"][key] or 0 for key in ("dealing_gbp", "stamp_duty_gbp", "fx_charge_gbp")]
    assert sum(parts) == pytest.approx(body["totals"]["total_gbp"])
    assert body["spread"] == {"status": "not_measured"}
    assert body["tariff_origin"] == "bundled"
    assert len(body["platforms"]) >= 4
    for platform in body["platforms"]:
        assert all(source["source_url"] and source["as_of"] for source in platform["tariffs"])


def test_an_account_file_not_named_after_its_type_keeps_its_provider(client, monkeypatch, tmp_path):
    root = tmp_path / "data"
    shutil.copytree(DEMO, root)
    owner = root / "accounts" / "trade-demo"
    (owner / "isa.json").rename(owner / "main.json")
    (owner / "isa_transactions.json").rename(owner / "main_transactions.json")
    monkeypatch.setattr(config, "data_root", root)
    monkeypatch.setattr(config, "accounts_root", root / "accounts")

    trades = client.get("/trading-costs/trade-demo").json()["trades"]

    renamed = [trade for trade in trades if trade["account"] == "main"]
    assert renamed
    assert all(trade["account_type"] == "ISA" for trade in renamed)
    assert all(trade["own_tariff"]["reason"] != "platform_unknown" for trade in renamed)


def test_an_unknown_owner_is_404(client):
    assert client.get("/trading-costs/nobody-here").status_code == 404


def test_an_unusable_tariff_file_is_reported(client, monkeypatch, tmp_path):
    monkeypatch.setattr(tariffs, "BUNDLED_TARIFF_PATH", tmp_path / "missing.json")

    assert client.get("/trading-costs/trade-demo").status_code == 500


def test_the_application_registers_the_route():
    from backend.app import create_app

    assert "/trading-costs/{owner}" in create_app().openapi()["paths"]
