"""The local MCP server must not leave a reload worker holding its port (#11522).

The end-to-end tests run a real ``uvicorn --reload`` against a stand-in
``allotmint_pro`` package, hard-kill its reloader (the process that owns the
socket) and check the port: freed by the worker's own watchdog for the
launchers' target, and, on Windows, cleared by ``clear-orphan`` for a worker
that has no watchdog.
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

from backend.utils import mcp_server_process as mcp_process
from backend.utils.mcp_server_process import PortOwner, ProcessInfo

REPO_ROOT = Path(__file__).resolve().parents[1]

_STUB_APP = """
async def app(scope, receive, send):
    if scope["type"] != "http":
        return
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"stub"})
"""


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_until(condition, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.2)
    return condition()


def _serves(port: int) -> bool:
    """An HTTP reply, so the worker (not just the reloader's socket) is up."""
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1) as sock:
            sock.sendall(b"GET / HTTP/1.0\r\n\r\n")
            sock.settimeout(1)
            return b"200" in sock.recv(64)
    except OSError:
        return False


def _kill_tree(process: subprocess.Popen) -> None:
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True, check=False)
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass  # already gone
    process.wait(30)


@pytest.fixture
def reloading_server(tmp_path):
    """Start ``uvicorn <target> --reload``; yields a starter returning (process, port)."""
    package = tmp_path / "pro" / "allotmint_pro" / "mcp_server"
    package.mkdir(parents=True)
    (package.parent / "__init__.py").write_text("", encoding="utf-8")
    (package / "__init__.py").write_text("", encoding="utf-8")
    (package / "app.py").write_text(_STUB_APP, encoding="utf-8")
    watched = tmp_path / "watched"
    watched.mkdir()
    started: list[tuple[subprocess.Popen, int]] = []

    def start(target: str) -> tuple[subprocess.Popen, int]:
        port = _free_port()
        env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(REPO_ROOT), str(tmp_path / "pro")])}
        command = [sys.executable, "-m", "uvicorn", target, "--host", "127.0.0.1", "--port", str(port)]
        process = subprocess.Popen(
            [*command, "--reload", "--reload-dir", str(watched)],
            cwd=tmp_path,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=os.name != "nt",
        )
        started.append((process, port))
        assert _wait_until(lambda: _serves(port), 90), f"{target} never served on {port}"
        return process, port

    yield start
    for process, port in started:
        _kill_tree(process)
        if os.name == "nt":
            mcp_process.clear_orphaned_workers(port)


def _kill_reloader(process: subprocess.Popen, port: int) -> None:
    """Hard-kill the reloader only: the socket's owner, below any venv launcher."""
    if os.name != "nt":
        process.kill()
        return
    reloaders = [o.process.pid for o in mcp_process.find_port_owners(port) if o.process.is_mcp_server]
    assert reloaders, "no reloader found on the port"
    os.kill(reloaders[0], signal.SIGTERM)  # TerminateProcess on Windows


def test_launcher_target_frees_the_port_when_its_reloader_is_killed(reloading_server):
    process, port = reloading_server(mcp_process.MCP_SERVER_TARGET)

    _kill_reloader(process, port)

    assert _wait_until(lambda: not mcp_process.port_listening(port), 30), "the worker kept the port"


@pytest.mark.skipif(os.name != "nt", reason="orphan detection reads Windows process command lines")
def test_clear_orphan_frees_a_port_held_by_a_worker_without_a_watchdog(reloading_server):
    process, port = reloading_server("allotmint_pro.mcp_server.app:app")
    assert mcp_process.clear_orphaned_workers(port) == [], "a running server must be left alone"

    _kill_reloader(process, port)
    assert _wait_until(lambda: any(o.orphaned for o in mcp_process.find_port_owners(port)), 30)

    assert mcp_process.clear_orphaned_workers(port)
    assert not mcp_process.port_listening(port)


