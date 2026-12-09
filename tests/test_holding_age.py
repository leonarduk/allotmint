"""Days held per position from the transaction ledger (#11862). Synthetic data only."""

from datetime import date

from backend.common.holding_age import annotate_days_held, holding_start_dates

TODAY = date(2026, 6, 1)


def tx(kind, day, ticker="AAA.L", units=10, **extra):
    return {"type": kind, "date": day, "ticker": ticker, "units": units, **extra}


def test_start_is_earliest_buy_of_current_holding():
    rows = [tx("BUY", "2025-01-10"), tx("BUY", "2025-03-01")]
    assert holding_start_dates(rows) == {"AAA.L": date(2025, 1, 10)}


def test_rebuy_after_full_sale_counts_from_rebuy():
    rows = [tx("BUY", "2024-01-10"), tx("SELL", "2024-06-01"), tx("BUY", "2025-02-01")]
    assert holding_start_dates(rows) == {"AAA.L": date(2025, 2, 1)}


def test_partial_sale_keeps_start():
    rows = [tx("BUY", "2024-01-10"), tx("SELL", "2024-06-01", units=4)]
    assert holding_start_dates(rows) == {"AAA.L": date(2024, 1, 10)}


def test_fully_sold_is_absent():
    assert holding_start_dates([tx("BUY", "2024-01-10"), tx("SELL", "2024-06-01")]) == {}


def test_transfer_in_undated_and_estimated_are_unknown():
    assert holding_start_dates([tx("TRANSFER_IN", "2024-01-10")]) == {"AAA.L": None}
    assert holding_start_dates([tx("BUY", None)]) == {"AAA.L": None}
    assert holding_start_dates([tx("BUY", "2024-01-10", cost_estimate=True)]) == {"AAA.L": None}


def test_unknown_start_is_not_replaced_by_later_buy():
    rows = [tx("TRANSFER_IN", "2024-01-10"), tx("BUY", "2025-01-10")]
    assert holding_start_dates(rows) == {"AAA.L": None}


def test_annotate_combined_uses_longest_and_unknown_is_null():
    plan = {
        "drift": [
            {
                "holdings": [
                    {
                        "ticker": "AAA.L",
                        "accounts": [{"account_id": "isa"}, {"account_id": "sipp"}],
                    },
                    {"ticker": "BBB.L", "accounts": [{"account_id": "isa"}]},
                ]
            }
        ]
    }
    starts = {
        "isa": {"AAA.L": date(2026, 1, 1), "BBB.L": None},
        "sipp": {"AAA.L": date(2025, 6, 1)},
    }
    annotate_days_held(plan, starts, TODAY)
    aaa, bbb = plan["drift"][0]["holdings"]
    assert aaa["days_held"] == 365
    assert aaa["held_since"] == "2025-06-01"
    assert [a["days_held"] for a in aaa["accounts"]] == [151, 365]
    assert bbb["days_held"] is None and bbb["accounts"][0]["held_since"] is None


def test_rows_without_a_ticker_or_name_are_skipped():
    assert holding_start_dates([{"type": "BUY", "date": "2025-01-01", "units": 3}]) == {}
