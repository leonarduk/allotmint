#!/usr/bin/env bash
# Shared helper for local dev scripts: find the first free TCP port at or
# after a starting port. Used to let multiple local backend/frontend
# instances run concurrently without clashing (see #5760).

# True if $1 is a TCP port number (1-65535).
valid_port() {
  [[ "$1" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535))
}

# Returns 0 (true) if something is already listening on 127.0.0.1:$1.
# Uses fd 6 (not 3) and confines it to a subshell: bats-core reserves fd 3
# for its own internal signaling, and closing it from the test process
# (rather than a subshell) corrupts the harness for later tests.
#
# This connects rather than trying to bind, on purpose: on Windows a second
# process can bind 0.0.0.0:<port> next to an existing listener without an
# error, so only a connection shows that something already answers there
# (#11482). It also means a LISTENING row whose owning PID has exited still
# counts as in use, which is right: on Windows that row is a socket a child
# (e.g. an orphaned uvicorn --reload worker) inherited and is still serving.
port_in_use() {
  local port="$1"
  (exec 6<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null
}

# Prints the first free port at or after $1 (max 100 attempts), falling
# back to the starting port if none is found.
find_free_port() {
  local port="$1"
  local max_tries="${2:-100}"
  local tries=0
  while port_in_use "$port" && [[ $tries -lt $max_tries ]]; do
    port=$((port + 1))
    tries=$((tries + 1))
  done
  echo "$port"
}

# Prints the port the backend should listen on, starting from port $1. When $2
# is non-empty the port is pinned: $1 itself, or, if something already listens
# there, an error on stderr and status 1 rather than a silent second bind
# (#11482). Otherwise the first free port at or after $1 (#5760). Mirrors
# Resolve-BackendPort in scripts/lib/local-dev.ps1.
resolve_backend_port() {
  local port="$1" fixed="$2" resolved
  if ! valid_port "$port"; then
    echo "Invalid backend port '$port' (from UVICORN_PORT or server.uvicorn_port; expected 1-65535)." >&2
    return 1
  fi
  port=$((10#$port)) # "08" is valid, but bash arithmetic would read it as octal
  if [[ -n "$fixed" ]]; then
    if port_in_use "$port"; then
      echo "Port $port is already in use and the backend port is pinned (UVICORN_PORT or UVICORN_PORT_FIXED); not starting a second listener on it. Stop whatever holds it, or pick another port." >&2
      return 1
    fi
    echo "$port"
    return 0
  fi
  resolved=$(find_free_port "$port")
  if [[ "$resolved" != "$port" ]]; then
    echo "Port $port is in use; using $resolved instead" >&2
  fi
  echo "$resolved"
}
