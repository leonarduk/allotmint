from __future__ import annotations

import io
import json
import logging
import os
import re
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache, wraps
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence

import pandas as pd

try:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.pdfgen import canvas
    from reportlab.platypus import Table, TableStyle
except ModuleNotFoundError:  # pragma: no cover - exercised in tests when missing
    letter = None
    Table = None
    TableStyle = None
    colors = None
    canvas = None

try:
    from backend.common import portfolio as portfolio_mod
except ModuleNotFoundError:  # pragma: no cover - exercised in tests when missing
    portfolio_mod = None

from backend import report_periodic
from backend.common import ledger_performance, portfolio_utils
from backend.common.account_holdings import (
    load_account_holdings_file,
    normalise_account_file_name,
    read_store_holdings,
)
from backend.common.account_identity import is_closed
from backend.common.accounts_store import WRITABLE_ACCOUNTS_PREFIX, S3AccountsStore
from backend.common.data_providers import PLOTS_PREFIX
from backend.common.dividend_attribution import is_attribution_only
from backend.common.instrument_classification import ASSET_CLASS_LABELS, canonical_asset_class
from backend.common.realised_gains import compute_disposal_gains
from backend.logging_setup import sanitise_log_value
from backend.timeseries.cache import cache_only

try:
    from backend.common import risk
except ModuleNotFoundError:  # pragma: no cover - exercised in tests when missing
    risk = None
from backend.config import config

logger = logging.getLogger(__name__)


_TEMPLATE_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
_SECTION_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")

# Parameters keys that are consumed internally by report_to_pdf and must not be
# rendered in the visible parameters block on the title page.
_PDF_INTERNAL_PARAM_KEYS: frozenset[str] = frozenset({"watermark"})

# Source key that produces optional key-findings rows; sections using this source
# are omitted from the document when the builder returns no rows.
_KEY_FINDINGS_SOURCE = "portfolio.key_findings"
# Rule-based insights (merged with any hand-written key findings); omitted the
# same way when no rule fires and there is no findings file.
_INSIGHTS_SOURCE = "portfolio.insights"
_FINDINGS_SOURCES: frozenset[str] = frozenset({_KEY_FINDINGS_SOURCE, _INSIGHTS_SOURCE})

# Sources backed by the ledger rebuild (backend.common.ledger_performance). A
# template using any of them reports up to ``end``, defaulting to the last
# complete month-end, against a benchmark.
_PERIODIC_SOURCES: frozenset[str] = frozenset(
    {"performance.periods", "performance.monthly", "performance.risk", "performance.contributors", _INSIGHTS_SOURCE}
)
DEFAULT_REPORT_BENCHMARK = "VWRL.L"


@dataclass(slots=True)
class ReportColumnSchema:
    key: str
    label: str
    type: str = "string"

    def to_dict(self) -> Dict[str, str]:
        return {"key": self.key, "label": self.label, "type": self.type}


@dataclass(slots=True)
class ReportSectionSchema:
    id: str
    title: str
    source: str
    description: str | None = None
    columns: Sequence[ReportColumnSchema] = field(default_factory=list)

    def to_dict(self) -> Dict[str, object]:
        return {
            "id": self.id,
            "title": self.title,
            "description": self.description,
            "source": self.source,
            "columns": [column.to_dict() for column in self.columns],
        }


@dataclass(slots=True)
class ReportTemplate:
    template_id: str
    name: str
    description: str
    sections: Sequence[ReportSectionSchema]
    builtin: bool = True

    def to_metadata(self) -> Dict[str, object]:
        return {
            "template_id": self.template_id,
            "name": self.name,
            "description": self.description,
            "builtin": self.builtin,
            "sections": [section.to_dict() for section in self.sections],
        }


PERFORMANCE_SUMMARY_TEMPLATE = ReportTemplate(
    template_id="performance-summary",
    name="Performance summary",
    description="Portfolio performance metrics and history for a single owner",
    sections=(
        ReportSectionSchema(
            id="metrics",
            title="Performance metrics",
            source="performance.metrics",
            description="Key return and cashflow metrics for the selected period",
            columns=(
                ReportColumnSchema("metric", "Metric"),
                ReportColumnSchema("value", "Value"),
                ReportColumnSchema("units", "Units"),
            ),
        ),
        ReportSectionSchema(
            id="performance-history",
            title="Performance history",
            source="performance.history",
            description="Daily performance observations used for the summary",
            columns=(
                ReportColumnSchema("date", "Date", type="date"),
                ReportColumnSchema("value", "Value", type="number"),
                ReportColumnSchema("daily_return", "Daily return", type="number"),
                ReportColumnSchema("weekly_return", "Weekly return", type="number"),
                ReportColumnSchema("cumulative_return", "Cumulative return", type="number"),
                ReportColumnSchema("drawdown", "Drawdown", type="number"),
            ),
        ),
    ),
)


TRANSACTIONS_TEMPLATE = ReportTemplate(
    template_id="transactions",
    name="Transactions list",
    description="Chronological list of transactions recorded for the owner",
    sections=(
        ReportSectionSchema(
            id="transactions",
            title="Transactions",
            source="transactions",
            description="Raw transactions filtered by the provided window",
            columns=(
                ReportColumnSchema("date", "Date", type="date"),
                ReportColumnSchema("type", "Type"),
                ReportColumnSchema("description", "Description"),
                ReportColumnSchema("amount_gbp", "Amount (GBP)", type="number"),
                ReportColumnSchema("currency", "Currency"),
            ),
        ),
    ),
)


ALLOCATION_BREAKDOWN_TEMPLATE = ReportTemplate(
    template_id="allocation-breakdown",
    name="Allocation breakdown",
    description="Snapshot of holdings and current valuation for the latest trading day",
    sections=(
        ReportSectionSchema(
            id="allocation",
            title="Allocation breakdown",
            source="allocation",
            description="Instrument-level allocation snapshot at the reporting date",
            columns=(
                ReportColumnSchema("ticker", "Ticker"),
                ReportColumnSchema("exchange", "Exchange"),
                ReportColumnSchema("units", "Units", type="number"),
                ReportColumnSchema("price", "Price", type="number"),
                ReportColumnSchema("value", "Value", type="number"),
            ),
        ),
    ),
)


PORTFOLIO_OVERVIEW_SECTION = ReportSectionSchema(
    id="portfolio-overview",
    title="Portfolio overview",
    source="portfolio.overview",
    description="Owner-level summary, account breakdown, and asset class allocation",
    columns=(
        ReportColumnSchema("category", "Category"),
        ReportColumnSchema("label", "Label"),
        ReportColumnSchema("value", "Value", type="number"),
        ReportColumnSchema("units", "Units"),
    ),
)

PORTFOLIO_SECTORS_SECTION = ReportSectionSchema(
    id="portfolio-sectors",
    title="Portfolio by sector",
    source="portfolio.sectors",
    description="Holdings aggregated by sector with valuation and contribution metrics",
    columns=(
        ReportColumnSchema("sector", "Sector"),
        ReportColumnSchema("market_value_gbp", "Market value (GBP)", type="number"),
        ReportColumnSchema("gain_gbp", "Gain (GBP)", type="number"),
        ReportColumnSchema("cost_gbp", "Cost (GBP)", type="number"),
        ReportColumnSchema("gain_pct", "Gain (%)", type="number"),
        ReportColumnSchema("contribution_pct", "Contribution (%)", type="number"),
        ReportColumnSchema("weight_pct", "Weight (%)", type="number"),
    ),
)

PORTFOLIO_REGIONS_SECTION = ReportSectionSchema(
    id="portfolio-regions",
    title="Portfolio by region",
    source="portfolio.regions",
    description="Holdings aggregated by region with valuation and contribution metrics",
    columns=(
        ReportColumnSchema("region", "Region"),
        ReportColumnSchema("market_value_gbp", "Market value (GBP)", type="number"),
        ReportColumnSchema("gain_gbp", "Gain (GBP)", type="number"),
        ReportColumnSchema("cost_gbp", "Cost (GBP)", type="number"),
        ReportColumnSchema("gain_pct", "Gain (%)", type="number"),
        ReportColumnSchema("contribution_pct", "Contribution (%)", type="number"),
        ReportColumnSchema("weight_pct", "Weight (%)", type="number"),
    ),
)

PORTFOLIO_CONCENTRATION_SECTION = ReportSectionSchema(
    id="portfolio-concentration",
    title="Portfolio concentration",
    source="portfolio.concentration",
    description=(
        "Top holdings by weight (up to 10) followed by a portfolio-level summary row "
        "containing HHI and top-N weight percentage"
    ),
    columns=(
        ReportColumnSchema("row_type", "Row type"),
        ReportColumnSchema("rank", "Rank", type="number"),
        ReportColumnSchema("ticker", "Ticker"),
        ReportColumnSchema("market_value_gbp", "Market value (GBP)", type="number"),
        ReportColumnSchema("weight_pct", "Weight (%)", type="number"),
        ReportColumnSchema("hhi", "HHI", type="number"),
        ReportColumnSchema("top_n_weight_pct", "Top-N weight (%)", type="number"),
        ReportColumnSchema("n_holdings", "N holdings", type="number"),
    ),
)

PORTFOLIO_VAR_SECTION = ReportSectionSchema(
    id="portfolio-var",
    title="Portfolio VaR",
    source="portfolio.var",
    description="Portfolio Value-at-Risk and Sharpe ratio summary",
    columns=(
        ReportColumnSchema("metric", "Metric"),
        ReportColumnSchema("value", "Value", type="number"),
        ReportColumnSchema("units", "Units"),
    ),
)

