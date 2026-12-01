"""Stop a uvicorn worker when the process that spawned it dies (#11482).

With ``--reload`` (and ``--workers``) uvicorn binds the listening socket in its
supervisor process and hands it to a worker started through ``multiprocessing``
(spawn). If the supervisor is killed outright (Windows ``TerminateProcess``,
``taskkill /F``, the venv launcher's job object, ``kill -9``) it never gets to
stop that worker, and nothing else does: the worker keeps the socket open and
goes on serving the old code. On Windows ``netstat`` then shows the port as
LISTENING under the dead supervisor's PID, so every restart of the local
launchers shifted to the next free port while the orphans piled up.

The watchdog closes that gap from the worker's side: it waits on the parent's
sentinel (a process handle on Windows, a pipe on POSIX) and exits as soon as the
parent is gone, however it died. It uses ``os._exit``, so a request in flight
at that moment gets no response and no ``atexit``/shutdown hooks run; with the
supervisor gone nothing would route new requests here anyway. A process that was not started by
``multiprocessing`` (plain ``uvicorn`` without ``--reload``, ECS, Docker) has no
parent process object and the watchdog does nothing.
"""

from __future__ import annotations

import logging
import multiprocessing
import os
import threading
from multiprocessing.connection import wait

logger = logging.getLogger(__name__)

# Exit status of a worker whose supervisor died; nobody waits for it, but a
# non-zero code makes the reason visible in process tooling.
ORPHANED_EXIT_CODE = 3


def _exit_when_gone(sentinel: int) -> None:
    wait([sentinel])
    logger.warning("uvicorn supervisor exited; stopping this orphaned worker")
    logging.shutdown()
    os._exit(ORPHANED_EXIT_CODE)


def start_parent_watchdog() -> bool:
    """Exit this process once its ``multiprocessing`` parent dies.

    Returns True when a watchdog thread was started (this is a spawned worker),
    False otherwise.
    """
    parent = multiprocessing.parent_process()
    if parent is None:
        return False
    thread = threading.Thread(
        target=_exit_when_gone,
        args=(parent.sentinel,),
        name="parent-watchdog",
        daemon=True,
    )
    thread.start()
    return True
