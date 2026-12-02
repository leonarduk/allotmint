"""Tests for Import-AllotmintEnv in scripts/lib/local-dev.ps1 (run-backend.ps1, run-mcp-server.ps1).

The MCP server started by run-backend.ps1 inherits the variables this loads, so
e.g. ALLOTMINT_MCP_BRAVE_API_KEY in the shared env file reaches ``search_web``
(#9198). Skipped where no launchable PowerShell is available (``pwsh`` missing,
or an AppX/Store install that a non-interactive subprocess cannot spawn).
"""

import os
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path

import pytest

LIB = Path(__file__).resolve().parents[2] / "scripts" / "lib" / "local-dev.ps1"


def _with_own_cache(env: dict[str, str] | None, cache_dir: str) -> dict[str, str]:
    """``env`` (default: this process's) with PowerShell's cache moved to ``cache_dir``.

    pwsh keeps a startup JIT profile (``StartupProfileData-NonInteractive``)
    under ``$XDG_CACHE_HOME/powershell`` and rewrites it on exit. Every xdist
    worker probes for pwsh at import, so with a shared home those processes
    all write one file; on CI every later pwsh then aborted at startup with
    ``FileLoadException: The given assembly name was invalid`` naming an
    assembly from that profile (#10881). A private cache per call shares
    nothing between workers, tests or runs. Windows pwsh ignores this variable.
    """
    isolated = dict(os.environ if env is None else env)
    isolated["XDG_CACHE_HOME"] = cache_dir
    return isolated


def _find_shell() -> str | None:
    """Return a launchable PowerShell executable, or None.

    Prefers ``pwsh`` (PowerShell 7) but skips AppX/Store installs under
    ``WindowsApps``: Windows blocks ``CreateProcess`` on those from a
    non-interactive context (``WinError 5``), which would fail the whole file
    on sandboxed CI hosts. Falls back to Windows PowerShell 5.1, which is
    always present and launchable on Windows.
    """
    for name in ("pwsh", "powershell"):
        exe = shutil.which(name)
        if not exe or "WindowsApps" in exe:
            continue
        try:
            with tempfile.TemporaryDirectory(prefix="pwsh-cache-", ignore_cleanup_errors=True) as cache:
                subprocess.run(
                    [exe, "-NoProfile", "-NonInteractive", "-Command", "exit 0"],
                    check=True,
                    capture_output=True,
                    env=_with_own_cache(None, cache),
                    timeout=30,
                )
        except (OSError, subprocess.SubprocessError):
            continue
        return exe
    return None


PWSH = _find_shell()

pytestmark = pytest.mark.skipif(PWSH is None, reason="no launchable PowerShell available")


