"""GET /owners flags children so pages do not open on one (#11733)."""

import datetime as dt
import json

from backend.common.child_allowances import is_child_today
from backend.routes import portfolio


def test_is_child_today_follows_the_tax_year() -> None:
    dob = "2008-05-01"  # turns 18 on 1 May 2026
    assert is_child_today(dob, dt.date(2027, 4, 5)) is True
    assert is_child_today(dob, dt.date(2027, 4, 6)) is False
    assert is_child_today(None, dt.date(2026, 6, 1)) is False


def test_owner_summary_flags_only_children(tmp_path) -> None:
    child_dob = f"{dt.date.today().year - 8}-01-01"
    for owner, dob in (("kid", child_dob), ("grownup", "1970-01-01")):
        (tmp_path / owner).mkdir()
        (tmp_path / owner / "person.json").write_text(json.dumps({"owner": owner, "dob": dob}))

    def summary(owner: str) -> dict:
        raw = portfolio._normalise_owner_entry({"owner": owner, "accounts": []}, tmp_path)
        return portfolio.OwnerSummary(**raw).model_dump()

    assert summary("kid")["is_child"] is True
    assert "is_child" not in summary("grownup")
    assert "dob" not in summary("kid")


def test_owner_summary_flags_only_a_true_primary(tmp_path) -> None:
    for owner, primary in (("main", True), ("typo", "yes")):
        (tmp_path / owner).mkdir()
        (tmp_path / owner / "person.json").write_text(json.dumps({"owner": owner, "primary": primary}))

    def summary(owner: str) -> dict:
        raw = portfolio._normalise_owner_entry({"owner": owner, "accounts": []}, tmp_path)
        return portfolio.OwnerSummary(**raw).model_dump()

    assert summary("main")["is_primary"] is True
    assert "is_primary" not in summary("typo")