AUDIT_REPORT_TEMPLATE = ReportTemplate(
    template_id="audit-report",
    name="Audit report",
    description="Portfolio overview, concentration, allocation, and risk diagnostics",
    sections=(
        ReportSectionSchema(
            id="portfolio-overview",
            title="Portfolio overview",
            source="portfolio.overview",
            description="Owner-level portfolio totals and account counts",
            columns=(
                ReportColumnSchema("total_value_gbp", "Total value (GBP)", type="number"),
                ReportColumnSchema("holdings_count", "Holdings", type="number"),
                ReportColumnSchema("accounts_count", "Accounts", type="number"),
            ),
        ),
        ReportSectionSchema(
            id="true-exposure-sector",
            title="Sector allocation",
            source="portfolio.sectors",
            description="Holdings aggregated by sector with total value and weight",
            columns=(
                ReportColumnSchema("sector", "Sector"),
                ReportColumnSchema("value", "Value", type="number"),
                ReportColumnSchema("weight", "Weight", type="number"),
            ),
        ),
        ReportSectionSchema(
            id="true-exposure-region",
            title="Region allocation",
            source="portfolio.regions",
            description="Holdings aggregated by region with total value and weight",
            columns=(
                ReportColumnSchema("region", "Region"),
                ReportColumnSchema("value", "Value", type="number"),
                ReportColumnSchema("weight", "Weight", type="number"),
            ),
        ),
        ReportSectionSchema(
            id="concentration-risk",
            title="Top holdings concentration",
            source="portfolio.concentration",
            description="Largest holdings by value with a portfolio concentration score",
            columns=(
                ReportColumnSchema("ticker", "Ticker"),
                ReportColumnSchema("value", "Value", type="number"),
                ReportColumnSchema("weight", "Weight", type="number"),
                ReportColumnSchema("hhi", "HHI", type="number"),
            ),
        ),
        ReportSectionSchema(
            id="risk-assessment",
            title="Portfolio risk",
            source="portfolio.var",
            description="Headline VaR and Sharpe ratio diagnostics",
            columns=(
                ReportColumnSchema("metric", "Metric"),
                ReportColumnSchema("value", "Value", type="number"),
                ReportColumnSchema("units", "Units"),
            ),
        ),
        ReportSectionSchema(
            id="key-findings",
            title="Key Findings",
            source=_KEY_FINDINGS_SOURCE,
            description="Optional narrative findings loaded from the owner's key findings file",
            columns=(ReportColumnSchema("finding", "Finding"),),
        ),
    ),
)


PERIODIC_SUMMARY_TEMPLATE = ReportTemplate(
    template_id="periodic-summary",
    name="Periodic summary",
    description=(
        "Monthly-style summary: headline period returns, monthly returns, benchmark comparison, "
        "risk, top/bottom contributors and rule-based insights. Reports up to 'end' (default: "
        "last complete month-end); 'start' is not used."
    ),
    sections=(
        ReportSectionSchema(
            id="periods",
            title="Returns by period",
            source="performance.periods",
            description=(
                "Time-weighted returns rebuilt from the transaction ledger, incl. dividends; "
                "benchmark is price return"
            ),
            columns=(
                ReportColumnSchema("period", "Period"),
                ReportColumnSchema("start", "Start", type="date"),
                ReportColumnSchema("end", "End", type="date"),
                ReportColumnSchema("portfolio_return", "Portfolio", type="number"),
                ReportColumnSchema("benchmark_return", "Benchmark", type="number"),
                ReportColumnSchema("excess_return", "Excess", type="number"),
            ),
        ),
        ReportSectionSchema(
            id="monthly",
            title="Monthly returns",
            source="performance.monthly",
            description=(
                "Time-weighted return per calendar month for the trailing 12 months, with year-to-date cumulative"
            ),
            columns=(
                ReportColumnSchema("month", "Month"),
                ReportColumnSchema("portfolio_return", "Portfolio", type="number"),
                ReportColumnSchema("cumulative_ytd_return", "Cumulative YTD", type="number"),
                ReportColumnSchema("benchmark_return", "Benchmark", type="number"),
            ),
        ),
        ReportSectionSchema(
            id="risk",
            title="Risk",
            source="performance.risk",
            description="Volatility, Sharpe ratio and drawdowns of the ledger-based time-weighted return index",
            # Rows also carry ``key`` and ``units`` (fraction/number), which
            # report_to_pdf uses to format ``value``.
            columns=(
                ReportColumnSchema("metric", "Metric"),
                ReportColumnSchema("value", "Value", type="number"),
                ReportColumnSchema("window", "Window"),
                ReportColumnSchema("peak_date", "Peak", type="date"),
                ReportColumnSchema("trough_date", "Trough", type="date"),
            ),
        ),
        ReportSectionSchema(
            id="contributors",
            title="Top and bottom contributors",
            source="performance.contributors",
            description=(
                "Holdings' contribution in GBP and percentage points; dividends not tagged to a holding are excluded"
            ),
            # Rows also carry the instrument ``name`` and ``period_key``; the
            # PDF's equal-width columns leave no room for a name column.
            columns=(
                ReportColumnSchema("period", "Period"),
                ReportColumnSchema("direction", "Direction"),
                ReportColumnSchema("rank", "Rank", type="integer"),
                ReportColumnSchema("ticker", "Ticker"),
                ReportColumnSchema("contribution_gbp", "P&L (GBP)", type="number"),
                ReportColumnSchema("contribution_return", "Contrib. (pp)", type="number"),
                ReportColumnSchema("weight", "Weight", type="number"),
            ),
        ),
        ReportSectionSchema(
            id="insights",
            title="Insights",
            source=_INSIGHTS_SOURCE,
            description="Rule-based findings from the figures above, plus any hand-written key findings",
            columns=(ReportColumnSchema("finding", "Finding"),),
        ),
    ),
)


BUILTIN_TEMPLATES: Dict[str, ReportTemplate] = {
    template.template_id: template
    for template in (
        PERFORMANCE_SUMMARY_TEMPLATE,
        TRANSACTIONS_TEMPLATE,
        ALLOCATION_BREAKDOWN_TEMPLATE,
        AUDIT_REPORT_TEMPLATE,
        PERIODIC_SUMMARY_TEMPLATE,
    )
}


def iter_builtin_templates() -> Iterable[ReportTemplate]:
    return BUILTIN_TEMPLATES.values()


def get_builtin_template(template_id: str) -> ReportTemplate | None:
    return BUILTIN_TEMPLATES.get(template_id)


DEFAULT_TEMPLATE_ID = PERFORMANCE_SUMMARY_TEMPLATE.template_id


@dataclass
class ReportData:
    owner: str
    start: Optional[date]
    end: Optional[date]
    realized_gains_gbp: float
    income_gbp: float
    cumulative_return: Optional[float]
    max_drawdown: Optional[float]
    history: List[Dict[str, Any]] = field(default_factory=list)
    # Sells excluded from ``realized_gains_gbp`` because their cost is unknown.
    realized_gains_unknown_cost_sells: int = 0

    def to_dict(self) -> Dict[str, object]:
        data = {
            "owner": self.owner,
            "start": self.start.isoformat() if self.start else None,
            "end": self.end.isoformat() if self.end else None,
            "realized_gains_gbp": round(self.realized_gains_gbp, 2),
            "realized_gains_unknown_cost_sells": self.realized_gains_unknown_cost_sells,
            "income_gbp": round(self.income_gbp, 2),
            "cumulative_return": self.cumulative_return,
            "max_drawdown": self.max_drawdown,
        }
        if self.history:
            data["history"] = self.history
        return data


@dataclass(slots=True)
class ReportSectionData:
    schema: ReportSectionSchema
    rows: Sequence[Dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.schema.id,
            "title": self.schema.title,
            "description": self.schema.description,
            "source": self.schema.source,
            "columns": [column.to_dict() for column in self.schema.columns],
            "rows": [dict(row) for row in self.rows],
        }


@dataclass(slots=True)
class ReportDocument:
    template: ReportTemplate
    owner: str
    generated_at: datetime
    parameters: Dict[str, Any]
    sections: Sequence[ReportSectionData]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "template": self.template.to_metadata(),
            "owner": self.owner,
            "generated_at": self.generated_at.astimezone(UTC).isoformat(),
            "parameters": self.parameters,
            "sections": [section.to_dict() for section in self.sections],
        }


class TemplateStore:
    """Abstract interface for user-defined template storage."""

    def list_templates(self) -> List[Dict[str, Any]]:
        raise NotImplementedError

    def get_template(self, template_id: str) -> Dict[str, Any] | None:
        raise NotImplementedError

    def create_template(self, definition: Dict[str, Any]) -> None:
        raise NotImplementedError

    def update_template(self, definition: Dict[str, Any]) -> None:
        raise NotImplementedError

    def delete_template(self, template_id: str) -> None:
        raise NotImplementedError