# --- Orphan detection from process rows -------------------------------------


def _stub_command(parent_pid: int) -> str:
    return (
        'python.exe "-c" "from multiprocessing.spawn import spawn_main; '
        f'spawn_main(parent_pid={parent_pid}, pipe_handle=616)" "--multiprocessing-fork"'
    )


def _row(pid: int, ppid: int, command: str) -> dict:
    return {"pid": pid, "ppid": ppid, "command_line": command, "started": 1_700_000_000}


def test_a_dead_owners_spawned_worker_is_an_orphaned_mcp_server():
    owners = mcp_process._owners_from_rows([100], [_row(200, 100, _stub_command(100))])

    assert [(o.process.pid, o.orphaned, o.is_mcp_server) for o in owners] == [(200, True, True)]
    assert mcp_process.owner_pids_to_stop(owners) == [200]


@pytest.mark.parametrize(
    "row",
    [
        # Another child of the dead owner.
        _row(200, 100, "node vite.js"),
        # A worker spawned by a different process (its PID merely starts the same).
        _row(200, 100, _stub_command(1000)),
        # Names the dead owner but is not its child.
        _row(200, 999, _stub_command(100)),
    ],
)
def test_other_processes_are_not_taken_for_orphans(row):
    owners = mcp_process._owners_from_rows([100], [row])

    assert [(o.process.pid, o.orphaned, o.is_mcp_server) for o in owners] == [(100, False, False)]


@pytest.mark.parametrize("target", mcp_process.MCP_SERVER_MARKERS)
def test_both_launch_targets_are_recognised(target):
    info = ProcessInfo(pid=1, ppid=None, command_line=f"python -m uvicorn {target} --port 8001", started_at=None)

    assert info.is_mcp_server


def _owner(pid: int, command: str, orphaned: bool = False) -> PortOwner:
    info = ProcessInfo(pid=pid, ppid=None, command_line=command, started_at=None)
    return PortOwner(process=info, parent=None, orphaned=orphaned)


@pytest.mark.parametrize(
    "owners",
    [
        [],
        [_owner(1, f"python -m uvicorn {mcp_process.MCP_SERVER_TARGET}")],
        [_owner(2, "node vite.js")],
        [_owner(3, _stub_command(9), orphaned=True), _owner(4, "node vite.js")],
    ],
)
def test_clear_orphan_leaves_anything_but_orphans_alone(monkeypatch, owners):
    stopped: list = []
    monkeypatch.setattr(mcp_process, "_IS_WINDOWS", True)
    monkeypatch.setattr(mcp_process, "find_port_owners", lambda port: owners)
    monkeypatch.setattr(mcp_process, "stop_processes", lambda pids, port: stopped.append(pids))

    assert mcp_process.clear_orphaned_workers(8001) == []
    assert stopped == []


def test_cli_clear_orphan_reports_what_it_stopped(monkeypatch, capsys):
    stopped: list = []
    monkeypatch.setattr(mcp_process, "_IS_WINDOWS", True)
    monkeypatch.setattr(mcp_process, "find_port_owners", lambda port: [_owner(3, _stub_command(9), orphaned=True)])
    monkeypatch.setattr(mcp_process, "stop_processes", lambda pids, port: stopped.append((pids, port)))

    assert mcp_process.main(["clear-orphan", "--port", "8123"]) == 0
    assert stopped == [([3], 8123)]
    assert "Cleared an orphaned MCP reload worker on port 8123 (pid 3)" in capsys.readouterr().err


def test_clear_orphan_does_nothing_off_windows(monkeypatch, capsys):
    monkeypatch.setattr(mcp_process, "_IS_WINDOWS", False)
    monkeypatch.setattr(mcp_process, "find_port_owners", lambda port: pytest.fail("looked up the port"))

    assert mcp_process.main(["clear-orphan", "--port", "8123"]) == 0
    assert capsys.readouterr().err == ""
