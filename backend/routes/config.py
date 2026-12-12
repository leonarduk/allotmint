from __future__ import annotations

import logging
import os
from copy import deepcopy
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from backend import config_module
from backend.chat import availability
from backend.config import (
    ConfigValidationError,
    _project_config_path,
    validate_google_auth,
)
from backend.config_validation import ConfigFieldError, validate_config_changes
from backend.contracts_spa import ConfigContract
from backend.logging_setup import sanitise_log_value
from backend.routes._admin import request_is_deployment_admin, require_deployment_admin
from backend.utils.yaml_edit import YamlEditError, write_yaml_preserving

_TRUE_STRINGS = {"1", "true", "yes"}
_FALSE_STRINGS = {"0", "false", "no"}

# Secret/credential fields on backend.config.Config that must never leave the
# process in an HTTP response body. GET /config returns the full serialised
# Config to the SPA, so these are redacted before serialise_config() returns.
_SECRET_CONFIG_FIELDS = (
    "telegram_bot_token",
    "alpha_vantage_key",
    "yahoo_news_key",
    "google_news_key",
    "sns_topic_arn",
)


def _normalise_google_auth_flag(value: Any) -> bool | None | Any:
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, int):
        if value in (0, 1):
            return bool(value)
        return value
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        lowered = stripped.lower()
        if lowered in _TRUE_STRINGS:
            return True
        if lowered in _FALSE_STRINGS:
            return False
    return value


router = APIRouter(prefix="/config", tags=["config"])

# Mutating endpoints, admin only (#11624). Registered by
# backend/bootstrap/routers.py with the ``protected`` auth dependency, while
# ``router`` (GET /config) stays public because the SPA reads it before login
# (#11064).
write_router = APIRouter(prefix="/config", tags=["config"], dependencies=[Depends(require_deployment_admin)])

logger = logging.getLogger(__name__)


@router.get("/access")
def get_access(is_admin: bool = Depends(request_is_deployment_admin)) -> Dict[str, bool]:
    """What the caller may do, so the menu lists only pages the server will serve."""

    return {"is_admin": is_admin}


def deep_merge(dst: Dict[str, Any], src: Dict[str, Any]) -> None:
    for key, value in src.items():
        if isinstance(value, dict) and isinstance(dst.get(key), dict):
            deep_merge(dst[key], value)
        else:
            dst[key] = value


def serialise_config(cfg: config_module.Config) -> ConfigContract:
    """
    Save config to pydantic ConfigContract
    """
    data = asdict(cfg)
    for secret_field in _SECRET_CONFIG_FIELDS:
        data.pop(secret_field, None)
    # Picked through GET/PUT /config/ai, not edited as a generic setting.
    data.pop("ai_provider", None)
    data.pop("ai_model", None)
    tabs = data.get("tabs")
    if isinstance(tabs, dict):
        serialised_tabs = {
            ("trade-compliance" if key == "trade_compliance" else key): value for key, value in tabs.items()
        }
        data["tabs"] = serialised_tabs
    disabled = data.get("disabled_tabs")
    if isinstance(disabled, list):
        data["disabled_tabs"] = ["trade-compliance" if item == "trade_compliance" else item for item in disabled]
    raw = data.pop("aws_ui_auth", None)
    if isinstance(raw, dict) and raw.get("enabled"):
        data["awsUiAuth"] = {
            "enabled": raw["enabled"],
            "domain": raw.get("domain"),
            "clientId": raw.get("client_id"),
        }
    return data


