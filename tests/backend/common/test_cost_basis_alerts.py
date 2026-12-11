"""Per-owner cost-basis alerts, once per crossing (#12080)."""

from __future__ import annotations

from datetime import date

import pytest

from backend import alerts
from backend.common import alert_trigger_store as store
from backend.common import alerts as common_alerts
from backend.common import cost_basis_alerts as cba
from backend.common import portfolio_utils as pu

TODAY = date(2026, 12, 11)


@pytest.fixture
def published(monkeypatch):
    """Alerts reaching publish_alert, and no saved thresholds unless a test saves one."""
    sent: list[dict] = []
    monkeypatch.setattr(common_alerts, "publish_alert", sent.append)
    monkeypatch.setattr(alerts, "_USER_THRESHOLDS", {})
    monkeypatch.setattr(alerts, "_SETTINGS_LOADED", True)
    return sent


def _portfolio(owner: str, email: str | None = None, **changes: float) -> dict:
    """A portfolio whose rows are holdings ``ticker`` worth ``(1 + change) * 100`` against a cost of 100."""
    rows = [{"ticker": t, "cost_gbp": 100.0, "market_value_gbp": 100.0 * (1 + c)} for t, c in changes.items()]
    return {"owner": owner, "person": {"email": email} if email else {}, "rows": rows}


def _check(*portfolios: dict, threshold: float | None = None, today: date = TODAY) -> list[dict]:
    return cba.check_cost_basis_alerts(portfolios, lambda pf: pf["rows"], threshold, today)


def _tickers(sent: list[dict]) -> list[str]:
    return sorted(alert["ticker"] for alert in sent)


def test_the_owners_saved_threshold_decides_which_holdings_are_flagged(published):
    """Changing the threshold on Alert Settings changes which holdings are flagged for that user."""
    alerts._USER_THRESHOLDS["alice@example.com"] = 0.05  # saved under alice's signed-in identity
    alice = _portfolio("alice", "alice@example.com", AAA=0.07, BBB=0.03)
    bob = _portfolio("bob", "bob@example.com", AAA=0.07)  # no saved threshold: the 10% default

    _check(alice, bob)
    assert [(a["owner"], a["ticker"]) for a in published] == [("alice", "AAA")]

    alerts._USER_THRESHOLDS["alice@example.com"] = 0.02
    published.clear()
    _check(alice, bob)
    # AAA is already flagged past 5% and the threshold changed, so it is reported at 2% too; BBB is new.
    assert _tickers(published) == ["AAA", "BBB"]
    assert {a["threshold"] for a in published} == {0.02}

    alerts._USER_THRESHOLDS["alice@example.com"] = 0.2
    published.clear()
    _check(alice, bob)
    assert published == []


def test_a_move_is_reported_once_not_on_every_refresh(published):
    alice = _portfolio("alice", AAA=0.25)
    _check(alice)
    _check(alice, today=date(2026, 12, 12))
    _check(alice, today=date(2026, 12, 13))
    assert len(published) == 1
    assert published[0]["message"] == "AAA is 10% or more above its cost basis (+25.0% on 2026-12-11)"


def test_coming_back_inside_the_threshold_rearms_it(published):
    _check(_portfolio("alice", AAA=0.25))
    _check(_portfolio("alice", AAA=0.04))
    _check(_portfolio("alice", AAA=0.12))
    assert len(published) == 2


def test_crossing_to_the_other_side_of_cost_is_a_new_alert(published):
    _check(_portfolio("alice", AAA=0.25))
    _check(_portfolio("alice", AAA=-0.15))
    assert [a["message"].split(" its ")[0] for a in published] == [
        "AAA is 10% or more above",
        "AAA is 10% or more below",
    ]


def test_zero_turns_it_off_and_forgets_what_was_flagged(published):
    alerts._USER_THRESHOLDS["alice"] = 0.1
    alice = _portfolio("alice", AAA=0.25)
    _check(alice)
    alerts._USER_THRESHOLDS["alice"] = 0
    _check(alice)
    assert len(published) == 1
    assert store.load_state(cba.SECTION) == {}
    alerts._USER_THRESHOLDS["alice"] = 0.1
    _check(alice)
    assert len(published) == 2


def test_a_holding_without_a_price_keeps_its_state(published):
    _check(_portfolio("alice", AAA=0.25))
    unpriced = {"owner": "alice", "rows": [{"ticker": "AAA", "cost_gbp": 100.0, "market_value_gbp": None}]}
    _check(unpriced)
    _check(_portfolio("alice", AAA=0.25))
    assert len(published) == 1


