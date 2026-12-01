#!/usr/bin/env bash
# Shared helper for scripts/bash/run-local-api.sh: stop a background child
# together with every process it started, so a uvicorn --reload worker never
# outlives its launcher and keeps the port (#11482).

# Prints the Windows PID behind bash PID $1 under Git Bash/MSYS/Cygwin (read
# from /proc/<pid>/winpid while the process is running); prints nothing
# elsewhere or when $1 is empty or gone.
windows_pid() {
  local pid="$1"
  [[ -n "$pid" && -r "/proc/$pid/winpid" ]] || return 0
  cat "/proc/$pid/winpid" 2>/dev/null || true
}

# Stops bash child $1 and its descendants; $2 is its Windows PID from
# windows_pid, empty off Windows. Gives it up to $3 seconds (default 3) to
# finish on its own first, e.g. after a Ctrl+C that uvicorn also received.
#
# On Windows `kill` would end that one process only. A venv's python.exe is a
# launcher whose job object takes the uvicorn reloader down with it but not
# the worker the reloader spawned, which then keeps serving on the port. So
# the whole Windows tree is ended with taskkill, while its parent links are
# still intact. Elsewhere SIGTERM lets the uvicorn reloader stop its own
# worker, with SIGKILL after the grace period.
stop_process_tree() {
  local pid="$1" winpid="$2" grace="${3:-3}" tick
  [[ -n "$pid" ]] || return 0
  if [[ -z "$winpid" ]]; then
    kill "$pid" 2>/dev/null || return 0
  fi
  for ((tick = 0; tick < grace * 10; tick++)); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  # Gone by itself: a uvicorn that shut down cleanly stopped its worker, and
  # on Windows its PID may already belong to something else.
  kill -0 "$pid" 2>/dev/null || return 0
  if [[ -n "$winpid" ]] && command -v taskkill >/dev/null 2>&1; then
    # `//` stops Git Bash rewriting /PID etc. into Windows paths.
    taskkill //PID "$winpid" //T //F >/dev/null 2>&1 || true
  else
    kill -9 "$pid" 2>/dev/null || true
  fi
}
