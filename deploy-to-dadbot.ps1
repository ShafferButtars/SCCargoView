#requires -Version 5
<#
  deploy-to-dadbot.ps1

  Builds SC Cargo View and vendors the output into the dadbot Django project,
  where it is served at /projects/cargo/ (assets under /static/cargo/).

  Usage:   .\deploy-to-dadbot.ps1            # assumes dadbot at C:\Projects\dadbot
           .\deploy-to-dadbot.ps1 -Dadbot D:\path\to\dadbot

  Afterwards, in dadbot:
       .\venv\Scripts\python manage.py collectstatic --noinput
       (then restart gunicorn)
#>
param([string]$Dadbot = 'C:\Projects\dadbot')

$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot

Write-Host '==> Building SC Cargo View...' -ForegroundColor Cyan
Push-Location $src
try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed (exit $LASTEXITCODE)" }
} finally {
    Pop-Location
}

$dist     = Join-Path $src 'dist'
$staticTo = Join-Path $Dadbot 'static\cargo'
$tplTo    = Join-Path $Dadbot 'cargo\templates\cargo'

Write-Host "==> Vendoring into $Dadbot ..." -ForegroundColor Cyan

# Static bundle (JS/CSS/JSON) -> static/cargo  (wipe first so stale hashed files don't pile up)
if (Test-Path $staticTo) { Remove-Item -Recurse -Force $staticTo }
New-Item -ItemType Directory -Force -Path $staticTo | Out-Null
Copy-Item -Recurse -Force (Join-Path $dist 'assets') $staticTo
Copy-Item -Force (Join-Path $dist 'SCCargoData.json') $staticTo

# Entry HTML -> Django template
New-Item -ItemType Directory -Force -Path $tplTo | Out-Null
Copy-Item -Force (Join-Path $dist 'index.html') (Join-Path $tplTo 'index.html')

Write-Host ''
Write-Host 'Done vendoring. Next, in dadbot:' -ForegroundColor Green
Write-Host '    .\venv\Scripts\python manage.py collectstatic --noinput'
Write-Host '    (then restart gunicorn)'
