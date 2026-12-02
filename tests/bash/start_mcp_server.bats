#!/usr/bin/env bats
# Unit tests for scripts/bash/lib/start_mcp_server.sh, used by
# scripts/bash/run-local-api.sh to start allotmint-pro's MCP server for the
# local chat drawer. `uvicorn` is stubbed on PATH, so nothing real starts.

LIB="$BATS_TEST_DIRNAME/../../scripts/bash/lib/start_mcp_server.sh"

setup() {
  source "$LIB"
  REPO="$BATS_TEST_TMPDIR/allotmint"
  PRO="$BATS_TEST_TMPDIR/allotmint-pro"
  mkdir -p "$REPO" "$PRO/allotmint_pro/mcp_server" "$BATS_TEST_TMPDIR/bin"
  cat >"$BATS_TEST_TMPDIR/bin/uvicorn" <<EOF
#!/usr/bin/env bash
echo "\${ALLOTMINT_MCP_BRAVE_API_KEY:-unset}" >"$BATS_TEST_TMPDIR/uvicorn.env"
echo "\$PYTHONPATH \$*" >"$BATS_TEST_TMPDIR/uvicorn.args"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/uvicorn"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  unset MCP_SERVER_URL MCP_SERVER_PORT START_MCP_SERVER ALLOTMINT_PRO_DIR ALLOTMINT_MCP_BRAVE_API_KEY BACKEND_USE_PRO MCP_SERVER_RELOAD
}

wait_for_stub() {
  for _ in $(seq 1 20); do
    [[ -f "$BATS_TEST_TMPDIR/uvicorn.args" ]] && return 0
    sleep 0.1
  done
  return 1
}

@test "starts the sibling allotmint-pro MCP server and exports its URL" {
  MCP_SERVER_PORT=59301
  start_local_mcp_server "$REPO" 2>/dev/null

  [ "$MCP_SERVER_URL" = "http://localhost:59301/mcp" ]
  [ -n "$MCP_SERVER_PID" ]
  wait_for_stub
  run cat "$BATS_TEST_TMPDIR/uvicorn.args"
  [[ "$output" == "$REPO:$REPO/../allotmint-pro backend.local_api.mcp_app:app --host 127.0.0.1 --port 59301 --reload --reload-dir $REPO/../allotmint-pro/allotmint_pro --reload-dir $REPO/backend" ]]
}

@test "MCP_SERVER_RELOAD=0 starts the MCP server without --reload" {
  export MCP_SERVER_RELOAD=0
  MCP_SERVER_PORT=59319
  start_local_mcp_server "$REPO" 2>/dev/null

  wait_for_stub
  run cat "$BATS_TEST_TMPDIR/uvicorn.args"
  [[ "$output" == "$REPO:$REPO/../allotmint-pro backend.local_api.mcp_app:app --host 127.0.0.1 --port 59319" ]]
}

@test "uses the port from a localhost MCP_SERVER_URL" {
  export MCP_SERVER_URL="http://127.0.0.1:59302/mcp"
  start_local_mcp_server "$REPO" 2>/dev/null

  wait_for_stub
  run cat "$BATS_TEST_TMPDIR/uvicorn.args"
  [[ "$output" == *"--port 59302 "* ]]
}

@test "does nothing for a remote MCP_SERVER_URL" {
  export MCP_SERVER_URL="https://abc.lambda-url.eu-west-2.on.aws/mcp"
  start_local_mcp_server "$REPO"

  [ -z "$MCP_SERVER_PID" ]
  [ "$MCP_SERVER_URL" = "https://abc.lambda-url.eu-west-2.on.aws/mcp" ]
}

@test "does nothing for an https localhost MCP_SERVER_URL" {
  # The auto-started server is plain HTTP; serving it behind an https:// URL
  # would fail every chat turn's TLS handshake.
  export MCP_SERVER_URL="https://localhost:59304/mcp"
  start_local_mcp_server "$REPO"

  [ -z "$MCP_SERVER_PID" ]
  [ ! -f "$BATS_TEST_TMPDIR/uvicorn.args" ]
}

