"""Tests for rebuilding holdings from transactions without losing data."""

from __future__ import annotations

import logging

import pytest

from backend.common.holdings_rebuild import rebuild_holdings_document, replay_transactions


def _holdings(doc: dict) -> dict[str, dict]:
    return {h["ticker"]: h for h in doc["holdings"]}


def _buy(ticker: str, units: float, pounds: float, day: str, **extra) -> dict:
    return {"type": "BUY", "ticker": ticker, "units": units, "amount_minor": round(pounds * 100), "date": day, **extra}


def _sell(ticker: str, units: float, pounds: float, day: str, **extra) -> dict:
    return {"type": "SELL", "ticker": ticker, "units": units, "amount_minor": round(pounds * 100), "date": day, **extra}


def test_cost_basis_uses_section_104_average_cost() -> None:
    tx = {
        "transactions": [
            _buy("ABC.L", 100, 1_000.00, "2024-01-10"),
            _buy("ABC.L", 100, 2_000.00, "2024-02-10"),
            _sell("ABC.L", 50, 900.00, "2024-03-10"),
        ]
    }

    abc = _holdings(rebuild_holdings_document(tx, "alex", "isa"))["ABC.L"]

    assert abc["units"] == pytest.approx(150)
    # Pool cost 3000 for 200 units; selling 50 removes 750.
    assert abc["cost_basis_gbp"] == pytest.approx(2_250.00)
    assert abc["acquired_date"] == "2024-02-10"


def test_cost_falls_back_to_price_and_fees_without_amount() -> None:
    tx = {
        "transactions": [
            {"type": "BUY", "ticker": "X", "units": 10, "price_gbp": 2.5, "fees": 1.5, "date": "2024-01-01"}
        ]
    }

    assert _holdings(rebuild_holdings_document(tx, "a", "isa"))["X"]["cost_basis_gbp"] == pytest.approx(26.5)


@pytest.mark.parametrize("tx_type", ["BUY", "TRANSFER_IN"])
def test_negative_acquisition_amount_is_unknown_cost_not_flipped(
    tx_type: str, caplog: pytest.LogCaptureFixture
) -> None:
    tx = {"transactions": [{"type": tx_type, "ticker": "X", "units": 10, "amount_minor": -5_000, "date": "2024-01-01"}]}
    existing = {"holdings": [{"ticker": "X", "units": 10, "cost_basis_gbp": 42.5}]}
    caplog.set_level(logging.WARNING, logger="backend.common.holdings_rebuild")

    x = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["X"]

    # Not the sign-flipped 50.0: the cost is unknown, so the stored cost carries forward.
    assert x["cost_basis_gbp"] == 42.5
    assert "Ignoring negative amount_minor" in caplog.text


def test_negative_acquisition_amount_falls_back_to_price_and_fees() -> None:
    tx = {
        "transactions": [
            {"type": "BUY", "ticker": "X", "units": 10, "amount_minor": -9_999, "price_gbp": 2.5, "fees": 1.5}
        ]
    }

    assert _holdings(rebuild_holdings_document(tx, "a", "isa"))["X"]["cost_basis_gbp"] == pytest.approx(26.5)


def test_positive_acquisition_amount_is_the_cost() -> None:
    tx = {"transactions": [_buy("X", 10, 50.0, "2024-01-01")]}

    assert _holdings(rebuild_holdings_document(tx, "a", "isa"))["X"]["cost_basis_gbp"] == pytest.approx(50.0)


def test_negative_trade_amounts_keep_their_cash_effect() -> None:
    transactions = [_buy("X", 10, -400, "2024-01-01"), _sell("X", 5, -300, "2024-02-01")]

    replay = replay_transactions(transactions, trade_cash=True)

    # BUY still debits and SELL still credits, whatever the recorded sign.
    assert replay.cash == pytest.approx(-400 + 300)


def test_same_day_acquisition_is_pooled_before_disposal() -> None:
    # Listed sell-first, as broker statements often are.
    tx = {"transactions": [_sell("ABC", 10, 120, "2024-01-10"), _buy("ABC", 20, 200, "2024-01-10")]}

    abc = _holdings(rebuild_holdings_document(tx, "a", "isa"))["ABC"]

    assert abc["units"] == pytest.approx(10)
    assert abc["cost_basis_gbp"] == pytest.approx(100)


