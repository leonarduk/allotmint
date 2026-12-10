"""Interest settings on an account, and the interest they generate (#11617)."""

import json
from datetime import date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.bots import runs
from backend.bots.registry import BotRunContext
from backend.common import ledger_performance as lp
from backend.common.accounts_store import LocalAccountsStore
from backend.config import config
from backend.interest import accrual
from backend.interest.bot import InterestGeneratorBot
from backend.interest.generate import (
    ALREADY_BOOKED,
    BOOKED,
    PREVIEWED,
    SKIP_CASH_NOT_IN_LEDGER,
    SKIP_NO_BALANCE,
    SKIP_REAL_INTEREST,
    SKIP_ROUNDS_TO_ZERO,
    SKIPPED,
    InterestError,
    account_documents,
    book_entry,
    generate_interest,
)

OWNER = "alice"
ACCOUNT = "isa"
DEPOSIT_MINOR = 100_000
RATE_PCT = 4.25
# A past date and a day inside the period it closes (interest day 5), for tests
# whose rows must fall in the period whatever day the suite runs on.
AS_OF = "2026-03-20"
IN_PERIOD = "2026-03-04"


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2), encoding="utf-8")


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _ledger(owner_dir):
    return _read(owner_dir / f"{ACCOUNT}_transactions.json")["transactions"]


def _seed(owner_dir, *, rate=RATE_PCT, day=5, transactions=None):
    """An ISA with a cash deposit, and the interest settings the test needs."""
    settings = {}
    if rate is not None:
        settings["interest_rate"] = str(rate)
    if day is not None:
        settings["interest_day"] = str(day)
    _write(
        owner_dir / f"{ACCOUNT}.json",
        {"owner": OWNER, "account_type": "ISA", "currency": "GBP", "holdings": [], **settings},
    )
    _write(
        owner_dir / f"{ACCOUNT}_transactions.json",
        {
            "owner": OWNER,
            "account_type": "ISA",
            "transactions": (
                transactions
                if transactions is not None
                else [
                    {
                        "type": "DEPOSIT",
                        "date": (date.today() - timedelta(days=60)).isoformat(),
                        "amount_minor": DEPOSIT_MINOR,
                        "currency": "GBP",
                    }
                ]
            ),
        },
    )


@pytest.fixture
def owner_dir(tmp_path):
    root = tmp_path / OWNER
    _write(root / "person.json", {"owner": OWNER, "holdings": [], "viewers": []})
    return root


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "accounts_root", tmp_path)
    monkeypatch.setattr(config, "disable_auth", True)
    return TestClient(create_app())


@pytest.fixture
def store(tmp_path):
    return LocalAccountsStore(root=tmp_path)


def _generate(client, **body):
    return client.post(f"/accounts/{OWNER}/{ACCOUNT}/interest/generate", json=body)


# ─────────────────────────── accrual rules ───────────────────────────


def test_period_ends_on_the_chosen_day_of_the_month():
    period = accrual.interest_period(date(2026, 12, 5), 5)

    assert (period.start, period.end) == (date(2026, 11, 5), date(2026, 12, 5))
    assert (period.key, period.days) == ("2026-12", 30)


def test_a_late_run_books_the_day_it_missed_not_a_partial_period():
    period = accrual.interest_period(date(2026, 12, 3), 5)

    assert (period.start, period.end) == (date(2026, 10, 5), date(2026, 11, 5))
    assert period.key == "2026-11"


def test_without_a_chosen_day_the_period_is_the_month_to_date():
    period = accrual.interest_period(date(2026, 12, 3), None)

    assert (period.start, period.end, period.days) == (date(2026, 11, 30), date(2026, 12, 3), 3)
    # Statement interest dated on the 1st is inside the month it covers.
    assert period.covers("2026-12-01")
    assert not period.covers("2026-11-30")


def test_interest_is_simple_on_the_balance_over_a_365_day_year():
    assert accrual.compute_interest_minor(100_000, 4.25, 365) == 4_250
    assert accrual.compute_interest_minor(100_000, 4.25, 30) == 349
    assert accrual.compute_interest_minor(0, 4.25, 30) == 0