@test "warns and does not start for an invalid MCP_SERVER_PORT" {
  MCP_SERVER_PORT=99999
  run start_local_mcp_server "$REPO"

  [ "$status" -eq 0 ]
  [[ "$output" == *"Invalid MCP server port '99999'"* ]]
  [ ! -f "$BATS_TEST_TMPDIR/uvicorn.args" ]
}

@test "does nothing when START_MCP_SERVER=0" {
  START_MCP_SERVER=0
  start_local_mcp_server "$REPO"

  [ -z "$MCP_SERVER_PID" ]
  [ -z "${MCP_SERVER_URL:-}" ]
}

@test "warns and leaves chat unconfigured without an allotmint-pro checkout" {
  ALLOTMINT_PRO_DIR="$BATS_TEST_TMPDIR/missing"
  run start_local_mcp_server "$REPO"

  [ "$status" -eq 0 ]
  [[ "$output" == *"allotmint-pro not found"* ]]
  [ ! -f "$BATS_TEST_TMPDIR/uvicorn.args" ]
}

@test "reuses a server already listening on the port" {
  command -v python3 >/dev/null || skip "python3 not available"
  python3 -m http.server 59303 --bind 127.0.0.1 >/dev/null 2>&1 &
  local server_pid=$!
  for _ in $(seq 1 20); do
    port_in_use 59303 && break
    sleep 0.1
  done

  MCP_SERVER_PORT=59303
  start_local_mcp_server "$REPO" 2>/dev/null
  kill "$server_pid"

  [ -z "$MCP_SERVER_PID" ]
  [ "$MCP_SERVER_URL" = "http://localhost:59303/mcp" ]
  [ ! -f "$BATS_TEST_TMPDIR/uvicorn.args" ]
}

@test "the started server inherits the environment, e.g. the Brave search key (#9198)" {
  MCP_SERVER_PORT=59309
  export ALLOTMINT_MCP_BRAVE_API_KEY=test-key
  start_local_mcp_server "$REPO" 2>/dev/null

  wait_for_stub
  run cat "$BATS_TEST_TMPDIR/uvicorn.env"
  [ "$output" = "test-key" ]
}

@test "backend_pro_dir prints the sibling allotmint-pro checkout for the backend (#9879)" {
  run backend_pro_dir "$REPO"
  [ "$status" -eq 0 ]
  [ "$output" = "$REPO/../allotmint-pro" ]
}

@test "backend_pro_dir is off when BACKEND_USE_PRO=0" {
  BACKEND_USE_PRO=0 run backend_pro_dir "$REPO"
  [ "$status" -eq 1 ]
  [ -z "$output" ]
}

@test "backend_pro_dir fails without an allotmint-pro checkout" {
  ALLOTMINT_PRO_DIR="$BATS_TEST_TMPDIR/missing" run backend_pro_dir "$REPO"
  [ "$status" -eq 1 ]
}

@test "clears an orphaned reload worker holding the port, then starts the server (#11522)" {
  command -v python3 >/dev/null || skip "python3 not available"
  local real_py
  real_py=$(command -v python3)
  "$real_py" -m http.server 59320 --bind 127.0.0.1 >/dev/null 2>&1 &
  local server_pid=$!
  for _ in $(seq 1 50); do
    port_in_use 59320 && break
    sleep 0.1
  done
  # Stands in for `python -m backend.utils.mcp_server_process clear-orphan`,
  # whose own orphan detection is covered by pytest.
  cat >"$BATS_TEST_TMPDIR/bin/python" <<EOF
#!/usr/bin/env bash
echo "\$*" >"$BATS_TEST_TMPDIR/python.args"
kill $server_pid
for _ in \$(seq 1 50); do
  kill -0 $server_pid 2>/dev/null || exit 0
  sleep 0.1
done
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/python"

  MCP_SERVER_PORT=59320
  start_local_mcp_server "$REPO" 2>/dev/null
  kill "$server_pid" 2>/dev/null || true

  [ -n "$MCP_SERVER_PID" ]
  wait_for_stub
  run cat "$BATS_TEST_TMPDIR/python.args"
  [ "$output" = "-m backend.utils.mcp_server_process clear-orphan --port 59320" ]
}