def test_undated_transactions_replay_after_dated_ones() -> None:
    undated_sell = {"type": "SELL", "ticker": "ABC", "units": 5, "amount_minor": 6_000}
    tx = {"transactions": [undated_sell, _buy("ABC", 20, 200, "2024-01-10")]}

    abc = _holdings(rebuild_holdings_document(tx, "a", "isa"))["ABC"]

    assert abc["units"] == pytest.approx(15)
    assert abc["cost_basis_gbp"] == pytest.approx(150)


def test_zero_amount_transfer_in_is_unknown_cost_not_zero() -> None:
    tx = {
        "transactions": [{"type": "TRANSFER_IN", "ticker": "OLD", "units": 5, "amount_minor": 0, "date": "2021-09-26"}]
    }
    existing = {"holdings": [{"ticker": "OLD", "units": 5, "cost_basis_gbp": 42.5}]}

    assert _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["OLD"]["cost_basis_gbp"] == 42.5


def test_unchanged_holding_keeps_value_and_extra_fields() -> None:
    tx = {"transactions": [_buy("ABC", 10, 100, "2024-01-10"), _buy("NEW", 5, 50, "2024-02-01")]}
    existing = {
        "owner": "alex",
        "account_type": "ISA",
        "notes": "hand maintained",
        "holdings": [{"ticker": "ABC", "units": 10, "value_gbp": 140.0, "cost_basis_gbp": 99.0, "name": "Abc plc"}],
    }

    doc = rebuild_holdings_document(tx, "alex", "isa", existing)
    holdings = _holdings(doc)

    assert doc["notes"] == "hand maintained"
    assert [h["ticker"] for h in doc["holdings"]] == ["ABC", "NEW"]
    assert holdings["ABC"]["value_gbp"] == 140.0
    assert holdings["ABC"]["name"] == "Abc plc"
    assert holdings["ABC"]["cost_basis_gbp"] == pytest.approx(100.0)  # transactions win when cost is known
    assert "value_gbp" not in holdings["NEW"]


def test_changed_units_revalue_at_last_known_price() -> None:
    tx = {"transactions": [_buy("ABC", 10, 100, "2024-01-10"), _sell("ABC", 4, 60, "2024-03-01")]}
    existing = {"holdings": [{"ticker": "ABC", "units": 10, "value_gbp": 150.0}]}

    abc = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["ABC"]

    assert abc["units"] == pytest.approx(6)
    assert abc["value_gbp"] == pytest.approx(90.0)


def test_unknown_cost_units_keep_existing_cost_when_units_unchanged() -> None:
    tx = {"transactions": [{"type": "TRANSFER_IN", "ticker": "OLD", "units": 50, "date": "2021-09-26"}]}
    existing = {"holdings": [{"ticker": "OLD", "units": 50, "cost_basis_gbp": 812.34}]}

    old = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["OLD"]

    assert old["cost_basis_gbp"] == 812.34


def test_unknown_cost_units_with_changed_units_leave_cost_to_be_derived() -> None:
    tx = {
        "transactions": [
            {"type": "TRANSFER_IN", "ticker": "OLD", "units": 50, "date": "2021-09-26"},
            _buy("OLD", 10, 200, "2024-01-01"),
        ]
    }
    existing = {"holdings": [{"ticker": "OLD", "units": 50, "cost_basis_gbp": 812.34}]}

    old = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["OLD"]

    # 0.0 tells get_effective_cost_basis_gbp to derive it from prices.
    assert old["cost_basis_gbp"] == 0.0


def test_selling_all_unknown_cost_units_makes_later_cost_known() -> None:
    tx = {
        "transactions": [
            {"type": "TRANSFER_IN", "ticker": "OLD", "units": 50, "date": "2021-09-26"},
            _sell("OLD", 50, 900, "2022-01-01"),
            _buy("OLD", 10, 200, "2024-01-01"),
        ]
    }

    assert _holdings(rebuild_holdings_document(tx, "a", "isa"))["OLD"]["cost_basis_gbp"] == pytest.approx(200)


