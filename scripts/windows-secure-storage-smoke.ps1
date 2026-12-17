[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateScript({ Test-Path $_ -PathType Leaf })]
  [string]$ExePath,
  [string]$ResultPath = (Join-Path $env:APPDATA 'SYNTHNET\secure-storage-smoke-result.json')
)
$ErrorActionPreference = 'Stop'
$ExePath = (Resolve-Path $ExePath).Path
$ResultPath = [System.IO.Path]::GetFullPath($ResultPath)
$ResultDir = Split-Path -Parent $ResultPath
if (Test-Path $ResultPath) { Remove-Item -Force $ResultPath }
New-Item -ItemType Directory -Force -Path $ResultDir | Out-Null

Write-Host 'Launching the packaged SYNTHNET app in secure-storage and data-backup smoke mode.'
Write-Host 'Accept the Windows UAC prompt if shown. Synthetic test data is used; this mode does not start the hotspot or network services.'
$process = Start-Process -FilePath $ExePath -ArgumentList '--secure-storage-smoke' -Verb RunAs -PassThru -Wait
if ($process.ExitCode -ne 0) {
  throw "SYNTHNET secure-storage smoke failed with exit code $($process.ExitCode). Check the result file or error dialog."
}
if (-not (Test-Path $ResultPath -PathType Leaf)) {
  # Electron's userData directory may use the package's lowercase application name.
  $fallback = Join-Path $env:APPDATA 'synthnet\secure-storage-smoke-result.json'
  if (Test-Path $fallback -PathType Leaf) { $ResultPath = $fallback }
}
if (-not (Test-Path $ResultPath -PathType Leaf)) {
  throw "The smoke process exited successfully but did not write its result file. Look for secure-storage-smoke-result.json under $env:APPDATA."
}
$result = Get-Content -Raw $ResultPath | ConvertFrom-Json
$result | Format-List
if ($result.ok -ne $true -or $result.platform -ne 'win32' -or $result.arch -ne 'x64') {
  throw "SYNTHNET secure-storage smoke did not pass Windows x64 validation. Result: $ResultPath"
}
Write-Host "PASS: real Electron safeStorage, encrypted backup, and restore smoke completed. Result: $ResultPath" -ForegroundColor Green