def test_a_viewers_threshold_does_not_apply_to_the_owner(published):
    """Settings apply through the owner's own email or id, never a viewer's."""
    alerts._USER_THRESHOLDS["viewer@example.com"] = 0.01
    _check({**_portfolio("alice", "alice@example.com", AAA=0.05), "person": {"viewers": ["viewer@example.com"]}})
    assert published == []


def test_a_legacy_percentage_reads_as_a_percentage(published):
    alerts._USER_THRESHOLDS["alice"] = 5  # posted by the old "%" box before #12080
    _check(_portfolio("alice", AAA=0.06))
    assert _tickers(published) == ["AAA"]


def test_alerts_carry_the_owner_and_never_name_it(published):
    _check(_portfolio("alice", AAA=0.25), _portfolio("bob", AAA=0.25))
    assert sorted(a["owner"] for a in published) == ["alice", "bob"]
    assert all("alice" not in a["message"] and "bob" not in a["message"] for a in published)


def test_a_failed_publish_is_retried_next_refresh(monkeypatch, published):
    def fail_once(alert):
        monkeypatch.setattr(common_alerts, "publish_alert", published.append)
        raise RuntimeError("store unavailable")

    monkeypatch.setattr(common_alerts, "publish_alert", fail_once)
    assert _check(_portfolio("alice", AAA=0.25)) == []
    assert len(_check(_portfolio("alice", AAA=0.25))) == 1


def test_a_failed_publish_of_a_new_threshold_keeps_the_last_alert_reported(monkeypatch, published):
    """Already flagged at 10%; the 5% alert fails, so the 10% one stays remembered and 5% is retried."""
    _check(_portfolio("alice", AAA=0.25))
    remembered = store.load_state(cba.SECTION)

    def unavailable(alert):
        raise RuntimeError("store unavailable")

    monkeypatch.setattr(common_alerts, "publish_alert", unavailable)
    assert _check(_portfolio("alice", AAA=0.25), threshold=0.05) == []
    assert store.load_state(cba.SECTION) == remembered


def test_one_owners_bad_data_does_not_stop_the_others(published):
    def rows_of(pf):
        if pf["owner"] == "alice":
            raise ValueError("broken account file")
        return pf["rows"]

    cba.check_cost_basis_alerts([_portfolio("alice", AAA=0.25), _portfolio("bob", AAA=0.25)], rows_of, None, TODAY)
    assert [a["owner"] for a in published] == ["bob"]


def test_check_price_alerts_uses_each_owners_threshold(monkeypatch, published):
    alerts._USER_THRESHOLDS["alice@example.com"] = 0.05
    portfolios = [
        {"owner": "alice", "person": {"email": "alice@example.com"}, "accounts": [{"holdings": []}]},
        {"owner": "bob", "person": {}, "accounts": [{"holdings": []}]},
    ]
    rows = [{"ticker": "AAA.L", "cost_gbp": 100.0, "market_value_gbp": 107.0}]
    monkeypatch.setattr(pu, "list_portfolios", lambda: portfolios)
    monkeypatch.setattr(pu, "aggregate_by_ticker", lambda pf: rows)

    result = pu.check_price_alerts()

    assert [(a["owner"], a["ticker"]) for a in result] == [("alice", "AAA.L")]


@pytest.mark.parametrize(
    ("value", "expected"),
    [(0.1, 0.1), (0, 0.0), (1, 1.0), (10, 0.1), (100, 1.0), (150, None), (-1, None), (True, None), ("5%", None)],
)
def test_normalise_threshold(value, expected):
    assert alerts.normalise_threshold(value) == (pytest.approx(expected) if expected is not None else None)


def test_owners_for_identity_lists_only_the_identitys_own_owners(monkeypatch):
    class Plot:
        def __init__(self, owner, email=None):
            self.owner, self.email = owner, email

    plots = [Plot("alice", "Alice@Example.com"), Plot("carol", "carol@example.com"), Plot("demo")]
    monkeypatch.setattr("backend.common.data_loader.list_plots", lambda current_user=None: plots)
    assert alerts.owners_for_identity("alice@example.com") == ["alice"]
    assert alerts.owners_for_identity("demo") == ["demo"]
    assert alerts.owners_for_identity("") == []
