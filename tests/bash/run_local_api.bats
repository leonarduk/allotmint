#!/usr/bin/env bats
# Tests for the backend port choice in scripts/bash/run-local-api.sh (#11482):
# UVICORN_PORT from the environment is honoured and pinned, a pinned port that
# is already in use stops the script, and the default still shifts to the next
# free port (#5760). The script runs from a copy in a temp "repo" with python
# stubbed on PATH, so no backend starts and the real .local/ports is untouched.

SRC="$BATS_TEST_DIRNAME/../../scripts/bash"

setup() {
  REAL_PY="$(command -v python3 || command -v python || true)"
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO/scripts/bash/lib" "$REPO/data" "$BATS_TEST_TMPDIR/bin"
  cp "$SRC/run-local-api.sh" "$REPO/scripts/bash/"
  cp "$SRC"/lib/*.sh "$REPO/scripts/bash/lib/"
  touch "$REPO/data/placeholder"
  CONFIG_PORT=59410
  printf 'server:\n  uvicorn_port: %s\n' "$CONFIG_PORT" >"$REPO/config.yaml"

  # `python -c ...` (the uvicorn/watchfiles import checks) succeeds;
  # `python -m uvicorn ...` records its arguments instead of serving.
  cat >"$BATS_TEST_TMPDIR/bin/python" <<EOF
#!/usr/bin/env bash
if [[ "\$1" == "-m" ]]; then echo "\$*" >"$BATS_TEST_TMPDIR/uvicorn.args"; fi
exit 0
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/python"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"

  unset UVICORN_PORT UVICORN_PORT_FIXED DATA_BUCKET MCP_SERVER_URL MCP_SERVER_PORT
  export START_MCP_SERVER=0 BACKEND_USE_PRO=0
  export ALLOTMINT_ENV_FILE="$BATS_TEST_TMPDIR/no-such.env"
  LISTENER_PID=""
}

teardown() {
  if [[ -n "$LISTENER_PID" ]]; then
    kill "$LISTENER_PID" 2>/dev/null || true
    wait "$LISTENER_PID" 2>/dev/null || true
  fi
}

# Holds port $1 with a real accepting server for the rest of the test.
occupy_port() {
  [[ -n "$REAL_PY" ]] || skip "python not available"
  "$REAL_PY" -m http.server "$1" --bind 127.0.0.1 >/dev/null 2>&1 &
  LISTENER_PID=$!
  source "$SRC/lib/find_free_port.sh"
  for _ in $(seq 1 50); do
    port_in_use "$1" && return 0
    sleep 0.1
  done
  skip "could not start a listener on port $1"
}

run_script() {
  run bash "$REPO/scripts/bash/run-local-api.sh"
}

started_on() {
  [[ "$(cat "$BATS_TEST_TMPDIR/uvicorn.args")" == *"--port $1 "* ]] &&
    [ "$(cat "$REPO/.local/ports/backend.port")" = "$1" ]
}

@test "UVICORN_PORT from the environment wins over server.uvicorn_port" {
  export UVICORN_PORT=59420
  run_script
  [ "$status" -eq 0 ]
  started_on 59420
}

@test "UVICORN_PORT that is already in use exits non-zero instead of shifting" {
  occupy_port 59421
  export UVICORN_PORT=59421
  run_script
  [ "$status" -ne 0 ]
  [[ "$output" == *"Port 59421 is already in use"* ]]
  [ ! -f "$BATS_TEST_TMPDIR/uvicorn.args" ]
  [ ! -f "$REPO/.local/ports/backend.port" ]
}

@test "UVICORN_PORT_FIXED on a free configured port starts on it" {
  export UVICORN_PORT_FIXED=1
  run_script
  [ "$status" -eq 0 ]
  started_on "$CONFIG_PORT"
}

@test "UVICORN_PORT_FIXED on a configured port in use exits non-zero" {
  occupy_port "$CONFIG_PORT"
  export UVICORN_PORT_FIXED=1
  run_script
  [ "$status" -ne 0 ]
  [[ "$output" == *"Port $CONFIG_PORT is already in use"* ]]
  [ ! -f "$BATS_TEST_TMPDIR/uvicorn.args" ]
}

@test "with nothing set, a busy configured port shifts to the next free one" {
  occupy_port "$CONFIG_PORT"
  run_script
  [ "$status" -eq 0 ]
  [[ "$output" == *"Port $CONFIG_PORT is in use; using $((CONFIG_PORT + 1)) instead"* ]]
  started_on "$((CONFIG_PORT + 1))"
}

@test "a zero-padded UVICORN_PORT is read as decimal, not octal" {
  export UVICORN_PORT=059422
  run_script
  [ "$status" -eq 0 ]
  started_on 59422
}

@test "an invalid UVICORN_PORT exits non-zero" {
  export UVICORN_PORT=not-a-port
  run_script
  [ "$status" -ne 0 ]
  [[ "$output" == *"Invalid backend port 'not-a-port'"* ]]
}

@test "the script exits with the backend's own status" {
  printf '#!/usr/bin/env bash\n[[ "$1" == "-m" ]] && exit 7\nexit 0\n' >"$BATS_TEST_TMPDIR/bin/python"
  run_script
  [ "$status" -eq 7 ]
}
