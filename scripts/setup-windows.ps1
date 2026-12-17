#requires -Version 5.1
<#
.SYNOPSIS
  Reproducible Windows setup for the local Ukrainian faster-whisper runtime.
.DESCRIPTION
  Installs a workspace-local uv, managed CPython 3.12, an isolated .venv,
  faster-whisper + CUDA 12 wheels (unless -CpuOnly), and the pinned model.
  Nothing is written to the registry or system Python. Requires internet access.
  Safe to re-run: an existing Python 3.12 .venv is reused; a broken/old one is recreated.

  Tested on Windows 11 x64 with PowerShell 5.1 / Node 26 environment, including repeat runs.
  After setup run: .\.venv\Scripts\python.exe packages\dsh-client-voice-input\worker\stt_server.py --help
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = '',
    [string]$ToolsDir = '',
    [switch]$CpuOnly,
    [switch]$WithDevTools,
    [switch]$SkipModel
)
$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) { $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path }
if (-not $ToolsDir) { $ToolsDir = Join-Path $RepoRoot '.tools' }
New-Item -ItemType Directory -Force -Path $ToolsDir | Out-Null

$uvDir = Join-Path $ToolsDir 'uv'
$uv = Join-Path $uvDir 'uv.exe'
if (-not (Test-Path -LiteralPath $uv)) {
    Write-Host '[1/6] Downloading uv...'
    New-Item -ItemType Directory -Force -Path $uvDir | Out-Null
    $zip = Join-Path $uvDir 'uv.zip'
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -Uri 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip' -OutFile $zip -UseBasicParsing
    Expand-Archive -LiteralPath $zip -DestinationPath $uvDir -Force
    Remove-Item -LiteralPath $zip -Force
} else {
    Write-Host '[1/6] uv already present'
}

$env:UV_PYTHON_INSTALL_DIR = Join-Path $ToolsDir 'uv-python'
$env:UV_CACHE_DIR = Join-Path $ToolsDir 'uv-cache'
$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'

Write-Host '[2/6] Installing managed Python 3.12...'
& $uv python install 3.12
if ($LASTEXITCODE -ne 0) { throw "uv python install failed ($LASTEXITCODE)" }

$venv = Join-Path $RepoRoot '.venv'
$vpy = Join-Path $venv 'Scripts\python.exe'
$reuseVenv = $false
if (Test-Path -LiteralPath $vpy) {
    & $vpy -c "import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)" 2>$null
    $reuseVenv = ($LASTEXITCODE -eq 0)
}
if ($reuseVenv) {
    Write-Host '[3/6] Reusing existing .venv (Python 3.12)...'
} else {
    if (Test-Path -LiteralPath $venv) {
        Write-Host '[3/6] Existing .venv is incomplete or not Python 3.12; recreating...'
        & $uv venv --clear --python 3.12 --python-preference only-managed $venv
    } else {
        Write-Host '[3/6] Creating .venv...'
        & $uv venv --python 3.12 --python-preference only-managed $venv
    }
    if ($LASTEXITCODE -ne 0) { throw "uv venv failed ($LASTEXITCODE)" }
}

Write-Host '[4/6] Installing pinned packages...'
& $uv pip install --python $vpy -r (Join-Path $RepoRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw "core package install failed ($LASTEXITCODE)" }
if (-not $CpuOnly) {
    & $uv pip install --python $vpy -r (Join-Path $RepoRoot 'requirements-cuda.txt')
    if ($LASTEXITCODE -ne 0) { throw "CUDA package install failed ($LASTEXITCODE)" }
}
if ($WithDevTools) {
    & $uv pip install --python $vpy -r (Join-Path $RepoRoot 'requirements-dev.txt')
    if ($LASTEXITCODE -ne 0) { throw "dev package install failed ($LASTEXITCODE)" }
}

if ($SkipModel) {
    Write-Host '[5/6] Skipping model download (-SkipModel).'
} else {
    Write-Host '[5/6] Downloading and verifying pinned large-v3-turbo...'
    & $vpy (Join-Path $RepoRoot 'scripts\download_model.py')
    if ($LASTEXITCODE -ne 0) { throw "model download/verification failed ($LASTEXITCODE)" }
}

Write-Host '[6/6] Done.'
$worker = Join-Path $RepoRoot 'packages\dsh-client-voice-input\worker\stt_server.py'
Write-Host "Python:  $vpy"
Write-Host "Worker:  $worker"
Write-Host 'CPU-only or GPU is chosen automatically by the worker (cuda -> cpu fallback).'