def _normalise_config_structure(raw: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {"ui": {}, "auth": {}}

    data: Dict[str, Any] = deepcopy(raw)

    ui_raw = data.get("ui")
    ui_section = ui_raw if isinstance(ui_raw, dict) else {}
    if "tabs" in data:
        tabs_value = data.pop("tabs")
        if isinstance(ui_section.get("tabs"), dict) and isinstance(tabs_value, dict):
            # Stored tabs are the base; the incoming payload overrides -- not
            # the other way around. (Previously `deep_merge(tabs_value,
            # ui_section["tabs"])` let the already-stored value win over any
            # key present in both, so a top-level `tabs` payload could never
            # actually change an existing tab. See #6844.)
            deep_merge(ui_section["tabs"], tabs_value)
        else:
            ui_section["tabs"] = tabs_value
    for key in ["theme", "relative_view_enabled"]:
        if key in data:
            ui_section[key] = data.pop(key)
    data["ui"] = ui_section

    auth_raw = data.get("auth")
    auth_section = auth_raw if isinstance(auth_raw, dict) else {}
    for key in [
        "google_auth_enabled",
        "google_client_id",
        "disable_auth",
        "allowed_emails",
        "local_login_email",
    ]:
        if key in data:
            auth_section[key] = data.pop(key)
    data["auth"] = auth_section

    return data


def _route_flat_keys_into_sections(incoming: Dict[str, Any], stored: Dict[str, Any]) -> tuple[Dict[str, Any], set]:
    """Move incoming top-level scalar keys into the stored section that defines them.

    The Settings page sends flat keys (``stooq_timeout``), but config.yaml
    keeps most keys in sections (``market_data.stooq_timeout``) and
    ``backend.config._flatten_dict`` lets the section value win over a
    top-level duplicate. Merging a flat key at the top level therefore wrote
    a dead copy and the edit was silently ignored (#7895). Keys no section
    defines (e.g. ``base_currency``) stay top-level.

    If the same payload also sets the key inside that section explicitly
    (``{"stooq_timeout": 3, "market_data": {"stooq_timeout": 99}}``), the
    nested value wins whatever the key order, and the flat copy is dropped
    (#7904).

    Returns the rewritten payload and the set of keys that were routed.
    """

    routed = deepcopy(incoming)
    routed_keys = set()
    for key, value in incoming.items():
        if isinstance(value, dict):
            continue
        sections = [name for name, section in stored.items() if isinstance(section, dict) and key in section]
        if len(sections) != 1 or not isinstance(routed.get(sections[0], {}), dict):
            continue
        routed.pop(key)
        routed.setdefault(sections[0], {}).setdefault(key, value)
        routed_keys.add(key)
    return routed, routed_keys


def _check_incoming(payload: Dict[str, Any], incoming: Dict[str, Any], stored: Dict[str, Any]) -> None:
    """Raise :class:`ConfigFieldError` if the update would damage a setting."""
    # Checked on the raw payload: normalising replaces a non-mapping ``ui`` or
    # ``auth`` with an empty section, which would report success and save nothing.
    for name in ("ui", "auth"):
        if name in payload and not isinstance(payload[name], dict):
            raise ConfigFieldError(name, f"must be a group of named settings, got {payload[name]!r}")
    validate_config_changes(incoming, stored)


def _drop_added_placeholders(
    persisted: Dict[str, Any], stored: Dict[str, Any], incoming: Optional[Dict[str, Any]] = None
) -> None:
    """Remove the empty ``ui``/``auth`` entries that normalising adds to a file without them.

    A ``google_auth_enabled`` the caller sent (even ``null``, meaning "cleared") is
    kept: only a placeholder the caller never sent is dropped (#11635).
    """
    stored_auth = stored.get("auth")
    incoming_auth = (incoming or {}).get("auth")
    sent_google_auth = isinstance(incoming_auth, dict) and "google_auth_enabled" in incoming_auth
    auth = persisted.get("auth")
    if isinstance(auth, dict) and auth.get("google_auth_enabled") is None and not sent_google_auth:
        if not isinstance(stored_auth, dict) or "google_auth_enabled" not in stored_auth:
            auth.pop("google_auth_enabled", None)
    for name in ("ui", "auth"):
        if persisted.get(name) == {} and name not in stored:
            persisted.pop(name)


@router.get("")
def read_config() -> Dict[str, Any]:
    """Return the full application configuration."""
    return serialise_config(config_module.config)


# _meta key the allotmint-pro MCP server sets on a tool that cannot work yet
# (e.g. search_web without ALLOTMINT_MCP_BRAVE_API_KEY); its value is a reason
# safe to show (#9198).
NOT_CONFIGURED_META_KEY = "allotmint/not_configured"


def _not_configured_reason(meta: Any) -> Optional[str]:
    reason = meta.get(NOT_CONFIGURED_META_KEY) if isinstance(meta, dict) else None
    if not isinstance(reason, str) or not reason.strip():
        return None
    return reason.strip()


async def _list_mcp_server_tools(mcp_server_url: str) -> List[Dict[str, Any]]:
    from backend.chat.mcp_tools_client import mcp_session

    async with mcp_session(mcp_server_url) as session:
        result = await session.list_tools()
    return [
        {
            "name": tool.name,
            "description": tool.description or "",
            "not_configured": _not_configured_reason(getattr(tool, "meta", None)),
        }
        for tool in result.tools
    ]


@router.get("/mcp-tools")
async def read_mcp_tools() -> Dict[str, Any]:
    """Every chat assistant tool with its admin on/off switch (``mcp.mcp_tools``), plus the toolsets.

    Tools come from the MCP server's listing plus every local tool the chat
    backend can offer (``local_tool_summaries``, #8504). The MCP server hides
    tools that are switched off, so names already in the config are added
    back; old names of merged tools are folded into the tools they became
    (``LEGACY_TOOL_NAMES``, #8587), so they never show up as rows of their own.
    ``enabled`` is the tool's own switch (on unless the config says false);
    ``toolset`` is the MCP toolset it belongs to, or ``None`` for local tools
    and tools allotmint does not know. ``toolsets`` lists every toolset with its
    ``mcp.mcp_toolsets`` switch; a tool is only usable when both are on.
    ``not_configured`` is the MCP server's reason a listed
    tool cannot work yet (e.g. a missing API key), else ``None``. ``mcp_error``
    is set when the MCP server could not be listed, in which case only the
    configured and local tools are returned.
    """
    from backend.chat.local_tools import local_tool_summaries
    from backend.chat.tool_switches import TOOLSET_OF, TOOLSETS, tool_switch_map, toolset_switch_map

    cfg = config_module.config
    switches = tool_switch_map()
    toolset_switches = toolset_switch_map()
    tools: Dict[str, Dict[str, Any]] = {}
    mcp_error = None
    if cfg.mcp_server_url:
        try:
            for tool in await _list_mcp_server_tools(cfg.mcp_server_url):
                tools[tool["name"]] = tool
        except Exception as exc:  # noqa: BLE001 - reported to the admin page, not swallowed
            # Details go to the log only: an exception message can carry internal
            # URLs or stack details that shouldn't reach the browser.
            logger.warning("Listing MCP tools failed: %s", sanitise_log_value(exc))
            mcp_error = "Could not list the MCP server's tools; see the backend log for details."
    else:
        mcp_error = "MCP_SERVER_URL is not set, so only configured and local tools are listed."
    for tool in local_tool_summaries():
        tools.setdefault(tool["name"], tool)
    for name in switches:
        tools.setdefault(name, {"name": name, "description": ""})
    return {
        "tools": [
            {
                **tool,
                "toolset": TOOLSET_OF.get(name),
                "enabled": switches.get(name, True) is not False,
                "not_configured": tool.get("not_configured"),
            }
            for name, tool in sorted(tools.items())
        ],
        "toolsets": [{"name": name, "enabled": toolset_switches.get(name, True) is not False} for name in TOOLSETS],
        "mcp_error": mcp_error,
    }


def _migrate_legacy_mcp_tools(incoming: Dict[str, Any], merged: Dict[str, Any]) -> None:
    """Fold old names of merged tools in the saved ``mcp.mcp_tools`` into their new names (#8587).

    Only when the payload sets ``mcp.mcp_tools``: ``deep_merge`` keeps keys the
    payload leaves out, so without this the old keys stored on disk would be
    written back on every save of the admin page.
    """
    from backend.chat.tool_switches import migrate_legacy_tool_switches

    incoming_mcp = incoming.get("mcp")
    merged_mcp = merged.get("mcp")
    if not isinstance(incoming_mcp, dict) or not isinstance(merged_mcp, dict):
        return
    if not isinstance(incoming_mcp.get("mcp_tools"), dict) or not isinstance(merged_mcp.get("mcp_tools"), dict):
        return
    merged_mcp["mcp_tools"] = migrate_legacy_tool_switches(merged_mcp["mcp_tools"])


@write_router.get("/sources")
def read_config_sources() -> Dict[str, Dict[str, str]]:
    """Settings an environment variable sets instead of config.yaml (#11625).

    Admin only, like editing: the Support page marks these as read-only. Only
    variable names are returned, never their values.
    """
    return config_module.environment_sources()


class AiSelection(BaseModel):
    """The AI to use; both ``None`` goes back to the environment's default."""

    provider: Optional[str] = None
    model: Optional[str] = None


@write_router.get("/ai")
async def read_ai_config() -> Dict[str, Any]:
    """Which AI is used, which others are available, and the features using it.

    Admin only. Provider and model names only: never keys or server URLs.
    """
    return await availability.describe_ai(config_module.config)


@write_router.put("/ai", response_model=None)
async def update_ai_config(selection: AiSelection) -> Dict[str, Any] | JSONResponse:
    """Save the AI every feature uses; only an available one is accepted."""
    state = await availability.describe_ai(config_module.config)
    if (selection.provider is not None or selection.model is not None) and not availability.is_available(
        state, selection.provider, selection.model
    ):
        raise HTTPException(400, "That AI is not configured on this server.")
    saved = await run_in_threadpool(_save_config, {"ai_provider": selection.provider, "ai_model": selection.model})
    if isinstance(saved, JSONResponse):
        return saved
    return availability.with_current(state, config_module.config)


_AI_CHOICE_KEYS = {"ai_provider", "ai_model"}


@write_router.put("", response_model=None)
def update_config(payload: Dict[str, Any]) -> Dict[str, Any] | JSONResponse:
    """Update configuration values and persist them to ``config.yaml``."""
    # Sections are flattened on load, so look one level down too. The AI choice
    # is only saved by PUT /config/ai, which checks that it is available.
    sections = [value for value in (payload or {}).values() if isinstance(value, dict)]
    if any(_AI_CHOICE_KEYS & set(section) for section in [payload or {}, *sections]):
        raise HTTPException(400, "Choose the AI with PUT /config/ai.")
    return _save_config(payload)


def _save_config(payload: Dict[str, Any]) -> Dict[str, Any] | JSONResponse:
    path: Path = _project_config_path()
    stored_data: Dict[str, Any] = {}
    if path.exists():
        try:
            with path.open("r", encoding="utf-8") as fh:
                file_data = yaml.safe_load(fh) or {}
                if isinstance(file_data, dict):
                    stored_data = file_data
        except Exception as exc:  # pragma: no cover - defensive
            raise HTTPException(500, f"Failed to read config: {exc}")

    existing_data = _normalise_config_structure(stored_data)

    incoming_payload: Dict[str, Any] = payload or {}

    # Normalise each side (stored vs incoming) independently *before*
    # merging, rather than merging the raw dicts and normalising the blend.
    # A raw merge can't tell whether a top-level `tabs` key or a `ui.tabs`
    # key represents the incoming value or the already-stored one -- e.g. a
    # legacy on-disk `tabs` key merged against an incoming `ui.tabs` payload
    # needs the incoming value to win, while an incoming top-level `tabs`
    # payload merged against an already-migrated stored `ui.tabs` also needs
    # the incoming value to win. Normalising first makes both sides use the
    # same `ui.tabs` shape, so a single deep_merge with a clear
    # existing-then-incoming precedence resolves both cases correctly (#6844).
    data = deepcopy(existing_data)
    incoming: Dict[str, Any] = {}
    if incoming_payload:
        incoming, routed_keys = _route_flat_keys_into_sections(
            _normalise_config_structure(incoming_payload), existing_data
        )
        try:
            _check_incoming(incoming_payload, incoming, existing_data)
        except ConfigFieldError as exc:
            logger.error("Rejected invalid config update: %s", sanitise_log_value(exc))
            # ``field`` lets the Support page put the message next to the input.
            # Built from the validator's own wording, never the exception's text.
            detail = f"{exc.field}: {exc.reason}"
            return JSONResponse(status_code=400, content={"detail": detail, "field": exc.field})
        deep_merge(data, incoming)
        _migrate_legacy_mcp_tools(incoming, data)
        # A stale top-level duplicate of a routed key is dead (the section
        # wins on load), so drop it rather than leave it contradicting the
        # value just saved.
        for key in routed_keys:
            data.pop(key, None)

    auth_section = data.get("auth", {}) if isinstance(data, dict) else {}
    if not isinstance(auth_section, dict):
        auth_section = {}
        data["auth"] = auth_section

    raw_google_auth_flag = auth_section.get("google_auth_enabled")
    persisted_google_auth_enabled = _normalise_google_auth_flag(raw_google_auth_flag)
    effective_google_auth_enabled = persisted_google_auth_enabled
    persisted_google_client_id = auth_section.get("google_client_id")
    if isinstance(persisted_google_client_id, str):
        persisted_google_client_id = persisted_google_client_id.strip() or None

    google_client_id = persisted_google_client_id
    env_google_auth = os.getenv("GOOGLE_AUTH_ENABLED")
    env_forced_google_auth = False
    if env_google_auth is not None:
        env_val_raw = env_google_auth.strip()
        if env_val_raw:
            env_val = env_val_raw.lower()
            if env_val in _TRUE_STRINGS:
                effective_google_auth_enabled = True
                env_forced_google_auth = True
            elif env_val in _FALSE_STRINGS:
                effective_google_auth_enabled = False
            else:
                raise HTTPException(
                    status_code=400,
                    detail="GOOGLE_AUTH_ENABLED must be one of '1', 'true', 'yes', '0', 'false', 'no'",
                )

    env_google_client_id = os.getenv("GOOGLE_CLIENT_ID")
    env_missing_client_id = False
    env_client_id_provided = False
    if env_google_client_id is not None:
        env_val = env_google_client_id.strip()
        if env_val:
            google_client_id = env_val
            env_client_id_provided = True
        elif google_client_id is None and env_forced_google_auth:
            env_missing_client_id = True

    if (
        not env_client_id_provided
        and env_forced_google_auth
        and effective_google_auth_enabled is True
        and google_client_id is None
    ):
        env_missing_client_id = True

    if persisted_google_auth_enabled not in (True, False, None):
        raise HTTPException(
            status_code=400,
            detail="google_auth_enabled must be a boolean or null value",
        )

    auth_section["google_auth_enabled"] = persisted_google_auth_enabled

    if persisted_google_auth_enabled is True:
        try:
            validate_google_auth(persisted_google_auth_enabled, google_client_id)
        except ConfigValidationError as exc:
            logger.error("Invalid config update: %s", sanitise_log_value(exc))
            raise HTTPException(status_code=400, detail=str(exc))

    has_changes = data != existing_data

    persisted_data = deepcopy(data)
    persisted_auth_section = persisted_data.get("auth", {}) if isinstance(persisted_data, dict) else {}
    if not isinstance(persisted_auth_section, dict):
        persisted_auth_section = {}
        persisted_data["auth"] = persisted_auth_section

    persisted_auth_section["google_auth_enabled"] = persisted_google_auth_enabled
    if persisted_google_client_id is None:
        persisted_auth_section.pop("google_client_id", None)
    else:
        persisted_auth_section["google_client_id"] = persisted_google_client_id

    # Validate *before* writing. reload_config() below is what actually runs
    # validate_tabs()/the rest of the config validation, so writing first meant
    # an invalid document (an unknown ``ui.tabs`` key, a non-boolean feature
    # flag, ...) was persisted and only *then* rejected with a 400. Because
    # backend/config.py calls load_config() at import time, that left
    # config.yaml in a state where every subsequent backend start -- local dev
    # and docker, where the file is writable -- died with a
    # ConfigValidationError. Pre-validating the merged document keeps a bad
    # payload from ever reaching disk. Google auth is excluded because this
    # handler does its own (more permissive) check above.
    try:
        config_module.validate_config_data(persisted_data)
    except ConfigValidationError as exc:
        logger.error("Rejected invalid config update: %s", sanitise_log_value(exc))
        raise HTTPException(status_code=400, detail=str(exc))
    except TypeError as exc:
        # e.g. an unknown key in the ``trading_agent`` section, which reaches
        # TradingAgentConfig(**...) as an unexpected keyword argument. The raw
        # exception message can name internal classes/arguments, so it is
        # logged server-side only and never echoed back to the client.
        logger.exception("Rejected invalid config update: %s", sanitise_log_value(exc))
        raise HTTPException(
            status_code=400,
            detail="Invalid configuration: one or more fields have incorrect types or unknown keys",
        )

    if has_changes:
        _drop_added_placeholders(persisted_data, stored_data, incoming)
        try:
            write_yaml_preserving(path, persisted_data)
        except YamlEditError as exc:
            logger.error("Could not edit config file: %s", sanitise_log_value(exc))
            raise HTTPException(500, f"Could not save without damaging config.yaml ({exc}); edit the file by hand.")
        except Exception as exc:
            raise HTTPException(500, f"Failed to write config: {exc}")

    if env_missing_client_id:
        logger.warning(
            "GOOGLE_AUTH_ENABLED is true via environment but GOOGLE_CLIENT_ID is missing; "
            "returning persisted configuration"
        )
        return serialise_config(config_module.config)

    try:
        cfg = config_module.reload_config()
        return serialise_config(cfg)
    except ConfigValidationError as exc:
        logger.error("Invalid config after reload: %s", sanitise_log_value(exc))
        raise HTTPException(status_code=400, detail=str(exc))
