"""Import an iShares holdings CSV into a fund's ``look_through`` block (#11492).

iShares serves no holdings file to scripted clients, so download the CSV from
the fund's product page in a browser ("Holdings" tab, "Download") and run::

    python -m scripts.import_ishares_holdings --ticker IEFV.L --csv IEFV_holdings.csv --write

The file's whole holdings list gives country and sector weights over the
whole fund and a deep ``top_holdings`` list. The stored block is marked
``imported_from``, so scheduled refreshes keep it until the next import.
Dry-run by default; ``--write`` saves. Nothing is fetched.
"""

from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path
from typing import Any, Optional

from backend.common.instrument_classification import overrides_path
from backend.common.look_through_sources import keep_hand_set_fields, parse_ishares_holdings
from scripts.refresh_look_through import candidate_funds


def import_csv(
    path: Path, meta: dict[str, Any], csv_path: Path, *, today: date, write: bool
) -> Optional[dict[str, Any]]:
    """Parse ``csv_path`` for the fund in ``path``; store it with ``write``. ``None`` if the file has no holdings."""
    text = csv_path.read_text(encoding="utf-8-sig")
    block = parse_ishares_holdings(text, str(meta["isin"]), today, csv_path.name)
    if block is None:
        return None
    block = keep_hand_set_fields(block, meta.get("look_through"))
    if write:
        meta["look_through"] = block
        path.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return block


def _summary(block: dict[str, Any]) -> str:
    countries = ", ".join(f"{k} {v:.1f}%" for k, v in list(block["countries"].items())[:3])
    return (
        f"as of {block.get('as_of')}: {countries}; "
        f"{len(block['top_holdings'])} of {block['holdings_count']} holdings stored"
    )


def _parse_args(argv: Optional[list[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0] + " (dry-run by default).")
    parser.add_argument("--ticker", required=True, help="Fund ticker, e.g. IEFV.L")
    parser.add_argument("--csv", type=Path, required=True, help="Holdings CSV downloaded from the iShares site")
    parser.add_argument("--instruments-dir", type=Path, default=None, help="Default: <data_root>/instruments")
    parser.add_argument("--write", action="store_true", help="Save changes (default: report only)")
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = _parse_args(argv)
    instruments_dir = args.instruments_dir or overrides_path().parent / "instruments"
    if not args.csv.is_file():
        raise SystemExit(f"CSV not found: {args.csv}")
    ticker = args.ticker.strip().upper()
    found = list(candidate_funds(instruments_dir, {ticker})) if instruments_dir.is_dir() else []
    if not found:
        raise SystemExit(f"no instrument with an ISIN found for {ticker} under {instruments_dir}")
    path, meta = found[0]
    block = import_csv(path, meta, args.csv, today=date.today(), write=args.write)
    if block is None:
        print(f"{args.csv}: no holdings table with weighted rows found; nothing imported")
        return 1
    verb = "Imported" if args.write else "Would import"
    print(f"{verb} {path.relative_to(instruments_dir).as_posix()}: {_summary(block)}")
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI entry point
    raise SystemExit(main())
