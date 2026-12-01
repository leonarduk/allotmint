"""Tests for backend/local_api/parent_watchdog.py (#11482).

A uvicorn ``--reload`` worker used to outlive a reloader that was killed
outright, keeping the backend port open. These tests reproduce that shape with
real processes: a "reloader" process spawns a "worker" that starts the watchdog,
the reloader is hard-killed, and the worker must exit on its own.
"""

import multiprocessing
import time
from multiprocessing.connection import wait

import pytest

from backend.local_api import parent_watchdog
from backend.local_api.parent_watchdog import start_parent_watchdog

SPAWN = multiprocessing.get_context("spawn")


def _worker(conn, use_watchdog):
    if use_watchdog:
        start_parent_watchdog()
    conn.send("ready")
    # Holds its end of the pipe until it exits; the test sees EOF then.
    time.sleep(60)


def _reloader(conn, use_watchdog):
    SPAWN.Process(target=_worker, args=(conn, use_watchdog)).start()
    conn.close()
    time.sleep(60)


def _start_tree(use_watchdog):
    """Start reloader -> worker; returns (reloader, reader) once the worker runs."""
    reader, writer = SPAWN.Pipe(duplex=False)
    reloader = SPAWN.Process(target=_reloader, args=(writer, use_watchdog))
    reloader.start()
    assert reader.poll(60), "worker never started"
    assert reader.recv() == "ready"
    writer.close()
    return reloader, reader


def _worker_exited(reader, timeout):
    if not wait([reader], timeout):
        return False
    with pytest.raises(EOFError):
        reader.recv()
    return True


def test_not_a_spawned_worker_starts_no_watchdog():
    assert start_parent_watchdog() is False


def test_worker_exits_when_its_reloader_is_killed():
    reloader, reader = _start_tree(use_watchdog=True)
    try:
        assert not _worker_exited(reader, 0.5), "worker exited before its reloader"
        reloader.kill()
        assert _worker_exited(reader, 30), "worker outlived its killed reloader"
    finally:
        reloader.kill()
        reloader.join(10)


def test_without_the_watchdog_the_worker_is_orphaned():
    """Guards the test above: the orphan it prevents is real, not a harness artefact."""
    reloader, reader = _start_tree(use_watchdog=False)
    try:
        reloader.kill()
        reloader.join(10)
        assert not _worker_exited(reader, 2), "worker exited without the watchdog"
    finally:
        # The orphan sleeps 60s and then exits; nothing here can reach it by pid
        # without psutil, so the pipe is just closed.
        reader.close()


class _FakeParent:
    sentinel = 42


def test_spawned_worker_starts_a_daemon_watchdog_thread(monkeypatch):
    started = []

    class _Thread:
        def __init__(self, target, args, name, daemon):
            started.append((target, args, name, daemon))

        def start(self):
            started.append("start")

    monkeypatch.setattr(multiprocessing, "parent_process", lambda: _FakeParent())
    monkeypatch.setattr(parent_watchdog.threading, "Thread", _Thread)

    assert start_parent_watchdog() is True
    target, args, name, daemon = started[0]
    assert (target, args, name, daemon) == (parent_watchdog._exit_when_gone, (42,), "parent-watchdog", True)
    assert started[1] == "start"


def test_watchdog_exits_with_the_orphan_code_once_the_sentinel_fires(monkeypatch):
    waited, exited = [], []
    monkeypatch.setattr(parent_watchdog, "wait", lambda sentinels: waited.append(sentinels))
    monkeypatch.setattr(parent_watchdog.logging, "shutdown", lambda: None)
    monkeypatch.setattr(parent_watchdog.os, "_exit", exited.append)

    parent_watchdog._exit_when_gone(42)

    assert waited == [[42]]
    assert exited == [parent_watchdog.ORPHANED_EXIT_CODE]
