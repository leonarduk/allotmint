"""POST /chat -- one turn of the tool-calling chat agent (Bedrock, Ollama or DeepSeek)."""

from __future__ import annotations

import asyncio
import base64
import logging
import os
import warnings
from typing import TYPE_CHECKING, Annotated, Awaitable, List, Literal, Optional

import httpx
import httpx2
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from backend.auth import get_active_user, oauth2_scheme
from backend.chat.local_tools import LocalTools, build_system_prompt, pages_from_request
from backend.chat.providers import run_configured_chat_turn
from backend.common import data_loader
from backend.config import config
from backend.logging_setup import sanitise_log_value
from backend.routes._accounts import resolve_accounts_root

if TYPE_CHECKING:
    from slowapi import Limiter

logger = logging.getLogger(__name__)

router = APIRouter(tags=["chat"])


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatPageIn(BaseModel):
    # Same-site paths only: a leading "//" would be a protocol-relative URL.
    path: str = Field(pattern=r"^/([^/].*)?$", max_length=200)
    label: str = Field(min_length=1, max_length=100)
    # What the page shows and how it is scoped, from the frontend route
    # registry (#11427), returned by the list_pages tool. Optional so an older
    # client sending only path/label still works.
    purpose: Optional[str] = Field(default=None, max_length=300)
    params: List[Annotated[str, Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,31}$")]] = Field(
        default_factory=list, max_length=10
    )


class ChatContextIn(BaseModel):
    # The page the user has open; same same-site path rule as ChatPageIn.
    path: str = Field(pattern=r"^/([^/].*)?$", max_length=200)
    ticker: Optional[str] = Field(default=None, pattern=r"^[A-Za-z0-9._\-]{1,30}$")
    # The owner or group selected in the app, so "this portfolio" resolves (#10813).
    # Prompt context only: it never decides which data the user may read.
    # frontend/src/utils/chatPages.ts SCOPE_SLUG mirrors this pattern; change both together.
    owner: Optional[str] = Field(default=None, pattern=r"^[A-Za-z0-9._\-]{1,64}$")
    group: Optional[str] = Field(default=None, pattern=r"^[A-Za-z0-9._\-]{1,64}$")


class ChatRequest(BaseModel):
    message: str
    # The client resends the active path of the conversation each turn. The
    # conversation is saved separately, through /chat/conversation
    # (backend/routes/chat_history.py, #8870); this endpoint never reads it.
    history: List[ChatMessage] = Field(default_factory=list)
    # Pages the client can open. When present the model gets a
    # navigate_to_page tool limited to these paths, and a read-only list_pages
    # tool describing them (backend/chat/local_tools.py).
    pages: List[ChatPageIn] = Field(default_factory=list, max_length=100)
    # The page the user is on; becomes a line of the system prompt.
    context: Optional[ChatContextIn] = None


class ChatFileOut(BaseModel):
    filename: str
    media_type: str
    content_base64: str


class ChatResponse(BaseModel):
    reply: str
    # Set when the model asked to open a page; always one of the request's pages.
    navigate_to: Optional[str] = None
    # Files the model saved with export_file (#9039), for the client to offer as downloads.
    files: List[ChatFileOut] = Field(default_factory=list)


# Stable, machine-readable failure codes sent alongside `detail`, so the
# frontend can name the failing piece with its own fixed wording (#7721)
# instead of echoing backend text or collapsing every 502 into one message.
CHAT_ERROR_NOT_CONFIGURED = "chat_not_configured"
CHAT_ERROR_MCP_UNREACHABLE = "mcp_unreachable"
CHAT_ERROR_LLM_UNREACHABLE = "llm_unreachable"
CHAT_ERROR_AWS = "aws_error"

_UPSTREAM_ERRORS = (httpx.HTTPError, httpx2.HTTPError, BotoCoreError, ClientError)

