Param(
  [int]$Port = 6468,
  [switch]$Offline
)

$ErrorActionPreference = 'Stop'

# Ensure Python is available (prefer a working interpreter; fall back to `py` if `python` is a Store stub)
$pythonInstallMessage = 'Python must be installed. Install it from https://www.python.org/downloads/'

$pythonCmd = $null
$versionOutput = ''

function Test-PythonCandidate([string]$cmd) {
  try {
    $out = & $cmd --version 2>&1
    $exit = $LASTEXITCODE
    $text = ($out | Out-String).Trim()
    if ($exit -ne 0) { return @{ Ok=$false; Text=$text } }
    if ($text -match 'Microsoft Store') { return @{ Ok=$false; Text=$text } }
    return @{ Ok=$true; Text=$text }
  } catch {
    return @{ Ok=$false; Text='error invoking' }
  }
}

$candidate = Get-Command python -ErrorAction SilentlyContinue
if ($candidate) {
  $res = Test-PythonCandidate $candidate.Name
  if ($res.Ok) {
    $pythonCmd = $candidate
    $versionOutput = $res.Text
  }
}

if (-not $pythonCmd) {
  $candidate = Get-Command py -ErrorAction SilentlyContinue
  if ($candidate) {
    $res = Test-PythonCandidate $candidate.Name
    if ($res.Ok) {
      $pythonCmd = $candidate
      $versionOutput = $res.Text
    }
  }
}

function Get-ConfigValue([object]$obj, [object[]]$path, [object]$default) {
  try {
    $cur = $obj
    foreach ($key in $path) {
      if ($null -eq $cur) { return $default }
      if ($cur -is [hashtable]) {
        if (-not $cur.ContainsKey($key)) { return $default }
        $cur = $cur[$key]
      } elseif ($cur.PSObject -and ($cur.PSObject.Properties.Name -contains $key)) {
        $cur = $cur.$key
      } else {
        return $default
      }
    }
    if ($null -eq $cur -or $cur -eq '') { return $default }
    return $cur
  } catch {
    return $default
  }
}

if (-not $pythonCmd) {
  Write-Host $pythonInstallMessage -ForegroundColor Red
  exit 1
}

$PYTHON = $pythonCmd.Name

Write-Host "# -------- Configuration --------" -ForegroundColor DarkCyan
Write-Host "# Set market_data.offline_mode: true in config.yaml to skip dependency installation" -ForegroundColor DarkCyan
Write-Host "# You can also pass -Offline to this script" -ForegroundColor DarkCyan
Write-Host "# --------------------------------" -ForegroundColor DarkCyan

# ───────────────── repo root ─────────────────
$SCRIPT_DIR = Split-Path -Parent $MyInvocation.MyCommand.Path
$REPO_ROOT = Split-Path -Parent $SCRIPT_DIR
Set-Location $REPO_ROOT

# Shared with run-mcp-server.ps1: env loading, MCP server helpers, Test-PortFree.
. (Join-Path $SCRIPT_DIR 'lib\local-dev.ps1')

# Load environment variables from .env / the shared env file.
Import-AllotmintEnv $REPO_ROOT

function Get-GitValue([string[]]$arguments) {
  try {
    $output = & git @arguments 2>$null
    if ($LASTEXITCODE -eq 0) {
      return ($output | Out-String).Trim()
    }
  } catch {
    return $null
  }
  return $null
}

if (-not $env:VITE_GIT_COMMIT -or $env:VITE_GIT_COMMIT -eq '') {
  $gitCommit = Get-GitValue @('rev-parse', 'HEAD')
  if ($gitCommit) {
    $env:VITE_GIT_COMMIT = $gitCommit
  }
}

if (-not $env:VITE_GIT_BRANCH -or $env:VITE_GIT_BRANCH -eq '') {
  $gitBranch = Get-GitValue @('rev-parse', '--abbrev-ref', 'HEAD')
  if ($gitBranch) {
    $env:VITE_GIT_BRANCH = $gitBranch
  }
}

# Place synthesized CDK templates outside the repository
$env:CDK_OUTDIR = Join-Path $SCRIPT_DIR '..\.cdk.out'

