"""Router registration for the FastAPI application."""

from __future__ import annotations

from fastapi import Depends, FastAPI

import backend.auth as auth
from backend.config import Config
from backend.routes.account_providers import router as account_providers_router
from backend.routes.agent import router as agent_router
from backend.routes.alert_settings import router as alert_settings_router
from backend.routes.alerts import router as alerts_router
from backend.routes.allowance_guardian import router as allowance_guardian_router
from backend.routes.analytics import router as analytics_router
from backend.routes.app_update import router as app_update_router
from backend.routes.approvals import router as approvals_router
from backend.routes.aws_costs_admin import router as aws_costs_admin_router
from backend.routes.bots import router as bots_router
from backend.routes.bots_digest import router as bots_digest_router
from backend.routes.cash_deployment import router as cash_deployment_router
from backend.routes.cash_drag import router as cash_drag_router
from backend.routes.chat import create_router as create_chat_router
from backend.routes.chat_history import router as chat_history_router
from backend.routes.compliance import router as compliance_router
from backend.routes.config import router as config_router
from backend.routes.config import write_router as config_write_router
from backend.routes.data_backup import router as data_backup_router
from backend.routes.data_explorer import router as data_explorer_router
from backend.routes.data_quality import router as data_quality_router
from backend.routes.data_quality_admin import router as data_quality_admin_router
from backend.routes.data_quality_admin import write_router as data_quality_admin_write_router
from backend.routes.data_sources import router as data_sources_router
from backend.routes.data_steward import router as data_steward_router
from backend.routes.data_sync import router as data_sync_router
from backend.routes.decision_journal import router as decision_journal_router
from backend.routes.events import router as events_router
from backend.routes.fund_upkeep import router as fund_upkeep_router
from backend.routes.fx import router as fx_router
from backend.routes.goals import router as goals_router
from backend.routes.import_runs import router as import_runs_router
from backend.routes.instrument import router as instrument_router
from backend.routes.instrument_admin import router as instrument_admin_router
from backend.routes.instrument_notes import router as instrument_notes_router
from backend.routes.investment_plan import router as investment_plan_router
from backend.routes.last_visit import router as last_visit_router
from backend.routes.logs import router as logs_router
from backend.routes.market import router as market_router
from backend.routes.mcp_server_admin import router as mcp_server_admin_router
from backend.routes.metrics import router as metrics_router
from backend.routes.models import router as models_router
from backend.routes.movers import router as movers_router
from backend.routes.news import router as news_router
from backend.routes.nudges import router as nudges_router
from backend.routes.opportunities import router as opportunities_router
from backend.routes.pension import router as pension_router
from backend.routes.performance import router as performance_router
from backend.routes.plan_brief import router as plan_brief_router
from backend.routes.plan_verdict import router as plan_verdict_router
from backend.routes.portfolio import public_router as public_portfolio_router
from backend.routes.portfolio import router as portfolio_router
from backend.routes.portfolio_scenarios import router as portfolio_scenarios_router
from backend.routes.price_triggers import router as price_triggers_router
from backend.routes.property import router as property_router
from backend.routes.query import router as query_router
from backend.routes.quest_routes import router as quest_router
from backend.routes.quotes import router as quotes_router
from backend.routes.rebalance import router as rebalance_router
from backend.routes.reconciliation import router as reconciliation_router
from backend.routes.reports import router as reports_router
from backend.routes.retirement_readiness import router as retirement_readiness_router
from backend.routes.scenario import router as scenario_router
from backend.routes.screener import router as screener_router
from backend.routes.setup import router as setup_router
from backend.routes.signup import create_router as create_signup_router
from backend.routes.sleeves import router as sleeves_router
from backend.routes.strategies import router as strategies_router
from backend.routes.support import router as support_router
from backend.routes.tax import router as tax_router
from backend.routes.timeseries_admin import router as timeseries_admin_router
from backend.routes.timeseries_edit import router as timeseries_edit_router
from backend.routes.timeseries_meta import router as timeseries_router
from backend.routes.trading_agent import router as trading_agent_router
from backend.routes.trading_costs import router as trading_costs_router
from backend.routes.trail import router as trail_router
from backend.routes.transactions import router as transactions_router
from backend.routes.transactions_csv import router as transactions_csv_router
from backend.routes.trend_watch import router as trend_watch_router
from backend.routes.user_config import router as user_config_router
from backend.routes.virtual_portfolio import router as virtual_portfolio_router
from backend.routes.watchlists import router as watchlists_router


