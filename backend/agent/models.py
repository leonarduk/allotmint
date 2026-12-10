from __future__ import annotations

"""Pydantic models used by the trading agent."""

from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class TradingSignal(BaseModel):
    """Represents a simple trading signal.

    Attributes:
        ticker: The instrument symbol.
        action: Recommended action, either ``"BUY"`` or ``"SELL"``.
        reason: Human readable description of why the signal was generated.
        confidence: Optional confidence score between 0 and 1.
        rationale: Optional detailed explanation of the signal.
        factors: Optional list of plain-English statements describing the
            indicators that support the recommendation.
        checks_skipped: Names of compliance/screening checks that were
            skipped because ``allotmint-pro`` is not installed, e.g.
            ``["compliance", "fundamental_screen"]``. Empty when every
            applicable check ran.
        name: Optional display name of the instrument.
        sector: Optional sector of the instrument.
    """

    ticker: str
    action: Literal["BUY", "SELL"]
    reason: str
    name: Optional[str] = None
    sector: Optional[str] = None
    confidence: Optional[float] = None
    rationale: Optional[str] = None
    factors: Optional[List[str]] = None
    checks_skipped: List[str] = Field(default_factory=list)

    model_config = ConfigDict(extra="ignore")


class BlockedSignal(BaseModel):
    """A signal that crossed a threshold but was blocked by compliance.

    Attributes:
        ticker: The instrument symbol.
        action: The action that was blocked, either ``"BUY"`` or ``"SELL"``.
        reasons: The compliance warnings the proposed trade would introduce,
            each prefixed with the owner it applies to. A SELL names only
            owners who hold the instrument; a BUY may name any owner.
        baseline_failed: ``True`` when a blocking owner's compliance baseline
            could not be computed, so its warnings all counted as new and the
            signal was blocked fail-closed rather than for a genuine new
            warning. A failed baseline on an owner that adds no blocking
            reason does not set it.
    """

    ticker: str
    action: Literal["BUY", "SELL"]
    reasons: List[str] = Field(default_factory=list)
    baseline_failed: bool = False


class TradingSignalsReport(BaseModel):
    """Signals that passed every check, plus those compliance blocked."""

    signals: List[TradingSignal] = Field(default_factory=list)
    blocked: List[BlockedSignal] = Field(default_factory=list)
