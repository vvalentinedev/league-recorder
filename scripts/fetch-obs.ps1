# Downloads portable OBS Studio (Windows) into vendor/obs-portable.
# Pin to 31.1+ for the dual-signed game-capture hook (Vanguard/LoL fix).
param(
  [string]$Version = "31.1.2",
  [string]$Dest = "vendor/obs-portable",
  [string]$Arch = "x64"
)
$ErrorActionPreference = "Stop"
if ($Arch -ne "x64" -and $Arch -ne "arm64") { throw "Arch must be x64 or arm64" }
$zip = "OBS-Studio-$Version-Windows-$Arch.zip"
$url = "https://github.com/obsproject/obs-studio/releases/download/$Version/$zip"
Write-Host "[obs:fetch] $url -> $Dest"
if (Test-Path $Dest) { Write-Host "[obs:fetch] already exists, delete $Dest to re-fetch"; exit 0 }
New-Item -ItemType Directory -Force -Path "vendor" | Out-Null
$tmp = Join-Path $env:TEMP $zip
Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
Expand-Archive -Path $tmp -DestinationPath $Dest -Force
$exe = Join-Path $Dest "bin/64bit/obs64.exe"
if (-not (Test-Path $exe)) {
  $sub = Get-ChildItem -Directory $Dest | Select-Object -First 1
  if ($sub -and (Test-Path (Join-Path $sub.FullName "bin/64bit/obs64.exe"))) {
    Get-ChildItem $sub.FullName | Move-Item -Destination $Dest -Force
  }
}
Write-Host "[obs:fetch] done. Exe: $Dest/bin/64bit/obs64.exe"
Write-Host 'Next: npm run poc -- --mock-obs --lol-url=http://127.0.0.1:2998'