def test_ticker_less_trades_join_ticker_pool_by_instrument_name() -> None:
    tx = {
        "transactions": [
            _buy("FUND.L", 10, 100, "2024-01-01", instrument_name="Some Fund Acc"),
            {**_buy("", 10, 300, "2024-02-01"), "ticker": None, "instrument_name": "Some Fund Acc"},
        ]
    }

    fund = _holdings(rebuild_holdings_document(tx, "a", "isa"))["FUND.L"]

    assert fund["units"] == pytest.approx(20)
    assert fund["cost_basis_gbp"] == pytest.approx(400)


def test_ticker_less_trades_resolve_through_existing_holding_name() -> None:
    tx = {"transactions": [{"type": "BUY", "instrument_name": "Some Fund Acc", "units": 5, "amount_minor": 5000}]}
    existing = {"holdings": [{"ticker": "FUND.L", "name": "Some Fund Acc", "units": 0, "value_gbp": 999.0}]}

    fund = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["FUND.L"]

    assert fund["units"] == pytest.approx(5)
    assert fund["value_gbp"] == pytest.approx(50.0)


def test_zero_unit_placeholder_value_is_replaced_by_cost_of_new_position() -> None:
    tx = {"transactions": [_buy("VOD.L", 10, 120.0, "2024-01-01")]}
    existing = {"holdings": [{"ticker": "VOD.L", "units": 0, "value_gbp": 5000.0}]}

    vod = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["VOD.L"]

    assert vod["units"] == pytest.approx(10)
    assert vod["value_gbp"] == pytest.approx(120.0)
    assert vod["value_gbp"] == vod["cost_basis_gbp"]


def test_zero_unit_placeholder_left_at_zero_keeps_its_value() -> None:
    tx = {"transactions": [_buy("VOD.L", 10, 120.0, "2024-01-01")]}
    existing = {"holdings": [{"ticker": "FUND.L", "units": 0, "value_gbp": 999.0}]}

    fund = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["FUND.L"]

    assert fund["units"] == 0
    assert fund["value_gbp"] == 999.0


def test_zero_unit_placeholder_without_value_gains_no_value() -> None:
    # Like a brand-new holding, value_gbp is left for the pricing pipeline.
    tx = {"transactions": [_buy("VOD.L", 10, 120.0, "2024-01-01")]}
    existing = {"holdings": [{"ticker": "VOD.L", "units": 0}]}

    assert "value_gbp" not in _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["VOD.L"]


def test_unresolvable_ticker_less_position_is_left_out(caplog: pytest.LogCaptureFixture) -> None:
    tx = {"transactions": [{"type": "BUY", "instrument_name": "Mystery Fund", "units": 5, "amount_minor": 5000}]}
    caplog.set_level(logging.WARNING, logger="backend.common.holdings_rebuild")

    doc = rebuild_holdings_document(tx, "a", "isa")

    assert doc["holdings"] == []
    assert "No ticker known" in caplog.text


def test_unresolved_security_ref_position_is_left_out(caplog: pytest.LogCaptureFixture) -> None:
    tx = {
        "transactions": [
            {"type": "BUY", "security_ref": "sec-3", "units": 4, "amount_minor": 400, "date": "2024-01-01"}
        ]
    }

    with caplog.at_level(logging.WARNING):
        doc = rebuild_holdings_document(tx, "a", "isa")

    assert doc["holdings"] == []
    assert "No ticker known" in caplog.text


def test_oversold_position_is_not_emitted_negative(caplog: pytest.LogCaptureFixture) -> None:
    tx = {"transactions": [{"type": "SELL", "instrument_name": "Old Fund", "units": 5, "amount_minor": 500}]}
    caplog.set_level(logging.WARNING, logger="backend.common.holdings_rebuild")

    doc = rebuild_holdings_document(tx, "a", "isa")

    assert doc["holdings"] == []
    assert "exceeds units held" in caplog.text


