#!/usr/bin/env bash
set -euo pipefail

# ensure script runs from repository root so log files are written consistently
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

# ensure data directory exists
if [[ ! -d data || -z "$(ls -A data 2>/dev/null)" ]]; then
  echo "Data directory missing; syncing..." >&2
  "$SCRIPT_DIR/sync_data.sh"
fi

# Load Telegram credentials etc. from .env / the shared env file.
# shellcheck source=scripts/bash/lib/load_env.sh
source "$SCRIPT_DIR/lib/load_env.sh"
load_allotmint_env "$REPO_ROOT"

if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${TELEGRAM_CHAT_ID:-}" ]]; then
  echo "Warning: TELEGRAM_BOT_TOKEN and/or TELEGRAM_CHAT_ID not set; Telegram logging will be disabled." >&2
fi

# load shared config (keys are nested under server:/paths:; defaults match
# scripts/run-backend.ps1)
# shellcheck source=scripts/bash/lib/read_config_value.sh
source "$SCRIPT_DIR/lib/read_config_value.sh"
CONFIG_FILE="config.yaml"
APP_ENV=$(read_config_value "$CONFIG_FILE" server.app_env local)
UVICORN_HOST=$(read_config_value "$CONFIG_FILE" server.uvicorn_host 0.0.0.0)
CONFIG_PORT=$(read_config_value "$CONFIG_FILE" server.uvicorn_port 6468)
RELOAD=$(read_config_value "$CONFIG_FILE" server.reload true)
LOG_CONFIG=$(read_config_value "$CONFIG_FILE" paths.log_config backend/logging.ini)

# backend/logging.ini's file handler writes logs/backend.log, and uvicorn
# loads it before any Python setup runs, so the directory must exist first.
mkdir -p logs

export ALLOTMINT_ENV="$APP_ENV"

# shellcheck source=scripts/bash/lib/find_free_port.sh
source "$SCRIPT_DIR/lib/find_free_port.sh"

# Backend port (#11482), mirrored by scripts/run-backend.ps1:
#   - UVICORN_PORT from the environment wins over server.uvicorn_port, and is
#     pinned: used exactly as given, never shifted.
#   - Otherwise start at server.uvicorn_port and take the first free port, so
#     multiple local instances (separate worktrees/clones) can run side by
#     side (#5760). UVICORN_PORT_FIXED=1 pins the configured port instead.
# A pinned port that is already in use stops the script with an error: on
# Windows a second bind would succeed silently and the other process would
# keep answering requests meant for this one.
BACKEND_PORT_FIXED="${UVICORN_PORT_FIXED:-}"
if [[ -n "${UVICORN_PORT:-}" ]]; then
  BACKEND_PORT_FIXED=1
else
  UVICORN_PORT="$CONFIG_PORT"
fi
if ! UVICORN_PORT=$(resolve_backend_port "$UVICORN_PORT" "$BACKEND_PORT_FIXED"); then
  exit 1
fi

# Write via a temp file + rename so a concurrent reader (vite.config.ts)
# never observes a partially written port number.
PORT_FILE_DIR="$REPO_ROOT/.local/ports"
mkdir -p "$PORT_FILE_DIR"
PORT_FILE="$PORT_FILE_DIR/backend.port"
TMP_PORT_FILE="$(mktemp "${PORT_FILE_DIR}/.backend.port.XXXXXX")"
echo "$UVICORN_PORT" > "$TMP_PORT_FILE"
mv -f "$TMP_PORT_FILE" "$PORT_FILE"
echo "Backend will listen on http://localhost:$UVICORN_PORT (port recorded in .local/ports/backend.port)" >&2

if [[ -n "${DATA_BUCKET:-}" ]]; then
  echo "Syncing data from s3://$DATA_BUCKET/" >&2
  aws s3 sync "s3://$DATA_BUCKET/" data/
else
  echo "DATA_BUCKET not set; skipping data sync" >&2
fi