class FileTemplateStore(TemplateStore):
    def __init__(self, root: Path):
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)

    def _path_for(self, template_id: str) -> Path:
        safe_id = _validate_template_id(template_id)
        return self.root / f"{safe_id}.json"

    def list_templates(self) -> List[Dict[str, Any]]:
        templates: List[Dict[str, Any]] = []
        for path in sorted(self.root.glob("*.json")):
            try:
                payload = json.loads(path.read_text("utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                logger.warning("failed to load report template %s: %s", path, sanitise_log_value(exc))
                continue
            payload.setdefault("template_id", path.stem)
            try:
                templates.append(_validate_template_payload(payload))
            except ValueError as exc:
                logger.warning("invalid template definition in %s: %s", path, sanitise_log_value(exc))
        return templates

    def get_template(self, template_id: str) -> Dict[str, Any] | None:
        path = self._path_for(template_id)
        if not path.exists():
            return None
        try:
            payload = json.loads(path.read_text("utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("failed to load report template %s: %s", path, sanitise_log_value(exc))
            return None
        payload.setdefault("template_id", template_id)
        try:
            return _validate_template_payload(payload)
        except ValueError as exc:
            logger.warning("invalid template definition in %s: %s", path, sanitise_log_value(exc))
            return None

    def create_template(self, definition: Dict[str, Any]) -> None:
        path = self._path_for(definition["template_id"])
        if path.exists():
            raise FileExistsError(f"Template {definition['template_id']} already exists")
        path.write_text(json.dumps(definition, indent=2, sort_keys=True), "utf-8")

    def update_template(self, definition: Dict[str, Any]) -> None:
        path = self._path_for(definition["template_id"])
        if not path.exists():
            raise FileNotFoundError(f"Template {definition['template_id']} not found")
        path.write_text(json.dumps(definition, indent=2, sort_keys=True), "utf-8")

    def delete_template(self, template_id: str) -> None:
        path = self._path_for(template_id)
        if not path.exists():
            raise FileNotFoundError(f"Template {template_id} not found")
        path.unlink()


class DynamoTemplateStore(TemplateStore):
    def __init__(self, table_name: str):
        try:
            import boto3  # type: ignore
            from botocore.exceptions import ClientError  # type: ignore
        except ModuleNotFoundError as exc:  # pragma: no cover - depends on runtime
            raise RuntimeError("boto3 is required for Dynamo template storage") from exc

        self._table = boto3.resource("dynamodb").Table(table_name)
        self._client_error = ClientError

    def list_templates(self) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        params: Dict[str, Any] = {}
        while True:
            response = self._table.scan(**params)
            items.extend(response.get("Items", []))
            token = response.get("LastEvaluatedKey")
            if not token:
                break
            params["ExclusiveStartKey"] = token
        templates: List[Dict[str, Any]] = []
        for item in items:
            raw = item.get("definition")
            try:
                payload = json.loads(raw) if isinstance(raw, str) else dict(item)
            except json.JSONDecodeError:
                logger.warning("Invalid JSON payload stored in Dynamo for template")
                continue
            try:
                templates.append(_validate_template_payload(payload))
            except ValueError as exc:
                logger.warning("invalid template definition in Dynamo: %s", sanitise_log_value(exc))
        return templates

    def get_template(self, template_id: str) -> Dict[str, Any] | None:
        response = self._table.get_item(Key={"template_id": template_id})
        item = response.get("Item")
        if not item:
            return None
        raw = item.get("definition")
        try:
            payload = json.loads(raw) if isinstance(raw, str) else dict(item)
        except json.JSONDecodeError:
            logger.warning("invalid JSON payload for template %s", sanitise_log_value(template_id))
            return None
        try:
            return _validate_template_payload(payload)
        except ValueError as exc:
            logger.warning(
                "invalid template definition for %s: %s",
                sanitise_log_value(template_id),
                sanitise_log_value(exc),
            )
            return None

    def create_template(self, definition: Dict[str, Any]) -> None:
        try:
            self._table.put_item(
                Item={
                    "template_id": definition["template_id"],
                    "definition": json.dumps(definition),
                },
                ConditionExpression="attribute_not_exists(template_id)",
            )
        except self._client_error as exc:  # pragma: no cover - requires AWS
            raise RuntimeError(f"Failed to create template {definition['template_id']}: {exc}")

    def update_template(self, definition: Dict[str, Any]) -> None:
        try:
            self._table.put_item(
                Item={
                    "template_id": definition["template_id"],
                    "definition": json.dumps(definition),
                },
                ConditionExpression="attribute_exists(template_id)",
            )
        except self._client_error as exc:  # pragma: no cover - requires AWS
            raise RuntimeError(f"Failed to update template {definition['template_id']}: {exc}")

    def delete_template(self, template_id: str) -> None:
        try:
            self._table.delete_item(
                Key={"template_id": template_id},
                ConditionExpression="attribute_exists(template_id)",
            )
        except self._client_error as exc:  # pragma: no cover - requires AWS
            raise RuntimeError(f"Failed to delete template {template_id}: {exc}")


@lru_cache(maxsize=1)
def get_template_store() -> TemplateStore:
    if config.app_env == "aws":
        table_name = os.getenv("REPORT_TEMPLATES_TABLE")
        if not table_name:
            raise RuntimeError("REPORT_TEMPLATES_TABLE environment variable is required in AWS")
        return DynamoTemplateStore(table_name)
    root = config.data_root / "reports"
    return FileTemplateStore(root)


def _validate_template_id(template_id: str) -> str:
    if not isinstance(template_id, str):
        raise ValueError("template_id must be a string")
    candidate = template_id.strip()
    if not candidate:
        raise ValueError("template_id is required")
    if not _TEMPLATE_ID_RE.fullmatch(candidate):
        raise ValueError("template_id must contain only letters, numbers, dashes or underscores (max 64 chars)")
    return candidate


def _validate_section_id(section_id: str) -> str:
    if not isinstance(section_id, str):
        raise ValueError("section id must be a string")
    candidate = section_id.strip()
    if not candidate:
        raise ValueError("section id is required")
    if not _SECTION_ID_RE.fullmatch(candidate):
        raise ValueError("section id must contain only letters, numbers, dashes or underscores (max 64 chars)")
    return candidate


@dataclass(slots=True)
class ReportContext:
    owner: str
    start: Optional[date]
    end: Optional[date]
    _summary: ReportData | None = None
    _performance: Dict[str, Any] | None = None
    _transactions: List[Dict[str, Any]] | None = None
    _allocation: List[Dict[str, Any]] | None = None
    _portfolio: Dict[str, Any] | None = None
    _owner_portfolio: Dict[str, Any] | None = None
    _owner_portfolio_loaded: bool = False
    benchmark: Optional[str] = None
    _account_ledgers: List[ledger_performance.AccountLedger] | None = None
    _ledger: ledger_performance.LedgerPerformance | None = None
    _ledger_loaded: bool = False
    _benchmark_closes: pd.Series | None = None
    _benchmark_loaded: bool = False

    def summary(self) -> ReportData:
        if self._summary is None:
            summary, perf = _compile_summary(self.owner, self.start, self.end)
            self._summary = summary
            self._performance = perf
        return self._summary

    def performance(self) -> Dict[str, Any]:
        if self._performance is None:
            self.summary()
        return self._performance or {}

    def transactions(self) -> List[Dict[str, Any]]:
        if self._transactions is None:
            raw = _load_transactions(self.owner)
            filtered: List[Dict[str, Any]] = []
            for item in raw:
                record = _normalise_transaction(item, self.start, self.end)
                if record is not None:
                    filtered.append(record)
            filtered.sort(key=lambda row: (row.get("date") or "", row.get("type") or ""))
            self._transactions = filtered
        return list(self._transactions)

    def owner_portfolio(self) -> Dict[str, Any] | None:
        if self._owner_portfolio_loaded:
            return self._owner_portfolio
        self._owner_portfolio_loaded = True
        if portfolio_mod is None:
            logger.warning("portfolio module unavailable; portfolio sections will be empty")
            self._owner_portfolio = None
            return None
        try:
            self._owner_portfolio = portfolio_mod.build_owner_portfolio(
                self.owner,
                pricing_date=self.end,
            )
        except (FileNotFoundError, ValueError) as exc:
            logger.warning(
                "failed to build owner portfolio for %s: %s",
                sanitise_log_value(self.owner),
                sanitise_log_value(exc),
            )
            fallback_portfolio = self._portfolio
            if (
                fallback_portfolio is None
                and _DEFAULT_PORTFOLIO_SNAPSHOT is not None
                and _portfolio_snapshot is not _DEFAULT_PORTFOLIO_SNAPSHOT
            ):
                fallback_portfolio = _portfolio_snapshot(self.owner, pricing_date=self.end) or None
                self._portfolio = fallback_portfolio or self._portfolio
            self._owner_portfolio = fallback_portfolio or None
        return self._owner_portfolio

    def allocation(self) -> List[Dict[str, Any]]:
        if self._allocation is None:
            perf = self.performance()
            if self.end:
                target = self.end.isoformat()
            else:
                target = perf.get("reporting_date")
            if not target:
                target = date.today().isoformat()
            try:
                rows = portfolio_utils.portfolio_value_breakdown(self.owner, target)
            except (FileNotFoundError, ValueError):
                rows = []
            normalised: List[Dict[str, Any]] = []
            for row in rows:
                normalised.append(
                    {
                        "ticker": row.get("ticker"),
                        "exchange": row.get("exchange"),
                        "units": _round_if_number(row.get("units"), 4),
                        "price": _round_if_number(row.get("price"), 4),
                        "value": _round_if_number(row.get("value"), 2),
                    }
                )
            normalised.sort(key=lambda item: (item.get("value") or 0.0), reverse=True)
            self._allocation = normalised
        return list(self._allocation)

    def portfolio(self) -> Dict[str, Any]:
        if self._portfolio is None:
            self._portfolio = _portfolio_snapshot(self.owner, pricing_date=self.end) or {}
        return dict(self._portfolio)

    def reporting_end(self) -> date:
        """``end``, or the last complete month-end when the caller gave none."""
        return self.end or ledger_performance.last_complete_month_end(date.today())

    def benchmark_ticker(self) -> str:
        return self.benchmark or config.report_benchmark or DEFAULT_REPORT_BENCHMARK

    def current_holdings(self) -> List[Dict[str, Any]]:
        portfolio = self.owner_portfolio() or {}
        accounts = portfolio.get("accounts")
        holdings: List[Dict[str, Any]] = []
        for account in accounts if isinstance(accounts, list) else []:
            raw = account.get("holdings") if isinstance(account, dict) else None
            holdings.extend(h for h in raw or [] if isinstance(h, dict))
        return holdings

    def account_ledgers(self) -> List[ledger_performance.AccountLedger]:
        if self._account_ledgers is None:
            self._account_ledgers = ledger_performance.load_owner_ledgers(self.owner)
        return list(self._account_ledgers)

    def ledger(self) -> ledger_performance.LedgerPerformance | None:
        """Ledger-rebuilt daily values and returns up to ``reporting_end()``.

        ``None`` when the owner has no dated transactions; raises
        ``FileNotFoundError`` when the owner has neither a ledger nor a
        portfolio, so the route reports a missing owner as 404.
        """
        if not self._ledger_loaded:
            self._ledger_loaded = True
            ledgers = self.account_ledgers()
            holdings = self.current_holdings()
            if not ledgers and self.owner_portfolio() is None:
                raise FileNotFoundError(f"No ledger or portfolio for owner '{self.owner}'")
            self._ledger = ledger_performance.build_ledger_performance(ledgers, self.reporting_end(), holdings=holdings)
        return self._ledger

    def benchmark_closes(self) -> pd.Series | None:
        """GBP closes of the benchmark covering every reporting period; ``None`` if unavailable."""
        if not self._benchmark_loaded:
            self._benchmark_loaded = True
            end = self.reporting_end()
            perf = self.ledger()
            # Monthly rows reach back 12 months; YTD/1Y less. A week's slack
            # finds a close on or before a base date that fell on a holiday.
            start = ledger_performance.one_year_before(end) - timedelta(days=31)
            if perf is not None:
                start = min(start, perf.inception - timedelta(days=1))
            ticker = self.benchmark_ticker()
            try:
                closes = ledger_performance.load_gbp_closes(ticker, start - timedelta(days=7), end)
            except (OSError, ValueError, KeyError) as exc:
                logger.warning("benchmark %s unavailable: %s", sanitise_log_value(ticker), sanitise_log_value(exc))
                closes = pd.Series(dtype=float)
            self._benchmark_closes = None if closes.empty else closes
        return self._benchmark_closes


def _round_if_number(value: Any, digits: int) -> Optional[float]:
    try:
        if value is None:
            return None
        number = float(value)
    except (TypeError, ValueError):
        return None
    return round(number, digits)


def _normalise_transaction(item: Dict[str, Any], start: Optional[date], end: Optional[date]) -> Dict[str, Any] | None:
    date_str = item.get("date")
    tx_date: Optional[date]
    tx_date = None
    if isinstance(date_str, str):
        try:
            tx_date = datetime.fromisoformat(date_str).date()
        except ValueError:
            tx_date = None
    if start and tx_date and tx_date < start:
        return None
    if end and tx_date and tx_date > end:
        return None
    amount_minor = item.get("amount_minor")
    try:
        amount = float(amount_minor) / 100.0
    except (TypeError, ValueError):
        amount = 0.0
    currency_raw = item.get("currency")
    currency = currency_raw.upper() if isinstance(currency_raw, str) else "GBP"
    description = ""
    for key in ("description", "narrative", "note", "symbol", "security"):
        value = item.get(key)
        if isinstance(value, str) and value.strip():
            description = value.strip()
            break
    tx_type = (item.get("type") or "").upper()
    return {
        "date": (tx_date.isoformat() if tx_date else (date_str if isinstance(date_str, str) else None)),
        "type": tx_type,
        "description": description,
        "amount_gbp": round(amount, 2),
        "currency": currency,
    }


def _parse_key_findings_text(content: str, *, source_name: str = "key findings") -> List[Dict[str, str]]:
    max_length = 500
    findings: List[Dict[str, str]] = []
    lines = content.splitlines()
    index = 0
    # Maintain index manually because setext heading preambles consume two lines.
    while index < len(lines):
        value = lines[index].strip()
        if not value:
            index += 1
            continue
        # Treat separator-only markdown lines as structure, not findings.
        if re.match(r"^(=|-){3,}$", value):
            index += 1
            continue
        next_value = lines[index + 1].strip() if index + 1 < len(lines) else ""
        if next_value and re.match(r"^(=|-){3,}$", next_value):
            is_numbered = re.match(r"^([1-9][0-9]?)\.\s+", value)
            if not value.startswith(("- ", "* ", "\u2022 ")) and not is_numbered:
                index += 2
                continue
        if re.match(r"^#{1,6}(?:\s|$)", value):
            index += 1
            continue
        if re.match(r"^key findings:?$", value, flags=re.IGNORECASE):
            index += 1
            continue
        if value.startswith(("- ", "* ", "\u2022 ")):
            value = value[2:].strip()
        else:
            numbered = re.match(r"^([1-9][0-9]?)\.\s+(.*)$", value)
            if numbered:
                value = numbered.group(2).strip()
        if value in {"-", "*", "\u2022"}:
            index += 1
            continue
        if re.match(r"^([1-9][0-9]?)\.$", value):
            index += 1
            continue
        if not value:
            index += 1
            continue
        if len(value) > max_length:
            logger.error(
                "Skipping invalid key finding from %s because it exceeds %s characters: %s",
                source_name,
                max_length,
                value,
            )
            index += 1
            continue
        findings.append({"finding": value})
        index += 1
    return findings


def _build_key_findings_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    owner_root = config.data_root / "accounts" / context.owner
    candidates = (
        owner_root / "key_findings.md",
        owner_root / "key_findings.txt",
    )
    for path in candidates:
        if path.exists():
            content = path.read_text(encoding="utf-8")
            return _parse_key_findings_text(content, source_name=path.name)
    return []


SectionBuilder = Callable[[ReportContext, ReportSectionSchema], Sequence[Dict[str, Any]]]


def _build_metrics_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    summary = context.summary()
    rows = [
        {"metric": "Owner", "value": summary.owner, "units": ""},
        {
            "metric": "Period start",
            "value": summary.start.isoformat() if summary.start else None,
            "units": "",
        },
        {
            "metric": "Period end",
            "value": summary.end.isoformat() if summary.end else None,
            "units": "",
        },
        {
            "metric": "Realized gains",
            "value": round(summary.realized_gains_gbp, 2),
            "units": "GBP",
        },
        {
            "metric": "Sells with unknown cost (excluded from realized gains)",
            "value": summary.realized_gains_unknown_cost_sells,
            "units": "count",
        },
        {
            "metric": "Income",
            "value": round(summary.income_gbp, 2),
            "units": "GBP",
        },
        {
            "metric": "Cumulative return",
            "value": _round_if_number(summary.cumulative_return, 4),
            "units": "ratio",
        },
        {
            "metric": "Max drawdown",
            "value": _round_if_number(summary.max_drawdown, 4),
            "units": "ratio",
        },
        {
            "metric": "Transactions",
            "value": len(context.transactions()),
            "units": "count",
        },
    ]
    return rows


def _build_history_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    history_rows: List[Dict[str, Any]] = []
    for row in context.summary().history:
        history_rows.append(
            {
                "date": row.get("date"),
                "value": _round_if_number(row.get("value"), 2),
                "daily_return": _round_if_number(row.get("daily_return"), 4),
                "weekly_return": _round_if_number(row.get("weekly_return"), 4),
                "cumulative_return": _round_if_number(row.get("cumulative_return"), 4),
                "drawdown": _round_if_number(row.get("drawdown"), 4),
            }
        )
    return history_rows


def _build_transactions_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    return context.transactions()


def _build_allocation_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    return context.allocation()


def _portfolio_snapshot(owner: str, pricing_date: date | None = None) -> Dict[str, Any]:
    if portfolio_mod is None:
        return {}
    return portfolio_mod.build_owner_portfolio(owner, pricing_date=pricing_date)


_DEFAULT_PORTFOLIO_SNAPSHOT = _portfolio_snapshot


def _safe_float(value: Any) -> float | None:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _extract_holdings_count(portfolio: Dict[str, Any]) -> int:
    accounts = portfolio.get("accounts")
    if not isinstance(accounts, list):
        return 0
    count = 0
    for account in accounts:
        if not isinstance(account, dict):
            continue
        holdings = account.get("holdings")
        if isinstance(holdings, list):
            count += len(holdings)
    return count


def _column_keys(section: ReportSectionSchema) -> tuple[str, ...]:
    return tuple(column.key for column in section.columns)


def _section_key_set(section: ReportSectionSchema) -> set[str]:
    return {column.key for column in section.columns}


def _is_audit_overview_section(section: ReportSectionSchema) -> bool:
    keys = _section_key_set(section)
    return {"total_value_gbp", "holdings_count", "accounts_count"} <= keys


def _is_audit_value_weight_section(section: ReportSectionSchema) -> bool:
    keys = _section_key_set(section)
    return {"value", "weight"} <= keys and "market_value_gbp" not in keys


def _is_audit_concentration_section(section: ReportSectionSchema) -> bool:
    keys = _section_key_set(section)
    return {"ticker", "value", "weight", "hhi"} <= keys and "row_type" not in keys


def _normalise_value_weight_rows(
    rows: Sequence[Dict[str, Any]],
    *,
    label_key: str,
    value_key: str = "market_value_gbp",
) -> List[Dict[str, Any]]:
    prepared_rows: List[tuple[str, float | None, float | None]] = []
    total_value = 0.0
    for row in rows:
        label = str(row.get(label_key) or "Unknown").strip() or "Unknown"
        value = _safe_float(row.get("value"))
        if value is None:
            value = _safe_float(row.get(value_key))
        weight = _safe_float(row.get("weight"))
        if weight is None:
            weight_pct = _safe_float(row.get("weight_pct"))
            if weight_pct is not None:
                weight = weight_pct / 100.0
        prepared_rows.append((label, value, weight))
        if value is not None:
            total_value += value

    prepared_rows.sort(key=lambda item: item[1] if item[1] is not None else float("-inf"), reverse=True)

    normalised: List[Dict[str, Any]] = []
    for label, value, weight in prepared_rows:
        if weight is None and total_value > 0 and value is not None:
            weight = value / total_value
        normalised.append(
            {
                label_key: label,
                "value": _round_if_number(value, 2),
                "weight": _round_if_number(weight, 6),
            }
        )
    return normalised


def _extract_var_value(payload: Any) -> float | None:
    if isinstance(payload, dict):
        for key in ("1d", "var_1d", "value", "var"):
            value = _safe_float(payload.get(key))
            if value is not None:
                return value
        return None
    return _safe_float(payload)


def _build_portfolio_overview_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    if _is_audit_overview_section(section):
        portfolio = context.portfolio()
        return [
            {
                "total_value_gbp": _round_if_number(portfolio.get("total_value_estimate_gbp"), 2),
                "holdings_count": _extract_holdings_count(portfolio),
                "accounts_count": sum(1 for a in portfolio.get("accounts", []) if not is_closed(a)),
            }
        ]

    portfolio = context.owner_portfolio()
    if not portfolio:
        return []

    rows: List[Dict[str, Any]] = []
    accounts_raw = portfolio.get("accounts", [])
    account_list = accounts_raw if isinstance(accounts_raw, list) else []
    account_list = [a for a in account_list if not (isinstance(a, dict) and is_closed(a))]
    account_count = len(account_list)
    holdings_count = 0
    asset_class_totals: Dict[str, float] = {}

    for account in account_list:
        if not isinstance(account, dict):
            continue
        holdings = account.get("holdings", [])
        if not isinstance(holdings, list):
            continue
        holdings_count += len(holdings)
        for holding in holdings:
            if not isinstance(holding, dict):
                continue
            # One bucket per asset class whatever its stored casing (#9196):
            # legacy "Equity" and classified "equity" both report as "Equity".
            canonical = canonical_asset_class(holding.get("asset_class")) or "Unknown"
            asset_class = ASSET_CLASS_LABELS.get(canonical, canonical)
            raw_value = float(holding.get("market_value_gbp") or 0.0)
            asset_class_totals[asset_class] = asset_class_totals.get(asset_class, 0.0) + raw_value

    rows.extend(
        [
            {
                "category": "summary",
                "label": "Total portfolio value",
                "value": _round_if_number(portfolio.get("total_value_estimate_gbp"), 2),
                "units": "GBP",
            },
            {
                "category": "summary",
                "label": "Holdings count",
                "value": holdings_count,
                "units": "count",
            },
            {
                "category": "summary",
                "label": "Account count",
                "value": account_count,
                "units": "count",
            },
        ]
    )

    for account in account_list:
        if not isinstance(account, dict):
            continue
        account_type = str(account.get("account_type") or "Unknown")
        rows.append(
            {
                "category": "account",
                "label": account_type,
                "value": _round_if_number(account.get("value_estimate_gbp"), 2),
                "units": "GBP",
            }
        )

    for asset_class, value in sorted(asset_class_totals.items(), key=lambda item: item[1], reverse=True):
        rows.append(
            {
                "category": "asset_class",
                "label": asset_class,
                "value": _round_if_number(value, 2),
                "units": "GBP",
            }
        )

    return rows


def _cache_only_section(builder: Callable[..., Sequence[Dict[str, Any]]]) -> Callable[..., Sequence[Dict[str, Any]]]:
    """Build a point-in-time aggregate section from cached prices and FX only (#8053).

    Report requests are served synchronously, so like the portfolio page
    routes (#8028) the sector/region/concentration aggregation must not call
    Yahoo; stale tickers and currencies are queued for the background refresh.
    Date-range sections (performance, history, allocation) stay live, since a
    report over a long range is where a live backfill is wanted.
    """

    @wraps(builder)
    def build(*args: Any, **kwargs: Any) -> Sequence[Dict[str, Any]]:
        with cache_only():
            return builder(*args, **kwargs)

    return build


@_cache_only_section
def _build_portfolio_sectors_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    if _is_audit_value_weight_section(section):
        portfolio = context.portfolio()
        rows = portfolio_utils.aggregate_by_sector(portfolio) or []
        return _normalise_value_weight_rows(rows, label_key="sector")

    portfolio = context.owner_portfolio()
    if not portfolio:
        return []
    try:
        rows = portfolio_utils.aggregate_by_sector(portfolio)
    except (FileNotFoundError, ValueError):
        return []
    total_value = sum(float(row.get("market_value_gbp") or 0.0) for row in rows)
    out: List[Dict[str, Any]] = []
    for row in rows:
        market_value = _round_if_number(row.get("market_value_gbp"), 2) or 0.0
        weight_pct = (market_value / total_value * 100.0) if total_value else None
        out.append(
            {
                "sector": row.get("sector") or "Unknown",
                "market_value_gbp": market_value,
                "gain_gbp": _round_if_number(row.get("gain_gbp"), 2),
                "cost_gbp": _round_if_number(row.get("cost_gbp"), 2),
                "gain_pct": _round_if_number(row.get("gain_pct"), 4),
                "contribution_pct": _round_if_number(row.get("contribution_pct"), 4),
                "weight_pct": _round_if_number(weight_pct, 4),
            }
        )
    out.sort(key=lambda item: (item.get("market_value_gbp") or 0.0), reverse=True)
    return out


@_cache_only_section
def _build_portfolio_regions_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    if _is_audit_value_weight_section(section):
        portfolio = context.portfolio()
        rows = portfolio_utils.aggregate_by_region(portfolio) or []
        return _normalise_value_weight_rows(rows, label_key="region")

    portfolio = context.owner_portfolio()
    if not portfolio:
        return []
    try:
        rows = portfolio_utils.aggregate_by_region(portfolio)
    except (FileNotFoundError, ValueError):
        return []
    total_value = sum(float(row.get("market_value_gbp") or 0.0) for row in rows)
    out: List[Dict[str, Any]] = []
    for row in rows:
        market_value = _round_if_number(row.get("market_value_gbp"), 2) or 0.0
        weight_pct = (market_value / total_value * 100.0) if total_value else None
        out.append(
            {
                "region": row.get("region") or "Unknown",
                "market_value_gbp": market_value,
                "gain_gbp": _round_if_number(row.get("gain_gbp"), 2),
                "cost_gbp": _round_if_number(row.get("cost_gbp"), 2),
                "gain_pct": _round_if_number(row.get("gain_pct"), 4),
                "contribution_pct": _round_if_number(row.get("contribution_pct"), 4),
                "weight_pct": _round_if_number(weight_pct, 4),
            }
        )
    out.sort(key=lambda item: (item.get("market_value_gbp") or 0.0), reverse=True)
    return out


@_cache_only_section
def _build_portfolio_concentration_section(
    context: ReportContext, section: ReportSectionSchema
) -> Sequence[Dict[str, Any]]:
    if _is_audit_concentration_section(section):
        portfolio = context.portfolio()
        rows = portfolio_utils.aggregate_by_ticker(portfolio) or []
        normalised_rows = _normalise_value_weight_rows(rows, label_key="ticker")
        top_rows = normalised_rows[:10]
        # Keep audit HHI portfolio-relative across the full holding set so it
        # matches the legacy concentration summary even when only top rows render.
        weights = [row["weight"] for row in normalised_rows if row.get("weight") is not None]
        hhi = round(sum(weight * weight for weight in weights), 6) if weights else None
        for row in top_rows:
            row["hhi"] = hhi
        return top_rows

    portfolio = context.owner_portfolio()
    if not portfolio:
        return []
    try:
        rows = portfolio_utils.aggregate_by_ticker(portfolio)
    except (FileNotFoundError, ValueError):
        return []

    total_value = sum(float(row.get("market_value_gbp") or 0.0) for row in rows)
    weighted_rows: List[Dict[str, Any]] = []
    for row in rows:
        market_value = float(row.get("market_value_gbp") or 0.0)
        weight = (market_value / total_value) if total_value else 0.0
        weighted_rows.append(
            {
                "ticker": row.get("ticker"),
                "market_value_gbp": _round_if_number(market_value, 2),
                "weight": weight,
            }
        )
    weighted_rows.sort(key=lambda item: item["weight"], reverse=True)

    hhi = sum(item["weight"] * item["weight"] for item in weighted_rows)
    n_total = len(weighted_rows)
    top_rows = weighted_rows[:10]
    top_n_weight_pct = sum(item["weight"] for item in top_rows) * 100.0

    holding_rows: List[Dict[str, Any]] = [
        {
            "row_type": "holding",
            "rank": index + 1,
            "ticker": entry.get("ticker"),
            "market_value_gbp": entry.get("market_value_gbp"),
            "weight_pct": _round_if_number((entry.get("weight") or 0.0) * 100.0, 4),
            "hhi": None,
            "top_n_weight_pct": None,
            "n_holdings": None,
        }
        for index, entry in enumerate(top_rows)
    ]
    summary_row: Dict[str, Any] = {
        "row_type": "summary",
        "rank": None,
        "ticker": None,
        "market_value_gbp": None,
        "weight_pct": None,
        "hhi": _round_if_number(hhi, 6),
        "top_n_weight_pct": _round_if_number(top_n_weight_pct, 4),
        "n_holdings": n_total,
    }
    return holding_rows + [summary_row]


def _ledger_sharpe_ratio(context: ReportContext) -> Optional[float]:
    """Trailing-year Sharpe on the ledger TWR basis (#10801).

    The Periodic summary's Risk figure, so the two reports agree for the same
    owner and window. ``risk.compute_sharpe_ratio`` is not used: it annualises
    ``compute_owner_performance`` daily returns, which price today's holdings
    backwards, so positions bought recently show as jumps in value.
    """
    try:
        perf = context.ledger()
    except (FileNotFoundError, ValueError):
        return None
    rows = report_periodic.risk_rows(perf, context.reporting_end(), config.risk_free_rate or 0.0)
    return next((row["value"] for row in rows if row.get("key") == "sharpe"), None)


def _build_portfolio_var_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    """Unified VaR section builder — single code path for all templates.

    Guards on owner_portfolio() being available so VaR is only attempted when
    the portfolio loaded successfully. Returns [] when risk is unavailable.
    Cash is excluded from VaR computation (include_cash=False) to match the
    original audit-report behaviour.
    """
    if risk is None:
        return []
    # Guard: only attempt VaR computation when the owner portfolio is available.
    # This prevents repeated expensive I/O retries after a known portfolio-load
    # failure and aligns with the caching contract in ReportContext.
    portfolio = context.owner_portfolio()
    if not portfolio:
        return []
    rows: List[Dict[str, Any]] = []
    for confidence, metric in ((0.95, "VaR (95%)"), (0.99, "VaR (99%)")):
        try:
            payload = risk.compute_portfolio_var(context.owner, confidence=confidence, include_cash=False)
        except (FileNotFoundError, ValueError):
            continue
        rows.append(
            {
                "metric": metric,
                "value": _round_if_number(_extract_var_value(payload), 6),
                "units": "GBP",
            }
        )
    if not rows:
        return []
    sharpe_ratio = _ledger_sharpe_ratio(context)
    if sharpe_ratio is not None:
        rows.append(
            {
                "metric": "Sharpe ratio",
                "value": _round_if_number(sharpe_ratio, 6),
                "units": "ratio",
            }
        )
    return rows


# Periodic-summary sections (#8053 reasoning applied per section): periods,
# monthly, risk and contributors are date-range sections -- they value the
# ledger from inception, and the benchmark over a year or more -- so like
# performance/history they stay live and may backfill missing history. The
# insights section is not wrapped in ``_cache_only_section`` either: it only
# re-reads the same ledger/benchmark data, which ReportContext builds once per
# request, so wrapping it would either be a no-op or, if it ran first in a
# user template, pin that shared data to stale cache for every other section.
# Its one point-in-time input, the current holdings used for the ledger
# reconciliation, already comes from build_owner_portfolio's cache-only path.
def _build_periods_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    return report_periodic.period_rows(context.ledger(), context.benchmark_closes(), context.reporting_end())


def _build_monthly_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    return report_periodic.monthly_rows(context.ledger(), context.benchmark_closes(), context.reporting_end())


def _build_risk_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    return report_periodic.risk_rows(context.ledger(), context.reporting_end(), config.risk_free_rate or 0.0)


def _build_contributors_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    return report_periodic.contributor_rows(context.ledger(), context.reporting_end())


def _insight_inputs(context: ReportContext) -> report_periodic.InsightInputs:
    perf = context.ledger()
    end = context.reporting_end()
    closes = context.benchmark_closes()
    weighted = ledger_performance.weights_at(perf, end) if perf is not None else None
    unreconciled: tuple[str, ...] = ()
    if perf is not None:
        unreconciled = ledger_performance.unreconciled_instruments(
            context.account_ledgers(), context.current_holdings()
        )
    return report_periodic.InsightInputs(
        periods=report_periodic.period_rows(perf, closes, end),
        risk=report_periodic.risk_rows(perf, end, config.risk_free_rate or 0.0),
        contributors=report_periodic.contributor_rows(perf, end),
        weights=weighted[0] if weighted else {},
        cash_weight=weighted[1] if weighted else None,
        benchmark=context.benchmark_ticker(),
        has_ledger=perf is not None,
        unreconciled=unreconciled,
        unpriced=perf.unpriced if perf is not None else (),
        fx_gaps=_fx_gap_tickers(perf),
    )


def _fx_gap_tickers(perf: ledger_performance.LedgerPerformance | None) -> tuple[str, ...]:
    """Instruments priced on some dates but missing an FX rate on others; unpriced ones are reported as such."""
    if perf is None:
        return ()
    partial = [entry for entry in perf.unconverted if entry.get("reason") != portfolio_utils.FX_MISSING_ALL_DATES]
    return tuple(str(entry["ticker"]) for entry in partial)


def _build_insights_section(context: ReportContext, section: ReportSectionSchema) -> Sequence[Dict[str, Any]]:
    """Rule-based findings first, then the owner's hand-written key findings (if any)."""
    rows = report_periodic.insight_rows(_insight_inputs(context))
    return [*rows, *_build_key_findings_section(context, section)]


SECTION_BUILDERS: Dict[str, SectionBuilder] = {
    "performance.metrics": _build_metrics_section,
    "performance.history": _build_history_section,
    "transactions": _build_transactions_section,
    "allocation": _build_allocation_section,
    "portfolio.key_findings": _build_key_findings_section,
    "portfolio.overview": _build_portfolio_overview_section,
    "portfolio.sectors": _build_portfolio_sectors_section,
    "portfolio.regions": _build_portfolio_regions_section,
    "portfolio.concentration": _build_portfolio_concentration_section,
    "portfolio.var": _build_portfolio_var_section,
    "performance.periods": _build_periods_section,
    "performance.monthly": _build_monthly_section,
    "performance.risk": _build_risk_section,
    "performance.contributors": _build_contributors_section,
    _INSIGHTS_SOURCE: _build_insights_section,
}


def _validate_template_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Template definition must be a JSON object")

    template_id_raw = payload.get("template_id")
    template_id = _validate_template_id(template_id_raw or "")

    name_raw = payload.get("name")
    name = str(name_raw).strip() if name_raw is not None else ""
    if not name:
        raise ValueError("Template name is required")

    description_raw = payload.get("description")
    description = str(description_raw).strip() if description_raw is not None else ""

    sections_raw = payload.get("sections")
    if not isinstance(sections_raw, list) or not sections_raw:
        raise ValueError("Template must define at least one section")

    sections: List[Dict[str, Any]] = []
    seen_section_ids: set[str] = set()
    for section_raw in sections_raw:
        if not isinstance(section_raw, dict):
            raise ValueError("Each section must be a JSON object")
        section_id = _validate_section_id(section_raw.get("id") or "")
        if section_id in seen_section_ids:
            raise ValueError(f"Duplicate section id '{section_id}'")
        seen_section_ids.add(section_id)

        title_raw = section_raw.get("title")
        title = str(title_raw).strip() if title_raw is not None else ""
        if not title:
            raise ValueError(f"Section '{section_id}' requires a title")

        source_raw = section_raw.get("source")
        source = str(source_raw).strip() if source_raw is not None else ""
        if source not in SECTION_BUILDERS:
            raise ValueError(f"Unsupported section source '{source}'")

        section_description_raw = section_raw.get("description")
        if section_description_raw is None:
            section_description = None
        else:
            section_description = str(section_description_raw).strip() or None

        columns_raw = section_raw.get("columns")
        if not isinstance(columns_raw, list) or not columns_raw:
            raise ValueError(f"Section '{section_id}' must define at least one column")

        columns: List[Dict[str, str]] = []
        seen_columns: set[str] = set()
        for column_raw in columns_raw:
            if not isinstance(column_raw, dict):
                raise ValueError(f"Section '{section_id}' columns must be objects")
            key_raw = column_raw.get("key")
            key = str(key_raw).strip() if key_raw is not None else ""
            if not key:
                raise ValueError(f"Section '{section_id}' column missing key")
            if key in seen_columns:
                raise ValueError(f"Section '{section_id}' has duplicate column '{key}'")
            seen_columns.add(key)
            label_raw = column_raw.get("label")
            label = str(label_raw).strip() if label_raw is not None else ""
            if not label:
                label = key
            type_raw = column_raw.get("type")
            col_type = str(type_raw).strip() if type_raw is not None else "string"
            if not col_type:
                col_type = "string"
            columns.append({"key": key, "label": label, "type": col_type})

        sections.append(
            {
                "id": section_id,
                "title": title,
                "description": section_description,
                "source": source,
                "columns": columns,
            }
        )

    return {
        "template_id": template_id,
        "name": name,
        "description": description,
        "sections": sections,
    }


def _materialise_template(definition: Dict[str, Any], *, builtin: bool) -> ReportTemplate:
    sections: List[ReportSectionSchema] = []
    for section in definition.get("sections", []):
        columns = tuple(
            ReportColumnSchema(
                key=column["key"],
                label=column.get("label", column["key"]),
                type=column.get("type", "string"),
            )
            for column in section.get("columns", [])
        )
        sections.append(
            ReportSectionSchema(
                id=section["id"],
                title=section["title"],
                description=section.get("description"),
                source=section["source"],
                columns=columns,
            )
        )
    return ReportTemplate(
        template_id=definition["template_id"],
        name=definition["name"],
        description=definition.get("description", ""),
        sections=tuple(sections),
        builtin=builtin,
    )


def list_templates(store: TemplateStore | None = None) -> List[ReportTemplate]:
    templates: Dict[str, ReportTemplate] = {template.template_id: template for template in iter_builtin_templates()}
    store = store or get_template_store()
    try:
        for definition in store.list_templates():
            template_id = definition["template_id"]
            if template_id in templates:
                logger.warning(
                    "Ignoring user-defined template %s because it clashes with a built-in",
                    sanitise_log_value(template_id),
                )
                continue
            templates[template_id] = _materialise_template(definition, builtin=False)
    except Exception as exc:
        logger.warning("Failed to list user templates: %s", sanitise_log_value(exc))
    return sorted(templates.values(), key=lambda template: template.template_id)


def list_template_metadata(store: TemplateStore | None = None) -> List[Dict[str, Any]]:
    return [template.to_metadata() for template in list_templates(store=store)]


def get_template(template_id: str, store: TemplateStore | None = None) -> ReportTemplate | None:
    builtin = get_builtin_template(template_id)
    if builtin:
        return builtin
    store = store or get_template_store()
    definition = store.get_template(template_id)
    if not definition:
        return None
    return _materialise_template(definition, builtin=False)


def create_user_template(definition: Dict[str, Any], store: TemplateStore | None = None) -> ReportTemplate:
    payload = _validate_template_payload(definition)
    if get_builtin_template(payload["template_id"]):
        raise ValueError("Cannot overwrite built-in template")
    store = store or get_template_store()
    if store.get_template(payload["template_id"]):
        raise ValueError(f"Template {payload['template_id']} already exists")
    store.create_template(payload)
    return _materialise_template(payload, builtin=False)


def update_user_template(
    template_id: str, definition: Dict[str, Any], store: TemplateStore | None = None
) -> ReportTemplate:
    payload = _validate_template_payload({**definition, "template_id": template_id})
    if get_builtin_template(template_id):
        raise ValueError("Cannot update built-in template")
    store = store or get_template_store()
    if not store.get_template(template_id):
        raise FileNotFoundError(f"Template {template_id} not found")
    store.update_template(payload)
    return _materialise_template(payload, builtin=False)


def delete_user_template(template_id: str, store: TemplateStore | None = None) -> None:
    if get_builtin_template(template_id):
        raise ValueError("Cannot delete built-in template")
    store = store or get_template_store()
    if not store.get_template(template_id):
        raise FileNotFoundError(f"Template {template_id} not found")
    store.delete_template(template_id)


def build_report_document(
    template_id: str,
    owner: str,
    *,
    start: Optional[date] = None,
    end: Optional[date] = None,
    watermark: Optional[str] = None,
    benchmark: Optional[str] = None,
    store: TemplateStore | None = None,
) -> ReportDocument:
    template = get_template(template_id, store=store)
    if template is None:
        raise ValueError(f"Unknown report template '{template_id}'")

    context = ReportContext(owner=owner, start=start, end=end)
    if benchmark:
        context.benchmark = benchmark
    sections: List[ReportSectionData] = []
    for schema in template.sections:
        builder = SECTION_BUILDERS.get(schema.source)
        if builder is None:
            if template.builtin:
                raise ValueError(
                    f"Built-in template '{template.template_id}' references unsupported source '{schema.source}'"
                )
            logger.warning("No builder registered for section source %s", schema.source)
            section_rows: Sequence[Dict[str, Any]] = ()
        else:
            section_rows = list(builder(context, schema))
        # Omit the VaR section from the audit report when the builder returns no
        # rows (e.g. when VaR inputs are unavailable). Do not inject placeholder values.
        if (
            template.template_id == AUDIT_REPORT_TEMPLATE.template_id
            and schema.source == PORTFOLIO_VAR_SECTION.source
            and not section_rows
        ):
            continue
        # Omit findings sections (hand-written key findings, rule-based
        # insights) when they have nothing to say — regardless of the section
        # id chosen by the template author (built-in or user-defined).
        if schema.source in _FINDINGS_SOURCES and not section_rows:
            continue
        sections.append(ReportSectionData(schema=schema, rows=tuple(section_rows)))

    params: Dict[str, Any] = {}
    if start:
        params["start"] = start.isoformat()
    if end:
        params["end"] = end.isoformat()
    if any(schema.source in _PERIODIC_SOURCES for schema in template.sections):
        # Record what the periodic sections actually used, defaults included.
        params["end"] = context.reporting_end().isoformat()
        params["benchmark"] = context.benchmark_ticker()
    if watermark:
        watermark_text = watermark.strip()
        if watermark_text:
            params["watermark"] = watermark_text

    return ReportDocument(
        template=template,
        owner=owner,
        generated_at=datetime.now(tz=UTC),
        parameters=params,
        sections=tuple(sections),
    )


def _parse_date(value: Optional[str]) -> Optional[date]:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value).date()
    except ValueError:
        return None


def _transaction_roots() -> Iterable[str]:
    if config.app_env == "aws":
        # The prefixes the deployed read paths use: the read-only ``accounts/``
        # dataset, then the ``writable-accounts/`` overlay (later roots win per
        # account in ``_load_transactions_s3``). The legacy ``transactions/``
        # prefix is not read (#8476).
        yield PLOTS_PREFIX.rstrip("/")
        yield WRITABLE_ACCOUNTS_PREFIX
        return

    # Only the canonical ledger (``<accounts_root>/<owner>/*_transactions.json``,
    # the same files the holdings rebuild reads). ``data_root/transactions``
    # holds legacy exports of the same accounts, so reading it as well
    # double-counted every transaction (#8462).
    if config.accounts_root:
        path = Path(config.accounts_root)
        if path.exists():
            yield path.as_posix()


def _load_transactions_s3(owner: str) -> List[dict]:
    """Read ``owner``'s ledgers from S3, one per account.

    A writable-overlay document replaces the ``accounts/`` one for the same
    account (as ``routes.transactions.load_all_transactions`` does) rather than
    adding to it, so an account in both prefixes is counted once.
    """
    bucket = os.getenv("DATA_BUCKET")
    if not bucket:
        raise RuntimeError("DATA_BUCKET environment variable is required in AWS")
    try:
        import boto3
        from botocore.exceptions import BotoCoreError, ClientError
    except ModuleNotFoundError as exc:  # pragma: no cover - depends on runtime
        raise RuntimeError("boto3 is required for loading transactions from S3") from exc
    s3 = boto3.client("s3")
    by_account: Dict[str, List[dict]] = {}
    for root in _transaction_roots():
        prefix = f"{root.rstrip('/')}/{owner}/"
        # Each ledger's ``<account>.json`` sits beside it under the same root.
        holdings_store = S3AccountsStore(bucket=bucket, prefix=root.rstrip("/"), client=s3)
        paginator = s3.get_paginator("list_objects_v2")
        try:
            pages = paginator.paginate(Bucket=bucket, Prefix=prefix)
        except (BotoCoreError, ClientError) as exc:
            logger.warning("failed to paginate S3 objects for prefix %s: %s", prefix, sanitise_log_value(exc))
            continue
        for page in pages:
            for obj in page.get("Contents", []):
                key = obj.get("Key", "")
                name = key[len(prefix) :]
                if "/" in name or not name.endswith("_transactions.json"):
                    continue
                try:
                    body = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
                    data = json.loads(body)
                except (BotoCoreError, ClientError, json.JSONDecodeError) as exc:
                    logger.warning("failed to load %s from bucket %s: %s", key, bucket, sanitise_log_value(exc))
                    continue
                txs = data.get("transactions") if isinstance(data, dict) else None
                if isinstance(txs, list):
                    account = normalise_account_file_name(name.removesuffix("_transactions.json"))
                    holdings_doc = read_store_holdings(holdings_store, owner, account)
                    by_account[account] = _with_disposal_gains(txs, holdings_doc)
    return [tx for txs in by_account.values() for tx in txs]


_DERIVED_GAIN_FIELDS = ("realised_gain_gbp", "cost_basis_gbp", "proceeds_gbp", "unmatched_units")


def _with_disposal_gains(transactions: List[Any], holdings_doc: Optional[Dict[str, Any]] = None) -> List[dict]:
    """Copy one account's ledger with each SELL's Section 104 gain attached.

    The same derivation ``GET /transactions`` applies
    (``routes.transactions._transactions_from_doc``), so the reports' realised
    gains match the ledger. ``holdings_doc`` is the account's ``<account>.json``,
    whose holdings resolve ticker-less trades as the rebuild does (#8122).
    Stored derived fields are dropped first so a stale value never survives
    (#10801).
    """
    rows = [tx for tx in transactions if isinstance(tx, dict)]
    old_holdings = (holdings_doc or {}).get("holdings")
    gains = compute_disposal_gains(rows, old_holdings if isinstance(old_holdings, list) else None)
    enriched: List[dict] = []
    for idx, tx in enumerate(rows):
        row = {key: value for key, value in tx.items() if key not in _DERIVED_GAIN_FIELDS}
        gain = gains.get(idx)
        if gain is not None:
            row.update(asdict(gain))
        enriched.append(row)
    return enriched


def _load_transactions(owner: str) -> List[dict]:
    if config.app_env == "aws":
        return _load_transactions_s3(owner)
    records: List[dict] = []
    for root in _transaction_roots():
        owner_dir = Path(root) / owner
        if not owner_dir.exists():
            continue
        for path in owner_dir.glob("*_transactions.json"):
            try:
                with open(path, "r", encoding="utf-8") as fp:
                    data = json.load(fp)
            except (OSError, json.JSONDecodeError) as exc:
                logger.warning("failed to read %s: %s", path, sanitise_log_value(exc))
                continue
            txs = data.get("transactions") if isinstance(data, dict) else None
            if isinstance(txs, list):
                account = normalise_account_file_name(path.name.removesuffix("_transactions.json"))
                holdings_doc = load_account_holdings_file(owner_dir / f"{account}.json", owner, account)
                records.extend(_with_disposal_gains(txs, holdings_doc))
    return records


def _ledger_return_and_drawdown(
    owner: str, start: Optional[date], end: Optional[date]
) -> tuple[Optional[float], Optional[float]]:
    """Ledger TWR and max drawdown over ``[start, end]`` (#9637).

    Same basis as the periodic report, so interest and dividends count as
    return. ``(None, None)`` when the owner has no ledger in the window --
    never a fallback to the current-holdings series, which prices today's
    units and cash backwards and so excludes income.
    """
    through = end or date.today()
    perf = ledger_performance.build_ledger_performance(ledger_performance.load_owner_ledgers(owner), through)
    if perf is None:
        return None, None
    after = start - timedelta(days=1) if start else None
    dd = ledger_performance.drawdown(perf.returns, after, through)
    return ledger_performance.chained_return(perf.returns, after, through), dd.max_drawdown if dd else None


def _compile_summary(
    owner: str, start: Optional[date] = None, end: Optional[date] = None
) -> tuple[ReportData, Dict[str, Any]]:
    txs = _load_transactions(owner)
    realized = 0.0
    unknown_cost_sells = 0
    income = 0.0
    for t in txs:
        try:
            d = datetime.fromisoformat(t.get("date")) if t.get("date") else None
        except Exception:
            d = None
        if start and d and d.date() < start:
            continue
        if end and d and d.date() > end:
            continue
        typ = (t.get("type") or "").upper()
        if typ == "SELL":
            # The Section 104 gain, not the sale proceeds (#10801). A sell
            # drawing on units of unknown cost has no gain and is counted
            # instead of guessed.
            gain = t.get("realised_gain_gbp")
            if isinstance(gain, (int, float)):
                realized += float(gain)
            else:
                unknown_cost_sells += 1
        elif typ in {"DIVIDEND", "INTEREST"} and not is_attribution_only(t):
            income += float(t.get("amount_minor") or 0.0) / 100.0

    perf = portfolio_utils.compute_owner_performance(owner)
    hist = perf.get("history", [])
    if start or end:
        filtered: List[dict] = []
        for row in hist:
            try:
                d = datetime.fromisoformat(row["date"]).date()
            except Exception:
                continue
            if start and d < start:
                continue
            if end and d > end:
                continue
            filtered.append(row)
        hist = filtered
    # The history rows keep the current-holdings value series for the value
    # chart; the headline figures use the ledger basis (#9637).
    cumulative, max_drawdown = _ledger_return_and_drawdown(owner, start, end)
    data = ReportData(
        owner=owner,
        start=start,
        end=end,
        realized_gains_gbp=realized,
        income_gbp=income,
        realized_gains_unknown_cost_sells=unknown_cost_sells,
        cumulative_return=cumulative,
        max_drawdown=max_drawdown,
        history=hist,
    )
    return data, perf


def compile_report(owner: str, start: Optional[date] = None, end: Optional[date] = None) -> ReportData:
    data, _perf = _compile_summary(owner, start=start, end=end)
    return data


def _section_to_dataframe(section: ReportSectionData) -> pd.DataFrame:
    rows = [dict(row) for row in section.rows]
    df = pd.DataFrame(rows)
    if not df.empty:
        column_order = [column.key for column in section.schema.columns]
        for col in column_order:
            if col not in df.columns:
                df[col] = None
        df = df[column_order]
        rename_map = {column.key: column.label for column in section.schema.columns}
        df = df.rename(columns=rename_map)
    else:
        df = pd.DataFrame(columns=[column.label for column in section.schema.columns])
    return df


def report_to_csv(document: ReportDocument) -> bytes:
    buf = io.StringIO()
    buf.write(f"# Template: {document.template.name}\n")
    buf.write(f"# Owner: {document.owner}\n")
    if document.parameters:
        for key, value in sorted(document.parameters.items()):
            buf.write(f"# {key}: {value}\n")
    for idx, section in enumerate(document.sections):
        if idx == 0:
            buf.write("\n")
        else:
            buf.write("\n\n")
        buf.write(f"# Section: {section.schema.title}\n")
        df = _section_to_dataframe(section)
        df.to_csv(buf, index=False)
    return buf.getvalue().encode("utf-8")


def report_to_pdf(document: ReportDocument) -> bytes:
    if canvas is None:
        raise RuntimeError("reportlab is required for PDF output")
    buf = io.BytesIO()
    # Disable PDF stream compression so smoke tests can assert key rendered
    # strings directly from raw bytes.
    try:
        c = canvas.Canvas(buf, pagesize=letter, pageCompression=0)
    except TypeError as exc:
        # Some tests monkeypatch canvas.Canvas with lightweight fakes that do
        # not accept reportlab-only kwargs. Fall back to the default signature
        # while preserving TypeError for unrelated constructor issues.
        if "pageCompression" not in str(exc):
            raise
        c = canvas.Canvas(buf, pagesize=letter)
    # Keep page content uncompressed so byte-level PDF assertions remain stable
    # in tests that verify rendered section text is present in the output.
    if hasattr(c, "setPageCompression"):
        c.setPageCompression(0)
    width, height = letter
    generated_at = document.generated_at.astimezone(UTC).strftime("%Y-%m-%d %H:%M UTC")
    page_number = 1

    def _format_gbp(value: Any) -> str:
        if value is None:
            return "\u2014"
        try:
            numeric = float(value)
        except (TypeError, ValueError):
            return str(value)
        return f"\xa3{numeric:,.2f}"

    # Percentage rendering convention:
    # - Keys ending in *_pct / containing "percent" are stored as percent points
    #   (0-100), so they are rendered directly (e.g. 45.32 -> 45.32%).
    # - Ratio-style fields (e.g. returns/drawdowns and audit "weight") are
    #   stored as fractions (0-1), so they are multiplied by 100 for display.
    def _format_percent(value: Any, *, value_is_ratio: bool) -> str:
        if value is None:
            return "\u2014"
        try:
            numeric = float(value)
        except (TypeError, ValueError):
            return str(value)
        if value_is_ratio:
            numeric *= 100.0
        return f"{numeric:.2f}%"

    def _format_cell_value(column: ReportColumnSchema, row_value: Any, units: Any = None) -> str:
        key = column.key.lower()
        label = column.label.lower()
        if row_value is None:
            return "\u2014"
        # Metric/value/units rows that mix kinds (the periodic risk section):
        # the row's units say how to read "value" -- a fraction or a number.
        if units == "fraction":
            return _format_percent(row_value, value_is_ratio=True)
        if units == "number":
            return _format_percent(row_value, value_is_ratio=False).rstrip("%")
        if any(token in key for token in ("_gbp", "amount", "price", "value")) or "gbp" in label:
            return _format_gbp(row_value)
        if "pct" in key or "percent" in key:
            return _format_percent(row_value, value_is_ratio=False)
        # Keep this block after the *_pct / percent check above so names like
        # "return_pct" remain percent-point values (not ratio-scaled).
        if "return" in key or "drawdown" in key or "weight" in key:
            return _format_percent(row_value, value_is_ratio=True)
        if column.type == "number":
            try:
                return f"{float(row_value):,.4f}"
            except (TypeError, ValueError):
                return str(row_value)
        return str(row_value)

    def _draw_footer() -> None:
        c.setFont("Helvetica", 8)
        c.drawString(40, 24, f"Generated: {generated_at}")
        c.drawRightString(width - 40, 24, f"Page {page_number}")

    def _draw_watermark(text: str) -> None:
        if not text:
            return
        c.saveState()
        c.setFillColorRGB(0.86, 0.86, 0.86)
        c.setFont("Helvetica-Bold", 64)
        c.translate(width / 2, height / 2)
        c.rotate(35)
        c.drawCentredString(0, 0, text)
        c.restoreState()

    def _new_page() -> None:
        nonlocal page_number
        _draw_footer()
        c.showPage()
        page_number += 1

    def _draw_title_page(watermark_text: str | None = None) -> None:
        if watermark_text:
            _draw_watermark(watermark_text)
        c.setFont("Helvetica-Bold", 24)
        c.drawString(40, height - 90, "AllotMint")
        c.setFont("Helvetica-Bold", 18)
        c.drawString(40, height - 135, document.template.name)
        c.setFont("Helvetica", 12)
        c.drawString(40, height - 170, f"Owner: {document.owner}")
        c.drawString(40, height - 190, f"Generated: {generated_at}")
        c.setFont("Helvetica-Bold", 10)
        c.drawString(40, height - 220, "CONFIDENTIAL")
        # Render user-visible parameters, excluding internal PDF rendering keys
        # such as "watermark" which would otherwise leak into the visible report.
        visible_params = {k: v for k, v in document.parameters.items() if k not in _PDF_INTERNAL_PARAM_KEYS}
        if visible_params:
            y = height - 245
            c.setFont("Helvetica", 10)
            for key, value in sorted(visible_params.items()):
                c.drawString(40, y, f"{key}: {value}")
                y -= 14

    def _write_header() -> None:
        c.setFont("Helvetica-Bold", 16)
        c.drawString(40, height - 50, document.template.name)
        c.setFont("Helvetica", 10)
        c.drawString(40, height - 68, f"Owner: {document.owner}")
        c.drawRightString(width - 40, height - 68, generated_at)

    def _start_content_page() -> float:
        _new_page()
        if watermark:
            _draw_watermark(watermark)
        _write_header()
        return height - 100

    def _write_wrapped_lines(
        text: str,
        x: float,
        y: float,
        max_width: float,
        line_height: float,
        *,
        min_y: float = 60,
        on_page_break: Callable[[], float] | None = None,
    ) -> float:
        words = text.split()
        if not words:
            return y
        min_words_before_wrap = 3
        line = words[0]
        line_word_count = 1
        for word in words[1:]:
            candidate = f"{line} {word}"
            if c.stringWidth(candidate, "Helvetica", 11) <= max_width or line_word_count < min_words_before_wrap:
                line = candidate
                line_word_count += 1
            else:
                if y < min_y and on_page_break is not None:
                    y = on_page_break()
                c.drawString(x, y, line)
                y -= line_height
                line = word
                line_word_count = 1
        if y < min_y and on_page_break is not None:
            y = on_page_break()
        c.drawString(x, y, line)
        return y - line_height

    def _draw_section_heading(section: ReportSectionData, y: float) -> float:
        c.setFont("Helvetica-Bold", 13)
        c.drawString(40, y, section.schema.title)
        y -= 14
        c.setLineWidth(0.5)
        c.line(40, y, width - 40, y)
        y -= 12
        if section.schema.description:
            c.setFont("Helvetica-Oblique", 9)
            c.drawString(40, y, section.schema.description)
            y -= 14
        return y

    def _draw_key_findings_section(section: ReportSectionData, y: float) -> float:
        findings = [str(row.get("finding", "")).strip() for row in section.rows if str(row.get("finding", "")).strip()]

        def _restart_key_findings_page() -> float:
            next_y = _start_content_page()
            next_y = _draw_section_heading(section, next_y)
            c.setFont("Helvetica", 11)
            return next_y

        c.setFont("Helvetica", 11)
        index = 1
        for finding in findings:
            if y < 90:
                y = _restart_key_findings_page()
            prefix = f"{index}. "
            c.drawString(40, y, prefix)
            y = _write_wrapped_lines(
                finding,
                x=58,
                y=y,
                max_width=width - 98,
                line_height=14,
                min_y=70,
                on_page_break=_restart_key_findings_page,
            )
            y -= 4
            index += 1
        return y - 6

    def _draw_section_header(section: ReportSectionData, y: float) -> float:
        heading_height = 26 + (14 if section.schema.description else 0)
        if y - heading_height < 60:
            y = _start_content_page()

        y = _draw_section_heading(section, y)
        if section.schema.source in _FINDINGS_SOURCES:
            return _draw_key_findings_section(section, y)

        if y < 80:
            y = _start_content_page()
        return y

    def _draw_section_table(section: ReportSectionData, start_y: float) -> float:
        y = start_y
        y = _draw_section_header(section, y)
        if section.schema.source in _FINDINGS_SOURCES:
            return y
        if Table is None:
            c.setFont("Helvetica", 9)
            for row in section.rows:
                line = " | ".join(
                    _format_cell_value(column, row.get(column.key), row.get("units"))
                    for column in section.schema.columns
                )
                c.drawString(40, y, line)
                y -= 12
            return y - 10

        headers = [column.label for column in section.schema.columns]
        body_rows = [
            [_format_cell_value(column, row.get(column.key), row.get("units")) for column in section.schema.columns]
            for row in section.rows
        ]
        if body_rows:
            table_data = [headers, *body_rows]
        else:
            table_data = [headers, ["No rows"] + [""] * (len(headers) - 1)]
        table_width = width - 80
        col_width = table_width / max(len(headers), 1)
        table = Table(table_data, colWidths=[col_width] * len(headers), repeatRows=1)
        table_style = TableStyle(
            [
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 8),
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E6ECF5")),
                ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#C7D2E3")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
        for row_idx in range(1, len(table_data)):
            if row_idx % 2 == 0:
                table_style.add("BACKGROUND", (0, row_idx), (-1, row_idx), colors.HexColor("#F7F9FC"))
        for idx, column in enumerate(section.schema.columns):
            if column.type == "number" or column.key.lower() in {"value", "amount_gbp", "price"}:
                table_style.add("ALIGN", (idx, 1), (idx, -1), "RIGHT")
        table.setStyle(table_style)

        # Initial layout check: does the table fit on the current page?
        _, table_height = table.wrapOn(c, table_width, y - 60)
        if y - table_height < 50:
            # Table doesn't fit — start a new page and re-wrap against the full
            # available height so layout is computed correctly for the new page.
            _new_page()
            if watermark:
                _draw_watermark(watermark)
            c.setFont("Helvetica-Bold", 12)
            c.drawString(40, height - 60, document.template.name)
            c.setFont("Helvetica", 9)
            c.drawString(40, height - 76, f"Owner: {document.owner}")
            y = _draw_section_header(section, height - 100)
            _, table_height = table.wrapOn(c, table_width, y - 60)
        table.drawOn(c, 40, y - table_height)
        return y - table_height - 14

    c.setTitle(document.template.name)
    watermark = str(document.parameters.get("watermark", "")).strip() or None
    _draw_title_page(watermark)
    y_cursor = _start_content_page()
    for section in document.sections:
        if y_cursor < 120:
            y_cursor = _start_content_page()
        y_cursor = _draw_section_table(section, y_cursor)
    _draw_footer()
    c.save()
    return buf.getvalue()