# ───────────────── helpers ───────────────────
function Get-HasCommand($name) {
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Test-Internet {
  param(
    [string]$TargetHost = 'pypi.org'
  )

  try {
    if (Get-HasCommand 'Test-Connection') {
      if (Test-Connection -ComputerName $TargetHost -Count 1 -Quiet -TimeoutSeconds 2 -ErrorAction Stop) {
        return $true
      }
    }
  } catch {
    # fall back to web request
  }

  $uri = if ($TargetHost -match '^https?://') { $TargetHost } else { "https://$TargetHost/" }
  if (Get-HasCommand 'Invoke-WebRequest') {
    $originalProtocols = $null
    try {
      $originalProtocols = [System.Net.ServicePointManager]::SecurityProtocol
      $tls12 = [System.Net.SecurityProtocolType]::Tls12
      [System.Net.ServicePointManager]::SecurityProtocol = $originalProtocols -bor $tls12

      Invoke-WebRequest -Uri $uri -UseBasicParsing -Method Head -TimeoutSec 5 -ErrorAction Stop | Out-Null
      return $true
    } catch {
      $exception = $_.Exception
      $isTlsError = $false
      while ($exception -ne $null) {
        if ($exception -is [System.Security.Authentication.AuthenticationException] -or $exception.Message -match '(?i)TLS|SSL') {
          $isTlsError = $true
          break
        }
        $exception = $exception.InnerException
      }

      if ($isTlsError) {
        Write-Warning "HTTPS connectivity check failed due to a TLS negotiation error: $($_.Exception.Message)"
      } else {
        Write-Warning "HTTPS connectivity check failed: $($_.Exception.Message)"
      }
    } finally {
      if ($null -ne $originalProtocols) {
        [System.Net.ServicePointManager]::SecurityProtocol = $originalProtocols
      }
    }
  }

  return $false
}

function Coalesce([object]$value, [object]$fallback) {
  if ($null -ne $value -and $value -ne '') { return $value }
  return $fallback
}


function Read-YamlSimple([string]$path) {
  # Minimal YAML parser supporting nested hashtables via indentation (scalars only; ignores lists)
  $result = @{}
  if (-not (Test-Path $path)) { return [pscustomobject]$result }

  $stack = New-Object System.Collections.ArrayList
  $null = $stack.Add([pscustomobject]@{Indent=-1; Node=$result})

  foreach ($line in Get-Content $path) {
    if ($line -match '^\s*#' -or $line -match '^\s*$') { continue }
    if ($line -match '^(\s*)([A-Za-z0-9_]+)\s*:\s*(.*)$') {
      $indent = $matches[1].Length
      $k = $matches[2]
      $v = $matches[3].Trim()

      while ($stack[$stack.Count-1].Indent -ge $indent) {
        $stack.RemoveAt($stack.Count-1)
      }
      $parent = $stack[$stack.Count-1].Node

      if ($v -eq '') {
        $child = @{}
        $parent[$k] = $child
        $null = $stack.Add([pscustomobject]@{Indent=$indent; Node=$child})
        continue
      }

      if ($v -notmatch '^["''].*["'']$') { $v = $v -replace '\s+#.*$', '' }
      if ($v -match '^["''](.*)["'']$') { $v = $matches[1] } # strip quotes
      switch -Regex ($v.ToLower()) {
        '^(true|yes)$'  { $v = $true;  break }
        '^(false|no)$'  { $v = $false; break }
        '^\d+$'         { $v = [int]$v; break }
        default { }
      }
      $parent[$k] = $v
    }
  }
  return [pscustomobject]$result
}

function Sync-Data([string]$DataDir = 'data') {
  if (Test-Path $DataDir) {
    $items = Get-ChildItem -Path $DataDir -Force -ErrorAction SilentlyContinue
    if ($items -and $items.Count -gt 0) {
      Write-Host "Data directory '$DataDir' already populated; skipping sync." -ForegroundColor Yellow
      return
    }
  }

  # If data is a git submodule, update it
  if (Test-Path '.gitmodules') {
    try {
      $submodulePaths = git config --file .gitmodules --get-regexp path 2>$null
      if ($LASTEXITCODE -eq 0 -and ($submodulePaths | Select-String -SimpleMatch "submodule.$DataDir.path")) {
        Write-Host 'Syncing data via git submodule...' -ForegroundColor Yellow
        git submodule update --init $DataDir
        return
      }
    } catch {}
  }

  # DATA_REPO clone path
  if ($env:DATA_REPO) {
    $branch = if ($env:DATA_BRANCH) { $env:DATA_BRANCH } else { 'main' }
    Write-Host "Cloning data repository $env:DATA_REPO (branch $branch)..." -ForegroundColor Yellow
    if (-not (Get-HasCommand 'git')) {
      Write-Host 'git not found; install Git or set DATA_BUCKET to use S3.' -ForegroundColor Red
      throw 'Git not installed'
    }
    git clone --depth 1 --branch $branch $env:DATA_REPO $DataDir
    return
  }

  # S3 sync path
  if ($env:DATA_BUCKET) {
    $prefix = if ($env:DATA_PREFIX) { $env:DATA_PREFIX } else { '' }
    $src = if ($prefix -ne '') { "s3://$($env:DATA_BUCKET)/$prefix" } else { "s3://$($env:DATA_BUCKET)/" }
    Write-Host "Syncing data from $src ..." -ForegroundColor Yellow
    if (-not (Get-HasCommand 'aws')) {
      Write-Host 'AWS CLI not found; please install AWS CLI to sync from S3.' -ForegroundColor Red
      throw 'AWS CLI not installed'
    }
    aws s3 sync $src $DataDir | Out-Null
    return
  }

  Write-Host 'No data source configured. Set DATA_REPO or DATA_BUCKET or define a git submodule.' -ForegroundColor Yellow
}

function Read-Config([string]$path) {
  if (-not (Test-Path $path)) { return [pscustomobject]@{} }

  # Prefer native ConvertFrom-Yaml if available (PS7 or module), else fallback
  if (Get-HasCommand 'ConvertFrom-Yaml') {
    return (Get-Content $path -Raw | ConvertFrom-Yaml)
  }
  try {
    Import-Module powershell-yaml -ErrorAction Stop
    return (Get-Content $path -Raw | ConvertFrom-Yaml)
  } catch {
    Write-Host '⚠️  ConvertFrom-Yaml unavailable; using simple YAML parser (scalars only).' -ForegroundColor Yellow
    return Read-YamlSimple $path
  }
}

# ───────────────── load config ────────────────
$configPath = Join-Path $REPO_ROOT 'config.yaml'
$cfg = Read-Config $configPath

# ───────────── offline mode & installs ────────
$offlineRoot = $false
if ($cfg.PSObject.Properties.Name -contains 'offline_mode') {
  $offlineRoot = [bool]$cfg.offline_mode
}

# Derive offline mode (param overrides config)
$offlineCfg = Get-ConfigValue $cfg @('market_data','offline_mode') $false
$offline = ($Offline.IsPresent -and $Offline) -or $offlineRoot -or [bool]$offlineCfg

if (-not $offline) {
  if (-not (Test-Internet)) {
    Write-Host 'Network connectivity check failed; enabling offline mode.' -ForegroundColor Yellow
    $offline = $true
  }
}

if (-not (Test-Path 'data') -or -not (Get-ChildItem 'data' -ErrorAction SilentlyContinue)) {
  if (-not $offline) {
    Write-Host 'Data directory missing; syncing...' -ForegroundColor Yellow
    try { Sync-Data 'data' } catch { Write-Host $_ -ForegroundColor Yellow }
  } else {
    Write-Host 'Data directory missing but offline mode active; skipping sync.' -ForegroundColor Yellow
  }
}

# Place synthesized CDK templates outside the repository (already set above)

# ───────────── create & activate venv ─────────


# (activation moved below)

if (-not $offline) {
  if (-not (Test-Path '.\.venv\Scripts\Activate.ps1')) {
    Write-Host 'Creating Python virtual environment (.venv)...' -ForegroundColor Yellow
    & $PYTHON -m venv .venv
  }
  Write-Host 'Activating virtual environment...' -ForegroundColor Cyan
  . .\.venv\Scripts\Activate.ps1
} else {
  Write-Host 'Offline mode: using current Python environment (no venv activation).' -ForegroundColor Yellow
}

if (-not $offline) {
  Write-Host 'Installing backend requirements...' -ForegroundColor Yellow
  & $PYTHON -m pip install -r .\requirements.txt
} else {
  Write-Host 'Offline mode detected; skipping dependency installation.' -ForegroundColor Yellow
}

# Ensure uvicorn is available
$uvicornAvailable = $false
try {
  & $PYTHON -c "import uvicorn" 2>$null
  if ($LASTEXITCODE -eq 0) { $uvicornAvailable = $true }
} catch {}
if (-not $uvicornAvailable) {
  if ($offline) {
    Write-Host 'uvicorn not found; attempting to install using existing pip cache...' -ForegroundColor Yellow
    try {
      & $PYTHON -m pip install -r .\requirements.txt
      if ($LASTEXITCODE -eq 0) {
        & $PYTHON -c "import uvicorn" 2>$null
        if ($LASTEXITCODE -eq 0) { $uvicornAvailable = $true }
      }
    } catch {}

    if (-not $uvicornAvailable) {
      Write-Host 'uvicorn is not installed and Offline mode is enabled. Install dependencies (pip install -r requirements.txt) or run without -Offline.' -ForegroundColor Red
      exit 1
    }
  } else {
    Write-Host 'Installing uvicorn...' -ForegroundColor Yellow
    & $PYTHON -m pip install uvicorn
  }
}

# ───────────── env + defaults (PS 5.1) ────────
$env:ALLOTMINT_ENV = Get-ConfigValue $cfg @('server','app_env') 'local'
$env:DATA_ROOT = Coalesce $env:DATA_ROOT (Coalesce $cfg.paths.data_root 'data')
# Backend port (#11482), mirroring scripts/bash/run-local-api.sh: -Port when
# passed, else $env:UVICORN_PORT, else server.uvicorn_port. An explicit -Port
# or UVICORN_PORT is pinned (used exactly, never shifted); the configured port
# is shifted to the next free one (#5760) unless UVICORN_PORT_FIXED is set. A
# pinned port already in use is an error, not a silent second bind.
$portFixed = [bool]$env:UVICORN_PORT_FIXED
if ($PSBoundParameters.ContainsKey('Port')) {
  $requestedPort = "$Port"
  $portFixed = $true
} elseif ($env:UVICORN_PORT) {
  $requestedPort = $env:UVICORN_PORT
  $portFixed = $true
} else {
  $requestedPort = "$(Get-ConfigValue $cfg @('server','uvicorn_port') 6468)"
}
try {
  $port = Resolve-BackendPort $requestedPort $portFixed
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}

# Write via a temp file + rename so a concurrent reader (vite.config.ts)
# never observes a partially written port number.
$portFileDir = Join-Path $REPO_ROOT '.local\ports'
New-Item -ItemType Directory -Force -Path $portFileDir | Out-Null
$portFile = Join-Path $portFileDir 'backend.port'
$tmpPortFile = Join-Path $portFileDir ".backend.port.$PID.tmp"
Set-Content -Path $tmpPortFile -Value $port -NoNewline
Move-Item -Path $tmpPortFile -Destination $portFile -Force

# backend/logging.ini's fileHandler writes to logs/backend.log (relative to
# $REPO_ROOT, since we already Set-Location'd there); uvicorn's --log-config
# loads that ini directly, ahead of any Python-level setup, so the directory
# must exist before uvicorn starts or FileHandler will fail to open it.
$logsDir = Join-Path $REPO_ROOT 'logs'
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null

$logConfig = Get-ConfigValue $cfg @('paths','log_config') 'backend/logging.ini'
$resolvedLogConfig = $null
if (Test-Path $logConfig) {
  $content = Get-Content $logConfig -Raw
  if ($content -match '\[loggers\]' -and $content -match '\[formatters\]') {
    $resolvedLogConfig = $logConfig
  } else {
    Write-Host "Log config '$logConfig' missing [loggers] or [formatters]; using Uvicorn default" -ForegroundColor Yellow
  }
} else {
  Write-Host "Log config '$logConfig' not found; using Uvicorn default" -ForegroundColor Yellow
}
$reloadRaw = Get-ConfigValue $cfg @('server','reload') $true
$reload    = [bool]$reloadRaw

if (-not $offline) {
  if ($env:DATA_BUCKET) {
    if (Get-HasCommand 'aws') {
      Write-Host "Syncing data from s3://$env:DATA_BUCKET/" -ForegroundColor Yellow
      aws s3 sync "s3://$env:DATA_BUCKET/" data/ | Out-Null
    } else {
      Write-Host "AWS CLI not found; skipping data sync from s3://$env:DATA_BUCKET/" -ForegroundColor Yellow
    }
  } else {
    Write-Host "DATA_BUCKET not set; skipping data sync" -ForegroundColor Yellow
  }
} else {
  Write-Host 'Offline mode active; skipping remote data sync.' -ForegroundColor Yellow
}

# ───────────── MCP server (chat) ──────────────
# Mirrors scripts/bash/lib/start_mcp_server.sh: start allotmint-pro's MCP
# server in the background so the chat drawer (POST /chat) works locally.
# Skipped for START_MCP_SERVER=0, an MCP_SERVER_URL that isn't plain-HTTP
# localhost (remote, or https:// this plain-HTTP server can't serve), or no
# allotmint-pro checkout ($env:ALLOTMINT_PRO_DIR, else ..\allotmint-pro). An
# orphaned reload worker on the port is cleared first; any other listener is
# assumed to be the server.
function Start-LocalMcpServer {
  if ($env:START_MCP_SERVER -eq '0') { return $null }

  $mcpPort = if ($env:MCP_SERVER_PORT) { $env:MCP_SERVER_PORT } else { '8001' }
  $mcpUrl = $env:MCP_SERVER_URL
  if ($mcpUrl) {
    if ($mcpUrl -notmatch '^http://(localhost|127\.0\.0\.1)(:(\d+))?(/|$)') { return $null }
    $mcpPort = if ($matches[3]) { $matches[3] } else { '80' }
  } else {
    $mcpUrl = "http://localhost:$mcpPort/mcp"
  }
  if (-not (Test-ValidPort $mcpPort)) {
    Write-Host "Invalid MCP server port '$mcpPort' (from MCP_SERVER_PORT or MCP_SERVER_URL; expected 1-65535); chat's MCP server not started." -ForegroundColor Yellow
    return $null
  }
  $mcpPort = [int]$mcpPort

  $proDir = Get-AllotmintProDir $REPO_ROOT
  if (-not $proDir) {
    Write-Host "allotmint-pro not found at $(Get-AllotmintProCandidate $REPO_ROOT); chat's MCP server not started (set ALLOTMINT_PRO_DIR, or START_MCP_SERVER=0 to silence)." -ForegroundColor Yellow
    return $null
  }

  $env:MCP_SERVER_URL = $mcpUrl
  if (-not (Test-PortFree $mcpPort)) {
    Clear-OrphanedMcpWorker $PYTHON $mcpPort
  }
  if (-not (Test-PortFree $mcpPort)) {
    Write-Host "Port $mcpPort already in use; assuming the MCP server is running at $mcpUrl" -ForegroundColor Yellow
    return $null
  }

  $previousPythonPath = $env:PYTHONPATH
  $env:PYTHONPATH = Get-McpServerPythonPath $REPO_ROOT $proDir
  try {
    $process = Start-Process -FilePath $PYTHON -NoNewWindow -PassThru `
      -ArgumentList (Get-McpServerArguments $mcpPort $REPO_ROOT $proDir) `
      -RedirectStandardOutput (Join-Path $logsDir 'mcp-server.log') `
      -RedirectStandardError (Join-Path $logsDir 'mcp-server.err.log')
  } finally {
    $env:PYTHONPATH = $previousPythonPath
  }
  Write-Host "MCP server starting at $mcpUrl (pid $($process.Id), logs: logs\mcp-server*.log)" -ForegroundColor Green
  return $process
}

$mcpProcess = Start-LocalMcpServer

# ───────────── start server ───────────────────
# The backend imports allotmint-pro from the same checkout as the MCP server, so
# pro-only features (screener, risk, the strategy stress test's long-history
# proxies) work locally. Mirrors scripts/bash/run-local-api.sh; BACKEND_USE_PRO=0
# runs it free-only.
$backendProDir = Get-BackendProDir $REPO_ROOT
if ($backendProDir) {
  $env:PYTHONPATH = Get-McpServerPythonPath $REPO_ROOT $backendProDir
  Write-Host "Backend imports allotmint-pro from $backendProDir (BACKEND_USE_PRO=0 to run free-only)" -ForegroundColor Green
}

Write-Host "Starting AllotMint Local API on http://localhost:$port ... (recorded in .local/ports/backend.port)" -ForegroundColor Green

$arguments = @(
  'backend.local_api.main:app',
  '--reload-dir', 'backend',
  '--port', $port,
  '--app-dir', '.'
)
if ($resolvedLogConfig) { $arguments += @('--log-config', $resolvedLogConfig) }
if ($reload) {
  $arguments += '--reload'
  # Without watchfiles uvicorn polls every watched file (StatReload), which
  # costs a steady chunk of a core while idle (#10363). $PYTHON is the
  # interpreter that runs uvicorn below. Mirrors run-local-api.sh.
  & $PYTHON -c "import watchfiles" 2>$null
  if ($LASTEXITCODE -ne 0) {
    Write-Warning 'watchfiles is not installed; uvicorn --reload will poll files (StatReload) and use CPU while idle. Run: pip install -r requirements-dev.txt'
  }
  # Reload on pro changes too, not only backend/.
  if ($backendProDir) { $arguments += @('--reload-dir', (Join-Path $backendProDir 'allotmint_pro')) }
}

try {
  & $PYTHON -m uvicorn @arguments
} finally {
  if ($mcpProcess -and -not $mcpProcess.HasExited) {
    # The whole tree: with --reload the port is held by the reloader's worker,
    # which Stop-Process on the reloader alone would leave running.
    if ($IsWindows -or $env:OS -eq 'Windows_NT') {
      & taskkill.exe /PID $mcpProcess.Id /T /F *> $null
    } else {
      Stop-Process -Id $mcpProcess.Id -ErrorAction SilentlyContinue
    }
  }
}