def test_settings_tolerate_numbers_and_junk():
    assert accrual.interest_settings({"interest_rate": 4.25, "interest_day": "5"}) == accrual.InterestSettings(4.25, 5)
    assert accrual.interest_settings({"interest_rate": "n/a", "interest_day": 31}) == accrual.InterestSettings(
        None, None
    )


def test_a_generated_row_does_not_count_as_booked_interest():
    period = accrual.interest_period(date(2026, 12, 5), 5)
    row = accrual.generated_interest_entry(
        account=ACCOUNT, period=period, rate_pct=RATE_PCT, amount_minor=349, currency="GBP"
    )

    assert accrual.is_generated_interest(row)
    assert accrual.find_booked_interest([row], period) is None
    assert accrual.find_generated_interest([row], period) == 0


def test_rates_and_days_outside_their_bounds_are_rejected():
    for rate in (0, -1, 25.5):
        with pytest.raises(accrual.InterestSettingsError):
            accrual.validate_rate(rate)
    for day in (0, 29, 31):
        with pytest.raises(accrual.InterestSettingsError):
            accrual.validate_day(day)


# ─────────────────────────── account settings ───────────────────────────


def test_account_stores_its_interest_rate_and_day(client, owner_dir):
    _seed(owner_dir, rate=None, day=None)

    resp = client.patch(f"/accounts/{OWNER}/{ACCOUNT}", json={"interest_rate": 4.25, "interest_day": 5})

    assert resp.status_code == 200
    assert resp.json()["interest_rate"] == "4.25"
    assert resp.json()["interest_day"] == "5"
    stored = _read(owner_dir / f"{ACCOUNT}.json")
    assert (stored["interest_rate"], stored["interest_day"]) == ("4.25", "5")


def test_settings_survive_a_name_change_and_clear_on_null(client, owner_dir):
    _seed(owner_dir)
    client.patch(f"/accounts/{OWNER}/{ACCOUNT}", json={"display_name": "Rainy day"})

    assert _read(owner_dir / f"{ACCOUNT}.json")["interest_rate"] == "4.25"

    resp = client.patch(f"/accounts/{OWNER}/{ACCOUNT}", json={"interest_rate": None})

    assert resp.status_code == 200
    assert "interest_rate" not in _read(owner_dir / f"{ACCOUNT}.json")
    assert _read(owner_dir / f"{ACCOUNT}.json")["interest_day"] == "5"


@pytest.mark.parametrize(
    "body", [{"interest_rate": 0}, {"interest_rate": 30}, {"interest_day": 31}, {"interest_day": 0}]
)
def test_out_of_range_settings_are_rejected(client, owner_dir, body):
    _seed(owner_dir, rate=None, day=None)

    resp = client.patch(f"/accounts/{OWNER}/{ACCOUNT}", json=body)

    assert resp.status_code == 422
    assert "interest" not in _read(owner_dir / f"{ACCOUNT}.json")


def test_a_new_account_is_created_with_its_interest_settings(client, owner_dir):
    resp = client.post(
        "/accounts", json={"owner": OWNER, "account_type": "savings", "interest_rate": 4.25, "interest_day": 5}
    )

    assert resp.status_code == 201
    assert (resp.json()["interest_rate"], resp.json()["interest_day"]) == ("4.25", "5")
    stored = _read(owner_dir / "savings.json")
    assert (stored["interest_rate"], stored["interest_day"]) == ("4.25", "5")


def test_a_new_account_without_interest_settings_stores_none(client, owner_dir):
    resp = client.post("/accounts", json={"owner": OWNER, "account_type": "savings", "interest_rate": None})

    assert resp.status_code == 201
    stored = _read(owner_dir / "savings.json")
    assert "interest_rate" not in stored and "interest_day" not in stored


@pytest.mark.parametrize(
    "body", [{"interest_rate": 0}, {"interest_rate": 30}, {"interest_day": 31}, {"interest_day": 0}]
)
def test_a_new_account_rejects_out_of_range_interest(client, owner_dir, body):
    resp = client.post("/accounts", json={"owner": OWNER, "account_type": "savings", **body})

    assert resp.status_code == 422
    assert not (owner_dir / "savings.json").exists()