# shellcheck source=scripts/bash/lib/start_mcp_server.sh
source "$SCRIPT_DIR/lib/start_mcp_server.sh"
# shellcheck source=scripts/bash/lib/process_tree.sh
source "$SCRIPT_DIR/lib/process_tree.sh"

start_local_mcp_server "$REPO_ROOT"
MCP_SERVER_WINPID=$(windows_pid "$MCP_SERVER_PID")
BACKEND_PID=""
BACKEND_WINPID=""

# Stop the MCP server and the backend with this script, however it ends
# (uvicorn exiting, Ctrl+C, the terminal or the desktop app's preview sending
# a signal), including the processes they started: a uvicorn --reload worker
# left behind keeps its port and serves the old code (#11482). A hard kill of
# this shell (SIGKILL, TerminateProcess) runs no trap; the backend's worker
# then exits on its own (backend/local_api/parent_watchdog.py).
cleanup() {
  trap - EXIT INT TERM HUP
  stop_process_tree "$BACKEND_PID" "$BACKEND_WINPID"
  stop_process_tree "$MCP_SERVER_PID" "$MCP_SERVER_WINPID"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# The backend imports allotmint-pro from the same checkout as the MCP server,
# so pro-only features (screener, risk, the strategy stress test's
# long-history proxies) work locally; BACKEND_USE_PRO=0 runs it free-only.
# (Empty when backend_pro_dir fails: it prints nothing then.)
if BACKEND_PRO_DIR=$(backend_pro_dir "$REPO_ROOT"); then
  export PYTHONPATH="$REPO_ROOT:$BACKEND_PRO_DIR${PYTHONPATH:+:$PYTHONPATH}"
  echo "Backend imports allotmint-pro from $BACKEND_PRO_DIR (BACKEND_USE_PRO=0 to run free-only)" >&2
fi

# Run uvicorn as `<python> -m uvicorn` (as run-backend.ps1 does) so the
# watchfiles check below inspects the interpreter that actually serves the
# app. Falls back to the `uvicorn` entry point when no python on PATH can
# import uvicorn. `python` first: every activated venv provides it, while
# `python3` can resolve to a system interpreter outside the venv (Windows
# venvs have no python3).
UVICORN_PY=""
for candidate in python python3; do
  if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import uvicorn' 2>/dev/null; then
    UVICORN_PY="$candidate"
    break
  fi
done
if [[ -n "$UVICORN_PY" ]]; then
  CMD=("$UVICORN_PY" -m uvicorn)
else
  CMD=(uvicorn)
fi
CMD+=(backend.local_api.main:app --reload-dir backend --port "$UVICORN_PORT" --host "$UVICORN_HOST" --log-config "$LOG_CONFIG")
if [[ "$RELOAD" == "true" ]]; then
  CMD+=(--reload)
  # Without watchfiles uvicorn polls every watched file (StatReload), which
  # costs a steady chunk of a core while idle (#10363).
  if [[ -n "$UVICORN_PY" ]] && ! "$UVICORN_PY" -c 'import watchfiles' 2>/dev/null; then
    echo "Warning: watchfiles is not installed; uvicorn --reload will poll files (StatReload) and use CPU while idle. Run: pip install -r requirements-dev.txt" >&2
  fi
  # Reload on pro changes too, not only backend/.
  [[ -n "$BACKEND_PRO_DIR" ]] && CMD+=(--reload-dir "$BACKEND_PRO_DIR/allotmint_pro")
fi
# In the background so the traps above run as soon as a signal arrives (bash
# defers them until a foreground child exits); `wait` then returns its status.
"${CMD[@]}" &
BACKEND_PID=$!
BACKEND_WINPID=$(windows_pid "$BACKEND_PID")
BACKEND_STATUS=0
wait "$BACKEND_PID" || BACKEND_STATUS=$?
# Exited by itself: nothing left to stop, and on Windows its PID may be reused.
BACKEND_PID=""
BACKEND_WINPID=""
exit "$BACKEND_STATUS"
