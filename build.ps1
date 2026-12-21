# Baut das ZIP für Firefox/Chrome: manifest.json liegt direkt oben im ZIP,
# nur die Dateien der Extension, kein .git-Ordner.
# Aufruf:  .\build.ps1   -> erzeugt ..\Daily-DLE-extension-Vers-<version>.zip

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$version = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
$out = Join-Path (Split-Path $PSScriptRoot -Parent) "Daily-DLE-extension-Vers-$version.zip"

# git archive packt den committeten Stand mit korrekten Pfaden (Schrägstriche),
# Compress-Archive in Windows PowerShell 5.1 nutzt Backslashes, die Firefox ablehnt.
git archive --format=zip -o $out HEAD manifest.json background.js popup.html popup.js sets.html sets.js sets-page.js style.css icons LICENSE
if ($LASTEXITCODE -ne 0) { throw "git archive fehlgeschlagen" }

Write-Host "Erstellt: $out"
