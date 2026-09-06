# Self-elevates so the managed portable OBS game-capture hook works with LoL/Vanguard.
# Usage: powershell -ExecutionPolicy Bypass -File scripts/run-admin.ps1 [-- <app args>]
$ErrorActionPreference = "Stop"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $args_str = $args -join " "
  Write-Host "[run-admin] elevating..."
  Start-Process powershell -Verb RunAs -ArgumentList "-ExecutionPolicy Bypass -File `"$PSCommandPath`" $args_str"
  exit 0
}
Write-Host "[run-admin] admin OK, starting app..."
npm run poc -- @args