def test_accounts_without_settings_are_unchanged(client, owner_dir):
    _seed(owner_dir, rate=None, day=None)

    resp = client.get(f"/portfolio/{OWNER}")

    assert resp.status_code == 200
    account = next(a for a in resp.json()["accounts"] if a["account_type"].lower() == ACCOUNT)
    assert "interest_rate" not in account and "interest_day" not in account


# ─────────────────────────── generation ───────────────────────────


def test_generate_books_one_clearly_marked_interest_row(client, owner_dir):
    _seed(owner_dir)

    resp = _generate(client)
    body = resp.json()

    assert resp.status_code == 200
    assert body["status"] == BOOKED
    assert body["amount_minor"] == round(DEPOSIT_MINOR * RATE_PCT / 100 * body["days"] / 365)
    rows = _ledger(owner_dir)
    booked = rows[-1]
    assert booked["type"] == "INTEREST"
    assert booked["kind"] == "interest"
    assert booked["amount_minor"] == body["amount_minor"]
    assert booked["generated_interest"] is True
    assert booked["generated_interest_rate"] == RATE_PCT
    assert booked["generated_interest_period"] == body["period"]
    assert "generated" in booked["reason"]
    assert body["transaction_id"].endswith(f":{len(rows) - 1}")


def test_booking_from_the_account_page_is_the_interest_bots_last_run(client, owner_dir):
    _seed(owner_dir)
    assert _generate(client, dry_run=True).json()["status"] == PREVIEWED
    assert runs.list_runs("interest-generator") == []

    booked = _generate(client).json()
    _generate(client)  # already booked: the first run stands

    last = {b["id"]: b for b in client.get("/bots").json()}["interest-generator"]["last_run"]
    assert (last["status"], last["owner"]) == ("ok", OWNER)
    assert last["summary"] == "Booked interest on 1 account for 1 owner"
    assert last["report"]["booked"][0]["period"] == booked["period"]
    assert len(runs.list_runs("interest-generator")) == 1


def test_generating_the_same_period_twice_books_it_once(client, owner_dir):
    _seed(owner_dir)
    first = _generate(client).json()

    second = _generate(client, rate=RATE_PCT + 1).json()

    assert second["status"] == ALREADY_BOOKED
    assert second["period"] == first["period"]
    # The booked row describes the period, whatever rate the second call asked for.
    booked = ("amount_minor", "balance_minor", "rate_pct", "transaction_id")
    assert [second[key] for key in booked] == [first[key] for key in booked]
    assert second["amount_minor"] > 0 and second["balance_minor"] > 0
    assert len([row for row in _ledger(owner_dir) if row.get("generated_interest")]) == 1


def test_real_interest_already_recorded_wins(client, owner_dir):
    _seed(owner_dir, transactions=[{"type": "INTEREST", "date": IN_PERIOD, "amount_minor": 900}])

    body = _generate(client, date=AS_OF).json()

    assert body["status"] == SKIPPED
    assert body["skip_reason"] == SKIP_REAL_INTEREST
    assert (body["balance_minor"], body["amount_minor"]) == (900, 0)
    assert len(_ledger(owner_dir)) == 1


def test_a_balance_that_earns_nothing_is_skipped(client, owner_dir):
    _seed(owner_dir, transactions=[{"type": "WITHDRAWAL", "date": IN_PERIOD, "amount_minor": 5_000}])

    body = _generate(client, date=AS_OF).json()

    assert (body["status"], body["skip_reason"]) == (SKIPPED, SKIP_NO_BALANCE)
    assert len(_ledger(owner_dir)) == 1


def test_dry_run_previews_without_writing(client, owner_dir):
    _seed(owner_dir)

    body = _generate(client, dry_run=True).json()

    assert body["status"] == PREVIEWED
    assert body["amount_minor"] > 0
    assert len(_ledger(owner_dir)) == 1


def test_a_rate_can_be_given_for_one_booking(client, owner_dir):
    _seed(owner_dir, rate=None)

    body = _generate(client, rate=2.0).json()

    assert body["status"] == BOOKED
    assert body["rate_pct"] == 2.0
    assert _ledger(owner_dir)[-1]["generated_interest_rate"] == 2.0


