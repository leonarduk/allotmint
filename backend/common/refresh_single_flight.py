"""One price refresh at a time per process (#11952).

The manual "Refresh Prices" button and the price refresh bot share this slot. A
request that the running refresh already covers joins it and gets its result; a
full refresh asked for while a narrow (held and watched only) one is running
waits for it and then runs.

The state is per process: separate Lambda containers cannot see each other's
runs.
"""

from __future__ import annotations

import logging
import threading
import uuid
from collections import OrderedDict
from typing import Callable, Dict, List, Optional, Tuple

from backend.logging_setup import sanitise_exception_traceback

logger = logging.getLogger(__name__)

# Finished runs kept so a poller can still read how its run ended.
_KEPT_RUNS = 10


class RefreshRun:
    """A single refresh, in progress or finished."""

    def __init__(self, include_extra: bool) -> None:
        self.id = uuid.uuid4().hex
        self.include_extra = include_extra
        self.result: Optional[Dict] = None
        self.error: Optional[BaseException] = None
        # Set once the outcome is recorded and the success callbacks have run.
        self.done = threading.Event()
        self._closed = False
        self._callbacks: List[Callable[[], None]] = []

    @property
    def state(self) -> str:
        if not self.done.is_set():
            return "running"
        return "ok" if self.error is None else "failed"

    def covers(self, include_extra: bool) -> bool:
        return self.include_extra or not include_extra

    def when_succeeded(self, callback: Callable[[], None]) -> None:
        """Call ``callback`` once this run succeeds (now, if it already has)."""
        with _lock:
            if not self._closed:
                if callback not in self._callbacks:
                    self._callbacks.append(callback)
                return
        if self.error is None:
            _call(callback)

    def wait(self) -> Dict:
        self.done.wait()
        if self.error is not None:
            raise self.error
        assert self.result is not None
        return self.result


_lock = threading.Lock()
_current: Optional[RefreshRun] = None
_runs: "OrderedDict[str, RefreshRun]" = OrderedDict()


def _call(callback: Callable[[], None]) -> None:
    try:
        callback()
    except Exception as exc:  # the refresh itself succeeded
        logger.error("Price refresh follow-up failed: %s", sanitise_exception_traceback(exc))


def begin(include_extra: bool) -> Tuple[RefreshRun, bool]:
    """Return ``(run, owner)``; an owner must pass the run to :func:`execute`.

    Blocks only for a full refresh while a narrow one is running.
    """
    global _current
    while True:
        with _lock:
            current = _current
            if current is None:
                _current = run = RefreshRun(include_extra)
                _runs[run.id] = run
                while len(_runs) > _KEPT_RUNS:
                    _runs.popitem(last=False)
                return run, True
            if current.covers(include_extra):
                return current, False
        current.done.wait()


def execute(run: RefreshRun, job: Callable[[], Dict]) -> Dict:
    """Run ``job`` as ``run``, record the outcome and free the slot."""
    try:
        run.result = job()
        return run.result
    except BaseException as exc:
        run.error = exc
        raise
    finally:
        _finish(run)


def abandon(run: RefreshRun, error: BaseException) -> None:
    """Fail a run its owner could not start, so it does not hold the slot for ever."""
    run.error = error
    _finish(run)


def _finish(run: RefreshRun) -> None:
    global _current
    with _lock:
        _current = None
        run._closed = True
        callbacks = list(run._callbacks)
    if run.error is None:
        for callback in callbacks:
            _call(callback)
    run.done.set()


def run_exclusive(include_extra: bool, job: Callable[[], Dict]) -> Dict:
    """Run ``job``, or wait for an in-progress run that covers it."""
    run, owner = begin(include_extra)
    return execute(run, job) if owner else run.wait()


def get_run(run_id: str) -> Optional[RefreshRun]:
    with _lock:
        return _runs.get(run_id)