# On AWS, POST /chat sits behind an API Gateway HTTP API whose integration
# timeout is a hard 30s (cdk/stacks/backend_lambda_stack.py), well under the
# client's 5-minute CHAT_FETCH_TIMEOUT_MS (#7945). A turn still running at 30s
# reaches the user as a bare gateway 503, so the turn gets its own deadline
# below that ceiling and answers with CHAT_TURN_TIMEOUT_REPLY instead. Local
# runs have no gateway and a slow Ollama model, so they get no deadline.
# CHAT_TURN_TIMEOUT_SECONDS overrides either default; 0 turns the deadline off.
DEFAULT_AWS_CHAT_TURN_TIMEOUT_SECONDS = 25.0
CHAT_TURN_TIMEOUT_REPLY = (
    "Sorry, that question took too long to answer within this server's time limit. "
    "Try a narrower question, for example one holding, account or date range at a time."
)


def chat_turn_timeout_seconds() -> Optional[float]:
    """The deadline for one chat turn, or ``None`` for none (local runs, or an override of 0)."""
    raw = os.getenv("CHAT_TURN_TIMEOUT_SECONDS", "").strip()
    default = None if config.app_env == "local" else DEFAULT_AWS_CHAT_TURN_TIMEOUT_SECONDS
    if not raw:
        return default
    try:
        seconds = float(raw)
    except ValueError:
        logger.warning("Ignoring non-numeric CHAT_TURN_TIMEOUT_SECONDS=%s", sanitise_log_value(raw))
        return default
    return seconds if seconds > 0 else None


async def _reply_within(turn: Awaitable[str], seconds: Optional[float]) -> Optional[str]:
    """Await ``turn``; ``None`` when ``seconds`` ran out first (the turn is then cancelled).

    A ``TimeoutError`` raised inside the turn itself (not by this deadline)
    propagates unchanged.
    """
    if seconds is None:
        return await turn
    deadline = asyncio.timeout(seconds)
    try:
        async with deadline:
            return await turn
    except TimeoutError:
        if deadline.expired():
            return None
        raise


def _find_upstream_error(exc: BaseException) -> Optional[BaseException]:
    """Return the first upstream (HTTP/AWS) error in ``exc``, unwrapping groups and causes.

    The MCP SDK runs its transport in an anyio task group, so a refused
    connection to the MCP server arrives wrapped in an ``ExceptionGroup``.
    """

    if isinstance(exc, _UPSTREAM_ERRORS):
        return exc
    for inner in (*getattr(exc, "exceptions", ()), exc.__cause__):
        found = _find_upstream_error(inner) if inner is not None else None
        if found is not None:
            return found
    return None


def _chat_error(status_code: int, code: str, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"detail": detail, "code": code})


def _describe_upstream_error(exc: BaseException) -> tuple[str, str]:
    """Return the ``(code, detail)`` for an upstream error found by ``_find_upstream_error``."""
    # httpx2 is only used by the MCP client (backend/chat/mcp_tools_client.py);
    # plain httpx only by the Ollama/DeepSeek loop (openai_compat_agent.py);
    # botocore by Bedrock (bedrock_agent.py) and MCP request signing (sigv4_auth.py),
    # which can't be told apart by type, so aws_error names neither as the culprit.
    if isinstance(exc, httpx2.HTTPError):
        return CHAT_ERROR_MCP_UNREACHABLE, (
            f"Chat could not reach the MCP tools server ({type(exc).__name__}). "
            "Check it is running and that MCP_SERVER_URL points at it."
        )
    if isinstance(exc, (BotoCoreError, ClientError)):
        reason = type(exc).__name__
        if isinstance(exc, ClientError):
            reason = exc.response.get("Error", {}).get("Code", reason)
        return CHAT_ERROR_AWS, (
            f"Chat's AWS call failed ({reason}), from Bedrock or from signing MCP requests. "
            "Check the AWS credentials and region, and Bedrock model access for BEDROCK_MODEL_ID."
        )
    reason = type(exc).__name__
    if isinstance(exc, httpx.HTTPStatusError):
        reason = f"HTTP {exc.response.status_code}"
    return CHAT_ERROR_LLM_UNREACHABLE, (
        f"Chat could not get a reply from the LLM provider ({reason}). "
        "Check it is running and that CHAT_PROVIDER / CHAT_MODEL / CHAT_BASE_URL are correct."
    )