@pytest.mark.parametrize("amount_minor", [0, 50_000])
def test_full_transfer_out_drops_the_position_without_moving_cash(amount_minor: int) -> None:
    # Transfers settle no cash, even under the opt-in and even with an amount (#8112).
    tx = {
        "trade_cash_effects": True,
        "transactions": [
            _buy("ABC", 10, 400, "2024-01-10"),
            {"type": "TRANSFER_OUT", "ticker": "ABC", "units": 10, "amount_minor": amount_minor, "date": "2024-02-10"},
        ],
    }

    replay = replay_transactions(tx["transactions"], trade_cash=True)
    doc = rebuild_holdings_document(tx, "a", "isa")

    assert replay.cash == pytest.approx(-400.0)
    # Only the BUY's debit remains; ABC is gone.
    assert [(h["ticker"], h["units"]) for h in doc["holdings"]] == [("CASH.GBP", pytest.approx(-400.0))]


def test_partial_removal_takes_cost_out_of_the_pool_pro_rata() -> None:
    tx = {
        "transactions": [
            _buy("ABC", 100, 1_000, "2024-01-10"),
            {"type": "REMOVAL", "ticker": "ABC", "units": 25, "date": "2024-02-10"},
        ]
    }

    abc = _holdings(rebuild_holdings_document(tx, "a", "isa"))["ABC"]

    assert abc["units"] == pytest.approx(75)
    assert abc["cost_basis_gbp"] == pytest.approx(750.0)


def test_full_removal_drops_the_position() -> None:
    tx = {
        "transactions": [
            _buy("ABC", 10, 100, "2024-01-10"),
            {"type": "REMOVAL", "ticker": "ABC", "units": 10, "date": "2024-02-10"},
        ]
    }

    assert rebuild_holdings_document(tx, "a", "isa")["holdings"] == []


def test_oversold_transfer_out_is_clamped_and_warned(caplog: pytest.LogCaptureFixture) -> None:
    tx = {
        "transactions": [
            _buy("ABC", 10, 100, "2024-01-10"),
            {"type": "TRANSFER_OUT", "ticker": "ABC", "units": 15, "date": "2024-02-10"},
        ]
    }
    caplog.set_level(logging.WARNING, logger="backend.common.holdings_rebuild")

    doc = rebuild_holdings_document(tx, "a", "isa")

    assert doc["holdings"] == []
    assert "TRANSFER_OUT of 15.0 ABC exceeds units held" in caplog.text


def test_trade_cash_ignored_without_opt_in() -> None:
    tx = {
        "transactions": [
            {"type": "DEPOSIT", "amount_minor": 100_000},
            _buy("ABC", 10, 400, "2024-01-10"),
            {"type": "FEES", "amount_minor": 500},
        ]
    }

    cash = _holdings(rebuild_holdings_document(tx, "a", "isa"))["CASH.GBP"]

    assert cash["units"] == pytest.approx(1_000.0)
    assert cash["cost_basis_gbp"] == pytest.approx(1_000.0)


def test_trade_cash_applied_with_opt_in() -> None:
    tx = {
        "trade_cash_effects": True,
        "transactions": [
            {"type": "TRANSFER_IN", "ticker": "CASH.GBP", "units": 50.0, "date": "2024-01-01"},
            {"type": "DEPOSIT", "amount_minor": 100_000},
            _buy("ABC", 10, 400, "2024-01-10"),
            _sell("ABC", 5, 300, "2024-02-10"),
            {"type": "FEES", "amount_minor": 500},
            {"type": "FEES_REFUND", "amount_minor": 200},
            {"type": "INTEREST_CHARGE", "amount_minor": 100},
            {"type": "INTEREST", "amount_minor": 50},
            {"type": "DIVIDEND", "amount_minor": 1_000},
        ],
    }
    existing = {"holdings": [{"ticker": "CASH.GBP", "units": 1.0, "value_gbp": 1.0, "cost_basis_gbp": 0.01}]}

    cash = _holdings(rebuild_holdings_document(tx, "a", "isa", existing))["CASH.GBP"]

    expected = 50 + 1_000 - 400 + 300 - 5 + 2 - 1 + 0.5 + 10
    assert cash["units"] == pytest.approx(expected)
    assert cash["value_gbp"] == pytest.approx(expected)
    assert cash["cost_basis_gbp"] == pytest.approx(expected)