def test_generating_without_a_rate_is_a_400(client, owner_dir):
    _seed(owner_dir, rate=None)

    resp = _generate(client)

    assert resp.status_code == 400
    assert "interest rate" in resp.json()["detail"]


def test_unknown_account_and_future_dates_are_rejected(client, owner_dir):
    _seed(owner_dir)

    unknown = client.post(f"/accounts/{OWNER}/nope/interest/generate", json={})
    # Three days out: one day of slack allows a browser clock ahead of the server's.
    future = _generate(client, date=(date.today() + timedelta(days=3)).isoformat())

    assert unknown.status_code == 404
    assert future.status_code == 400


def test_cash_the_ledger_knows_nothing_of_is_reported_not_accrued(client, owner_dir):
    _seed(owner_dir, transactions=[])
    document = _read(owner_dir / f"{ACCOUNT}.json")
    document["holdings"] = [{"ticker": "CASH.GBP", "units": 500.0}]
    _write(owner_dir / f"{ACCOUNT}.json", document)

    body = _generate(client).json()

    assert (body["status"], body["skip_reason"]) == (SKIPPED, SKIP_CASH_NOT_IN_LEDGER)
    assert _ledger(owner_dir) == []
    assert _read(owner_dir / f"{ACCOUNT}.json")["holdings"] == document["holdings"]


def test_unreadable_cash_units_do_not_fail_the_generation(client, owner_dir):
    _seed(owner_dir, transactions=[])
    document = _read(owner_dir / f"{ACCOUNT}.json")
    document["holdings"] = [{"ticker": "CASH.GBP", "units": "n/a"}]
    _write(owner_dir / f"{ACCOUNT}.json", document)

    resp = _generate(client)

    assert resp.status_code == 200
    assert (resp.json()["status"], resp.json()["skip_reason"]) == (SKIPPED, SKIP_NO_BALANCE)


@pytest.mark.parametrize("generated", [True, False])
def test_a_period_covered_while_waiting_to_write_is_not_booked_again(store, owner_dir, generated):
    _seed(owner_dir)
    period = accrual.interest_period(date.today(), 5)
    entry = accrual.generated_interest_entry(
        account=ACCOUNT, period=period, rate_pct=RATE_PCT, amount_minor=349, currency="GBP"
    )
    # What the other writer appended after this one passed the unlocked check.
    other = entry if generated else {"type": "INTEREST", "date": period.end.isoformat(), "amount_minor": 900}
    document = _read(owner_dir / f"{ACCOUNT}_transactions.json")
    document["transactions"].append(other)
    _write(owner_dir / f"{ACCOUNT}_transactions.json", document)

    index, appended = book_entry(store, OWNER, ACCOUNT, entry, period)

    assert (index, appended) == (1, False)
    assert len(_ledger(owner_dir)) == 2


def test_a_failed_rebuild_removes_the_generated_row(store, owner_dir, monkeypatch):
    _seed(owner_dir)
    period = accrual.interest_period(date.today(), 5)
    entry = accrual.generated_interest_entry(
        account=ACCOUNT, period=period, rate_pct=RATE_PCT, amount_minor=349, currency="GBP"
    )

    def fail(owner, account):
        raise RuntimeError("rebuild failed")

    monkeypatch.setattr(store, "rebuild_portfolio", fail)

    with pytest.raises(RuntimeError):
        book_entry(store, OWNER, ACCOUNT, entry, period)

    assert [row["type"] for row in _ledger(owner_dir)] == ["DEPOSIT"]


def test_generated_interest_is_return_not_a_contribution():
    period = accrual.interest_period(date(2026, 2, 5), 5)
    entry = accrual.generated_interest_entry(
        account=ACCOUNT, period=period, rate_pct=RATE_PCT, amount_minor=3_000, currency="GBP"
    )
    deposit = {"type": "DEPOSIT", "date": "2026-01-05", "amount_minor": DEPOSIT_MINOR}
    ledger = lp.AccountLedger(ACCOUNT, [deposit, entry], True)

    perf = lp.build_ledger_performance([ledger], date(2026, 2, 27), price_loader=lambda *_: None)

    assert lp.chained_return(perf.returns, None, date(2026, 2, 27)) == pytest.approx(30 / 1000)
    assert perf.flows.sum() == pytest.approx(1000.0)


