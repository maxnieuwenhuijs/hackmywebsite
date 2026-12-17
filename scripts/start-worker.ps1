# Starts the production worker against the local portal in real-scan mode.
# Reads the worker token from apps/web/.env.local (never prints it), then runs worker/worker.mjs.
#
#   pwsh -File scripts/start-worker.ps1                 # real scan: the swarm with its Overseer (as in production)
#   $env:HMW_SCAN_ENGINE='agent'; pwsh -File scripts/start-worker.ps1   # one DSH agent, development only
#   $env:HMW_SCAN_ADAPTER='mock'; pwsh -File scripts/start-worker.ps1   # old demo scan
#
# This machine only: the local portal on :3123 and the egress override 203.0.113.10.

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $repo 'apps\web\.env.local'
if (-not (Test-Path $envFile)) { throw "missing $envFile (copy .env.example or the local config first)" }

$line = Get-Content $envFile | Where-Object { $_ -match '^\s*WORKER_TOKEN\s*=' } | Select-Object -First 1
if (-not $line) { throw 'WORKER_TOKEN is not set in apps/web/.env.local' }
$token = ($line -split '=', 2)[1].Trim().Trim('"')

$env:HMW_WEB_URL = if ($env:HMW_WEB_URL) { $env:HMW_WEB_URL } else { 'http://localhost:3123' }
$env:HMW_WORKER_TOKEN = $token
$env:HMW_EGRESS_IP = if ($env:HMW_EGRESS_IP) { $env:HMW_EGRESS_IP } else { '203.0.113.10' }
$env:HMW_SCAN_ADAPTER = if ($env:HMW_SCAN_ADAPTER) { $env:HMW_SCAN_ADAPTER } else { 'swarm' }
$env:HMW_SCAN_ENGINE = if ($env:HMW_SCAN_ENGINE) { $env:HMW_SCAN_ENGINE } else { 'swarm' }
$env:DSH_HOME = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$env:DSH_PRICING_FILE = if ($env:DSH_PRICING_FILE) { $env:DSH_PRICING_FILE } else { Join-Path $repo 'pricing.deepseek.json' }
$env:HMW_SCAN_MODEL = if ($env:HMW_SCAN_MODEL) { $env:HMW_SCAN_MODEL } else { 'deepseek-flash' }
$env:HMW_SCAN_PROVIDER = if ($env:HMW_SCAN_PROVIDER) { $env:HMW_SCAN_PROVIDER } else { 'deepseek' }
$env:AI_USD_EUR_RATE = if ($env:AI_USD_EUR_RATE) { $env:AI_USD_EUR_RATE } else { '0.92' }

Write-Host "[start-worker] web=$env:HMW_WEB_URL adapter=$env:HMW_SCAN_ADAPTER engine=$env:HMW_SCAN_ENGINE model=$env:HMW_SCAN_MODEL pricing=$env:DSH_PRICING_FILE"
Set-Location $repo
node worker/worker.mjs