def test_ticker_less_trades_move_cash_with_opt_in() -> None:
    tx = {
        "trade_cash_effects": True,
        "transactions": [
            {"type": "BUY", "instrument_name": "Fund", "units": 5, "amount_minor": 50_000},
            {"type": "SELL", "instrument_name": "Fund", "units": 5, "amount_minor": 45_000},
        ],
    }

    replay = replay_transactions(tx["transactions"], trade_cash=True)

    assert replay.cash == pytest.approx(-50.0)


@pytest.mark.parametrize("trade_cash_effects", [False, True])
def test_cash_gbp_trade_rows_move_cash_whatever_the_opt_in(trade_cash_effects: bool) -> None:
    # CASH.GBP BUY/SELL rows are cash movements of ``units`` pounds, not trades
    # in a CASH.GBP instrument, so they move cash with or without the opt-in
    # and never settle a second time against their amount_minor (#8108).
    tx = {
        "trade_cash_effects": trade_cash_effects,
        "transactions": [
            _buy("CASH.GBP", 100, 100, "2024-01-01"),
            _sell("CASH.GBP", 30, 30, "2024-02-01"),
        ],
    }

    doc = rebuild_holdings_document(tx, "a", "isa")

    assert [h["ticker"] for h in doc["holdings"]] == ["CASH.GBP"]
    assert doc["holdings"][0]["units"] == pytest.approx(70.0)
    assert doc["holdings"][0]["cost_basis_gbp"] == pytest.approx(70.0)


def test_sold_out_holding_is_dropped() -> None:
    tx = {"transactions": [_buy("ABC", 10, 100, "2024-01-10"), _sell("ABC", 10, 120, "2024-02-10")]}
    existing = {"holdings": [{"ticker": "ABC", "units": 10, "value_gbp": 120.0}]}

    assert rebuild_holdings_document(tx, "a", "isa", existing)["holdings"] == []


def test_top_level_fields_are_refreshed() -> None:
    existing = {"owner": "stale", "account_type": "old", "currency": "USD", "last_updated": "2000-01-01"}

    doc = rebuild_holdings_document({"transactions": []}, "alex", "isa", existing)

    assert doc["owner"] == "alex"
    assert doc["account_type"] == "ISA"
    assert doc["currency"] == "USD"
    assert doc["last_updated"] != "2000-01-01"


def test_rebuild_keeps_holdings_no_transaction_mentions():
    existing = {"holdings": [{"ticker": "VUSA.L", "units": 10, "value_gbp": 1250.0}]}
    tx_data = {"transactions": [{"type": "BUY", "ticker": "PFE", "date": "2024-01-01", "price_gbp": 10, "units": 2}]}

    doc = rebuild_holdings_document(tx_data, "alice", "isa", existing)

    assert [h["ticker"] for h in doc["holdings"]] == ["VUSA.L", "PFE"]
    assert doc["holdings"][0] == {"ticker": "VUSA.L", "units": 10, "value_gbp": 1250.0}


def test_rebuild_drops_a_holding_its_transactions_sold_to_zero():
    existing = {"holdings": [{"ticker": "PFE", "units": 2}]}
    tx_data = {
        "transactions": [
            {"type": "BUY", "ticker": "PFE", "date": "2024-01-01", "price_gbp": 10, "units": 2},
            {"type": "SELL", "ticker": "PFE", "date": "2024-02-01", "price_gbp": 12, "units": 2},
        ]
    }

    assert rebuild_holdings_document(tx_data, "alice", "isa", existing)["holdings"] == []


def test_ledger_cash_on_a_non_sterling_account_is_pounds_cash_and_keeps_its_currency():
    """Pins the #11669 invariant: only legacy ledger rows can reach a non-sterling rebuild."""
    tx = {"transactions": [{"type": "DEPOSIT", "amount_minor": 20_000, "date": "2024-01-01"}]}

    doc = rebuild_holdings_document(tx, "a", "isa", {"currency": "USD", "holdings": []})

    assert doc["currency"] == "USD"
    assert _holdings(doc)["CASH.GBP"]["units"] == 200.0
