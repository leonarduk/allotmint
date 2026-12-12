"""Whether the backend is running inside the packaged desktop app.

The Windows installer (allotmint-pro's Electron + PyInstaller build) ships no
demo accounts: a fresh install is empty and the first-run screen makes the user
create an account. Dev checkouts, Docker, Lambda and the local demo workflows
keep their demo data, so every demo-suppressing code path is gated on this one
helper rather than on deleting the demo data.
"""

from __future__ import annotations

import os
import sys

PACKAGED_ENV_VAR = "ALLOTMINT_PACKAGED"
_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off"}


def is_packaged_mode() -> bool:
    """True for the packaged desktop app.

    ``ALLOTMINT_PACKAGED`` wins when set to a recognised value (the Electron
    shell sets it explicitly, and tests use it to avoid freezing anything);
    otherwise a PyInstaller-frozen interpreter counts as packaged.
    """

    raw = os.getenv(PACKAGED_ENV_VAR, "").strip().lower()
    if raw in _TRUE:
        return True
    if raw in _FALSE:
        return False
    return bool(getattr(sys, "frozen", False))