def _owner_for_identity(request: Request, identity: Optional[str]) -> Optional[str]:
    """Return the owner whose email (or slug) is the signed-in ``identity``, if any.

    Only owners visible to that identity are considered, so this can never
    name an owner the user could not already see. ``None`` in demo/no-auth
    mode without a matching owner, and the prompt simply omits the line.
    """

    if not identity:
        return None
    wanted = identity.strip().lower()
    accounts_root = resolve_accounts_root(request, allow_missing=True)
    for entry in data_loader.list_plots(accounts_root, identity):
        if (entry.email or "").strip().lower() == wanted or entry.owner.lower() == wanted:
            return entry.owner
    return None


async def _signed_in_owner(request: Request) -> Optional[str]:
    """Resolve the signed-in user's owner server-side, as /alerts does by email (#10813)."""

    identity = await get_active_user(request, await oauth2_scheme(request))
    return await run_in_threadpool(_owner_for_identity, request, identity)


async def _post_chat_impl(request: Request, payload: ChatRequest) -> ChatResponse | JSONResponse:
    mcp_server_url = config.mcp_server_url
    if not mcp_server_url:
        return _chat_error(503, CHAT_ERROR_NOT_CONFIGURED, "Chat is not configured (MCP_SERVER_URL unset)")

    signed_in_owner = await _signed_in_owner(request)
    local_tools = LocalTools(
        pages=pages_from_request([page.model_dump() for page in payload.pages]),
        data_tools=True,
        file_exports=True,
    )
    timeout = chat_turn_timeout_seconds()
    try:
        reply = await _reply_within(
            run_configured_chat_turn(
                payload.message,
                [item.model_dump() for item in payload.history],
                cfg=config,
                mcp_server_url=mcp_server_url,
                local_tools=local_tools,
                system_prompt=build_system_prompt(
                    payload.context.model_dump() if payload.context else None,
                    signed_in_owner=signed_in_owner,
                ),
            ),
            timeout,
        )
    except ValueError as exc:
        # Raised by bedrock_agent._validate_message_alternation (shared by
        # both provider loops) for a
        # malformed history (e.g. two consecutive "user" messages) -- a
        # client bug, not a server error, so 400 rather than 500.
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        # A down MCP server or LLM is a misconfigured/unavailable upstream,
        # not a bug here: report which one as a 502 instead of a bare 500.
        upstream = _find_upstream_error(exc)
        if upstream is None:
            raise
        logger.warning("Chat upstream request failed: %s", sanitise_log_value(repr(upstream)))
        return _chat_error(502, *_describe_upstream_error(upstream))
    if reply is None:
        logger.warning("Chat turn hit its %ss deadline; answering with the timeout reply", sanitise_log_value(timeout))
        reply = CHAT_TURN_TIMEOUT_REPLY
    files = [
        ChatFileOut(
            filename=item.filename,
            media_type=item.media_type,
            content_base64=base64.b64encode(item.content).decode("ascii"),
        )
        for item in local_tools.files
    ]
    return ChatResponse(reply=reply, navigate_to=local_tools.navigate_to, files=files)


@router.post("/chat", response_model=ChatResponse)
async def post_chat(request: Request, payload: ChatRequest) -> ChatResponse | JSONResponse:
    return await _post_chat_impl(request, payload)


def create_router(
    limiter: "Limiter | None" = None,
    rate_limit: str | None = None,
) -> APIRouter:
    """Return the chat router, optionally with per-IP rate limiting.

    Each request triggers a real Bedrock Converse call (plus MCP tool calls),
    so an unthrottled endpoint risks a client racking up AWS charges. Mirrors
    backend/routes/signup.py's create_router(limiter=..., rate_limit=...)
    pattern; the limiter must be the same instance registered on
    app.state.limiter so counters are shared across the application.

    If ``limiter`` is ``None`` (the default) or ``rate_limit`` is falsy, this
    returns the unprotected module-level ``router`` with no rate limiting --
    always pass both for a production mount.
    """

    if limiter is None or not rate_limit:
        warnings.warn(
            "create_router() returned the unprotected chat router with no "
            "rate limiting on POST /chat -- pass both limiter and rate_limit "
            "for a production mount.",
            RuntimeWarning,
            stacklevel=2,
        )
        return router

    limited = APIRouter(tags=["chat"])
    limited_post_chat = limiter.limit(rate_limit)(_post_chat_impl)
    limited.post("/chat", response_model=ChatResponse)(limited_post_chat)
    return limited
