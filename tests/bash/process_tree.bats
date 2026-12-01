#!/usr/bin/env bats
# Unit tests for scripts/bash/lib/process_tree.sh, which run-local-api.sh uses
# to stop the backend and MCP server with everything they started (#11482).

LIB="$BATS_TEST_DIRNAME/../../scripts/bash/lib/process_tree.sh"

setup() {
  source "$LIB"
}

# Only the direct child is asserted: off Windows its descendants are left to
# it (a uvicorn reloader stops its own worker on SIGTERM), and the Windows
# taskkill //T branch can't run on Linux CI.
@test "stop_process_tree stops a running child" {
  bash -c 'sleep 60 & wait' &
  local pid=$!
  local winpid
  winpid=$(windows_pid "$pid")
  stop_process_tree "$pid" "$winpid" 1
  for _ in $(seq 1 50); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  ! kill -0 "$pid" 2>/dev/null
}

@test "stop_process_tree ignores an empty or finished pid" {
  stop_process_tree "" ""
  true &
  local pid=$!
  wait "$pid"
  stop_process_tree "$pid" "" 1
}

@test "windows_pid prints nothing for an empty pid" {
  run windows_pid ""
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}