# ─────────────────────────── provenance ───────────────────────────


def test_transaction_listing_keeps_the_provenance(client, owner_dir):
    _seed(owner_dir)
    period = _generate(client).json()["period"]

    rows = client.get("/transactions", params={"owner": OWNER}).json()

    marked = [row for row in rows if row["generated_interest"]]
    assert [(row["generated_interest_rate"], row["generated_interest_period"]) for row in marked] == [
        (RATE_PCT, period)
    ]
    assert len(rows) == 2


def test_manual_entry_cannot_claim_to_be_generated(client, owner_dir):
    _seed(owner_dir)

    resp = client.post(
        "/transactions",
        json={
            "owner": OWNER,
            "account": ACCOUNT,
            "date": date.today().isoformat(),
            "type": "INTEREST",
            "amount_minor": 100,
            "reason": "hand typed",
            "generated_interest": True,
        },
    )

    assert resp.status_code == 422
    assert len(_ledger(owner_dir)) == 1


def test_edit_keeps_the_generated_marker(client, owner_dir):
    _seed(owner_dir)
    tx_id = _generate(client).json()["transaction_id"]

    resp = client.put(
        f"/transactions/{tx_id}",
        json={"owner": OWNER, "account": ACCOUNT, "reason": "edited", "comments": "checked"},
    )

    assert resp.status_code == 200, resp.text
    row = _ledger(owner_dir)[-1]
    assert row["generated_interest"] is True
    assert row["comments"] == "checked"
    assert resp.json()["generated_interest"] is True


def test_edit_cannot_strip_the_generated_marker(client, owner_dir):
    _seed(owner_dir)
    tx_id = _generate(client).json()["transaction_id"]

    resp = client.put(
        f"/transactions/{tx_id}",
        json={"owner": OWNER, "account": ACCOUNT, "reason": "edited", "generated_interest": False},
    )

    assert resp.status_code == 422
    assert _ledger(owner_dir)[-1]["generated_interest"] is True


# ─────────────────────────── scheduled run ───────────────────────────


def _run_day():
    """Today, pulled back to the 28th: the latest day an account can book interest on."""
    today = date.today()
    return today.replace(day=min(today.day, 28))


def _context():
    return BotRunContext(
        run_id="run-1",
        bot_id="interest-generator",
        trigger="schedule",
        started_at=datetime.combine(_run_day(), datetime.min.time()),
    )


def test_bot_books_only_accounts_whose_day_is_today(store, owner_dir, monkeypatch):
    _seed(owner_dir, day=_run_day().day)
    _write(owner_dir / "sipp.json", {"owner": OWNER, "account_type": "SIPP", "currency": "GBP", "holdings": []})
    monkeypatch.setattr("backend.common.accounts_store.resolve_store_without_request", lambda: store)

    result = InterestGeneratorBot().run(_context(), InterestGeneratorBot().default_settings())

    assert result.status == "ok"
    assert len(result.report["booked"]) == 1
    assert len([row for row in _ledger(owner_dir) if row.get("generated_interest")]) == 1


def test_bot_skips_an_account_whose_day_is_not_today(store, owner_dir, monkeypatch):
    other_day = 1 if _run_day().day != 1 else 2
    _seed(owner_dir, day=other_day)
    monkeypatch.setattr("backend.common.accounts_store.resolve_store_without_request", lambda: store)

    result = InterestGeneratorBot().run(_context(), InterestGeneratorBot().default_settings())

    assert result.report["booked"] == []
    assert len(_ledger(owner_dir)) == 1


def test_a_second_run_in_the_same_period_books_nothing(store, owner_dir, monkeypatch):
    _seed(owner_dir, day=_run_day().day)
    monkeypatch.setattr("backend.common.accounts_store.resolve_store_without_request", lambda: store)
    bot = InterestGeneratorBot()

    bot.run(_context(), bot.default_settings())
    again = bot.run(_context(), bot.default_settings())

    assert again.report["booked"] == []
    assert len([row for row in _ledger(owner_dir) if row.get("generated_interest")]) == 1