def _run_powershell(script: str, *, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    """Run ``script`` under the resolved shell, skipping if it cannot be spawned.

    A non-zero exit fails the test with pwsh's full stdout and stderr: a bare
    ``CalledProcessError`` hid the .NET exception that explained #10881.
    """
    try:
        with tempfile.TemporaryDirectory(prefix="pwsh-cache-", ignore_cleanup_errors=True) as cache:
            return subprocess.run(
                [PWSH, "-NoProfile", "-NonInteractive", "-Command", script],
                capture_output=True,
                text=True,
                env=_with_own_cache(env, cache),
                check=True,
                timeout=60,
            )
    except subprocess.CalledProcessError as exc:
        output = f"--- stdout ---\n{exc.stdout}\n--- stderr ---\n{exc.stderr}"
        pytest.fail(f"PowerShell exited with {exc.returncode}\n{output}")
    except PermissionError as exc:  # pragma: no cover - sandbox restriction
        pytest.skip(f"PowerShell cannot be spawned in this environment: {exc}")
    except OSError as exc:  # pragma: no cover - sandbox restriction
        pytest.skip(f"PowerShell cannot be spawned in this environment: {exc}")


def _child_sees(tmp_path: Path, env_lines: str, name: str) -> str:
    """Import the env file, then print ``name`` as seen by a child process."""
    shared = tmp_path / "shared.env"
    shared.write_text(env_lines, encoding="utf-8")
    repo = tmp_path / "repo"
    repo.mkdir()
    script = (
        f". '{LIB}'; Import-AllotmintEnv '{repo}'; "
        f"& '{PWSH}' -NoProfile -Command '[Environment]::GetEnvironmentVariable(\"{name}\")'"
    )
    env = {**os.environ, "ALLOTMINT_ENV_FILE": str(shared)}
    env.pop(name, None)
    result = _run_powershell(script, env=env)
    return result.stdout.strip()


def test_shared_env_variable_reaches_child_processes(tmp_path):
    assert _child_sees(tmp_path, "ALLOTMINT_MCP_BRAVE_API_KEY=test-key\n", "ALLOTMINT_MCP_BRAVE_API_KEY") == "test-key"


@pytest.mark.parametrize(
    "line",
    ['KEY_9198="test-key"', "KEY_9198='test-key'", "KEY_9198 = test-key  ", "export KEY_9198=test-key"],
)
def test_quotes_padding_and_export_are_handled_like_bash_source(tmp_path, line):
    assert _child_sees(tmp_path, f"# comment\n{line}\n", "KEY_9198") == "test-key"


def _backend_pro_dir(tmp_path: Path, use_pro: str | None, with_checkout: bool = True) -> str:
    """``Get-BackendProDir`` for a repo whose sibling allotmint-pro has (or lacks) an MCP package (#9879)."""
    repo = tmp_path / "allotmint"
    repo.mkdir()
    if with_checkout:
        (tmp_path / "allotmint-pro" / "allotmint_pro" / "mcp_server").mkdir(parents=True)
    env = {k: v for k, v in os.environ.items() if k not in ("ALLOTMINT_PRO_DIR", "BACKEND_USE_PRO")}
    if use_pro is not None:
        env["BACKEND_USE_PRO"] = use_pro
    result = _run_powershell(f". '{LIB}'; Get-BackendProDir '{repo}'", env=env)
    return result.stdout.strip()


def test_backend_imports_the_sibling_pro_checkout(tmp_path):
    assert Path(_backend_pro_dir(tmp_path, None)) == tmp_path / "allotmint-pro"


def test_backend_use_pro_0_runs_the_backend_free_only(tmp_path):
    assert _backend_pro_dir(tmp_path, "0") == ""


def test_no_pro_checkout_means_no_pro_for_the_backend(tmp_path):
    assert _backend_pro_dir(tmp_path, None, with_checkout=False) == ""


def test_backend_pythonpath_keeps_an_existing_pythonpath():
    """run-backend.ps1 sets the backend's PYTHONPATH with Get-McpServerPythonPath: repo, pro, then the old value."""
    # Plain names: a drive letter's colon is the path separator on Linux runners.
    env = {**os.environ, "PYTHONPATH": "existing"}
    result = _run_powershell(f". '{LIB}'; Get-McpServerPythonPath 'repo' 'pro'", env=env)
    assert result.stdout.strip().split(os.pathsep) == ["repo", "pro", "existing"]


def _mcp_server_arguments(call: str, reload: str | None) -> list[str]:
    """``Get-McpServerArguments`` output, one argument per line (#11424)."""
    env = {k: v for k, v in os.environ.items() if k != "MCP_SERVER_RELOAD"}
    if reload is not None:
        env["MCP_SERVER_RELOAD"] = reload
    result = _run_powershell(f". '{LIB}'; Get-McpServerArguments {call}", env=env)
    return result.stdout.split()


def test_mcp_server_reloads_on_pro_and_backend_edits():
    args = _mcp_server_arguments("8001 'repo' 'pro'", None)
    assert args[:7] == ["-m", "uvicorn", "backend.local_api.mcp_app:app", "--host", "127.0.0.1", "--port", "8001"]
    assert args[7] == "--reload"
    reload_dirs = [Path(args[i + 1]).parts for i, arg in enumerate(args) if arg == "--reload-dir"]
    assert reload_dirs == [("pro", "allotmint_pro"), ("repo", "backend")]


def test_mcp_server_reload_0_and_a_bare_port_do_not_reload():
    assert "--reload" not in _mcp_server_arguments("8001 'repo' 'pro'", "0")
    assert "--reload" not in _mcp_server_arguments("8001", None)


# --- Backend port choice (#11482) -------------------------------------------


@pytest.fixture
def listener():
    """A socket listening on all IPv4 interfaces with SO_REUSEADDR, as uvicorn binds; yields its port.

    Reproducing the Windows case in #11482 needs the wildcard address, which is
    resolved with AI_PASSIVE rather than written as a literal: this only ever
    runs in a test, on a throwaway port, for the length of one probe.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    wildcard = socket.getaddrinfo(None, 0, socket.AF_INET, socket.SOCK_STREAM, 0, socket.AI_PASSIVE)[0][4]
    sock.bind(wildcard)
    sock.listen(16)
    try:
        yield sock.getsockname()[1]
    finally:
        sock.close()


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def test_port_held_on_all_interfaces_is_not_free(listener):
    """Windows lets a loopback bind succeed next to such a listener; the connect probe sees it."""
    result = _run_powershell(f". '{LIB}'; Test-PortFree {listener}")
    assert result.stdout.strip() == "False"


def _resolve(requested: str, fixed: bool) -> tuple[str, str]:
    """Run ``Resolve-BackendPort``; returns (port printed, error message), one of them empty."""
    script = (
        f". '{LIB}'; "
        f"try {{ Resolve-BackendPort '{requested}' ${str(fixed).lower()} }} "
        'catch { Write-Output "ERROR: $($_.Exception.Message)" }'
    )
    out = _run_powershell(script).stdout.strip().splitlines()[-1]
    return ("", out[len("ERROR: ") :]) if out.startswith("ERROR: ") else (out, "")


def test_pinned_free_port_is_used_as_is():
    port = _free_port()
    assert _resolve(str(port), True) == (str(port), "")


def test_pinned_port_in_use_is_an_error(listener):
    port, error = _resolve(str(listener), True)
    assert port == ""
    assert f"Port {listener} is already in use" in error


def test_unpinned_port_in_use_shifts_to_the_next_free_one(listener):
    port, error = _resolve(str(listener), False)
    assert error == ""
    assert int(port) > listener


def test_invalid_port_is_an_error():
    assert "Invalid backend port 'abc'" in _resolve("abc", False)[1]


# --- Orphaned MCP reload worker (#11522) ------------------------------------


@pytest.mark.parametrize(("exit_code", "warns"), [(0, False), (1, True)])
def test_clear_orphaned_mcp_worker_runs_the_helper_and_only_warns_on_failure(exit_code, warns):
    # A function stands in for the interpreter: it echoes its arguments and sets the exit code.
    script = (
        f". '{LIB}'; function Fake-Python {{ \"args: $args\"; $global:LASTEXITCODE = {exit_code} }}; "
        "Clear-OrphanedMcpWorker 'Fake-Python' 8123 3>&1; 'done'"
    )
    out = _run_powershell(script).stdout

    assert "args: -m backend.utils.mcp_server_process clear-orphan --port 8123" in out
    assert ("Could not check port 8123" in out) is warns
    assert out.strip().endswith("done")