def register_routers(app: FastAPI, cfg: Config) -> None:
    """Register the API routers with auth dependencies applied as needed."""

    protected = [] if cfg.disable_auth else [Depends(auth.get_current_user)]

    app.include_router(public_portfolio_router)
    app.include_router(setup_router, dependencies=protected)
    app.include_router(portfolio_router, dependencies=protected)
    app.include_router(performance_router, dependencies=protected)
    app.include_router(opportunities_router)
    app.include_router(instrument_router)
    app.include_router(instrument_admin_router, dependencies=protected)
    app.include_router(fund_upkeep_router, dependencies=protected)
    app.include_router(timeseries_router)
    app.include_router(data_quality_router)
    app.include_router(data_quality_admin_router, dependencies=protected)
    if cfg.enable_data_quality_admin:
        # Mutating fix/undo routes only exist when the admin surface is
        # enabled; with the flag off they 404 rather than merely being
        # hidden from the SPA (#6739).
        app.include_router(data_quality_admin_write_router, dependencies=protected)
    app.include_router(data_steward_router, dependencies=protected)
    app.include_router(data_sources_router, dependencies=protected)
    app.include_router(timeseries_edit_router)
    app.include_router(timeseries_admin_router, dependencies=protected)
    app.include_router(data_explorer_router, dependencies=protected)
    # Must precede transactions_router: its DELETE /accounts/{owner}/{account}
    # would otherwise capture DELETE /accounts/{owner}/approvals.
    app.include_router(approvals_router, dependencies=protected)
    app.include_router(transactions_router)
    app.include_router(transactions_csv_router)
    app.include_router(account_providers_router, dependencies=protected)
    app.include_router(data_backup_router, dependencies=protected)
    app.include_router(property_router, dependencies=protected)
    app.include_router(alert_settings_router, dependencies=protected)
    app.include_router(alerts_router, dependencies=protected)
    app.include_router(price_triggers_router, dependencies=protected)
    app.include_router(instrument_notes_router, dependencies=protected)
    app.include_router(nudges_router, dependencies=protected)
    app.include_router(quest_router, dependencies=protected)
    app.include_router(trail_router, dependencies=protected)
    app.include_router(create_chat_router(app.state.limiter, cfg.chat_rate_limit), dependencies=protected)
    app.include_router(chat_history_router, dependencies=protected)
    app.include_router(watchlists_router, dependencies=protected)
    app.include_router(last_visit_router, dependencies=protected)
    app.include_router(compliance_router)
    app.include_router(screener_router)
    app.include_router(create_signup_router(app.state.limiter, cfg.signup_rate_limit))
    app.include_router(support_router)
    if cfg.app_env == "local":
        # Self-update pulls into the local git checkout; AWS runs an immutable
        # Lambda image, so the route only exists for local deployments.
        app.include_router(app_update_router, dependencies=protected)
        # Same for the MCP server's status/restart: locally it is a process
        # this machine runs; on AWS it is a Lambda (#9654).
        app.include_router(mcp_server_admin_router, dependencies=protected)
    app.include_router(query_router, dependencies=protected)
    app.include_router(reconciliation_router, dependencies=protected)
    app.include_router(virtual_portfolio_router, dependencies=protected)
    app.include_router(metrics_router)
    app.include_router(analytics_router, dependencies=protected)
    app.include_router(agent_router)
    app.include_router(trading_agent_router, dependencies=protected)
    app.include_router(trading_costs_router, dependencies=protected)
    app.include_router(trend_watch_router, dependencies=protected)
    app.include_router(bots_router, dependencies=protected)
    app.include_router(rebalance_router)
    app.include_router(strategies_router)
    app.include_router(portfolio_scenarios_router)
    app.include_router(sleeves_router)
    app.include_router(investment_plan_router)
    app.include_router(cash_deployment_router)
    app.include_router(cash_drag_router)
    app.include_router(decision_journal_router)
    app.include_router(plan_brief_router)
    app.include_router(plan_verdict_router)
    app.include_router(config_router)
    app.include_router(config_write_router, dependencies=protected)
    app.include_router(quotes_router)
    app.include_router(news_router)
    app.include_router(market_router)
    app.include_router(fx_router)
    app.include_router(movers_router)
    app.include_router(models_router)
    app.include_router(user_config_router, dependencies=protected)
    app.include_router(aws_costs_admin_router, dependencies=protected)
    app.include_router(data_sync_router, dependencies=protected)
    app.include_router(events_router)
    app.include_router(scenario_router)
    app.include_router(logs_router)
    app.include_router(goals_router, dependencies=protected)
    app.include_router(tax_router)
    app.include_router(allowance_guardian_router, dependencies=protected)
    app.include_router(pension_router)
    app.include_router(retirement_readiness_router)
    app.include_router(reports_router, dependencies=protected)
    app.include_router(bots_digest_router, dependencies=protected)
    app.include_router(import_runs_router, dependencies=protected)