def test_the_bot_looks_only_at_account_files(store, owner_dir):
    _seed(owner_dir)
    for name in ("person.json", "approval_requests.json", "pension_forecast.json"):
        _write(owner_dir / name, {})

    assert account_documents(store, OWNER) == [ACCOUNT]


# ─────────────────────────── edge cases ───────────────────────────


@pytest.mark.parametrize("value", [True, 0, 29, "5"])
def test_unusable_interest_days_are_rejected(value):
    with pytest.raises(accrual.InterestSettingsError):
        accrual.validate_day(value)


def test_values_that_are_not_dates_or_numbers_are_unset():
    assert accrual.validate_day(5) == 5
    assert accrual.parse_iso_date(date(2026, 12, 1)) == date(2026, 12, 1)
    assert [accrual.parse_iso_date(value) for value in (None, "2026", "not-a-date!")] == [None, None, None]
    assert accrual.interest_settings({"interest_rate": True, "interest_day": True}) == accrual.InterestSettings()
    assert accrual.interest_settings({"interest_rate": [4], "interest_day": "x"}) == accrual.InterestSettings()


@pytest.mark.parametrize("rate,day", [(30, 5), ("junk", None)])
def test_an_unusable_stored_rate_cannot_be_booked(client, owner_dir, rate, day):
    _seed(owner_dir, rate=rate, day=day)

    assert _generate(client).status_code == 400


def test_a_balance_whose_interest_rounds_to_nothing_is_skipped(client, owner_dir):
    deposit = {"type": "DEPOSIT", "date": (date.today() - timedelta(days=60)).isoformat(), "amount_minor": 1}
    _seed(owner_dir, transactions=[deposit])

    body = _generate(client).json()

    assert (body["status"], body["skip_reason"]) == (SKIPPED, SKIP_ROUNDS_TO_ZERO)
    assert len(_ledger(owner_dir)) == 1


def test_generating_for_a_missing_account_is_a_404(store, owner_dir):
    with pytest.raises(InterestError) as error:
        generate_interest(store, OWNER, "nowhere")

    assert error.value.status_code == 404


def test_a_portfolio_publishes_the_interest_settings(client, owner_dir):
    _seed(owner_dir)

    accounts = client.get(f"/portfolio/{OWNER}").json()["accounts"]

    assert (accounts[0]["interest_rate"], accounts[0]["interest_day"]) == ("4.25", "5")


def test_bot_skips_a_rate_without_a_day(store, owner_dir, monkeypatch):
    _seed(owner_dir, day=None)
    monkeypatch.setattr("backend.common.accounts_store.resolve_store_without_request", lambda: store)

    result = InterestGeneratorBot().run(_context(), InterestGeneratorBot().default_settings())

    assert (result.status, result.report["booked"]) == ("skipped", [])


@pytest.mark.parametrize(
    "raised,reported", [(InterestError("no rate"), "no rate"), (RuntimeError("boom"), "RuntimeError")]
)
def test_bot_reports_an_account_it_could_not_book(store, owner_dir, monkeypatch, raised, reported):
    _seed(owner_dir, day=_run_day().day)
    monkeypatch.setattr("backend.common.accounts_store.resolve_store_without_request", lambda: store)

    def fail(*args, **kwargs):
        raise raised

    monkeypatch.setattr("backend.interest.bot.generate_interest", fail)
    context = _context()
    context.owner = OWNER

    result = InterestGeneratorBot().run(context, InterestGeneratorBot().default_settings())

    assert result.status == "failed"
    assert result.report["failed"] == [{"owner": OWNER, "account": ACCOUNT, "error": reported}]


def test_bot_run_survives_an_unlistable_store(store, monkeypatch):
    def fail():
        raise OSError("unreadable")

    monkeypatch.setattr(store, "list_owners", fail)
    monkeypatch.setattr("backend.common.accounts_store.resolve_store_without_request", lambda: store)

    result = InterestGeneratorBot().run(_context(), InterestGeneratorBot().default_settings())

    assert result.status == "skipped"
