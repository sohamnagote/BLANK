param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\BLANK")
)

$ErrorActionPreference = "SilentlyContinue"

$blankProcs = Get-Process -Name "BLANK"
foreach ($p in $blankProcs) {
  if ($p.Path -and $p.Path.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase)) {
    $p.CloseMainWindow() | Out-Null
    if (-not $p.WaitForExit(2000)) {
      Stop-Process -Id $p.Id -Force
    }
  }
}

# Only stop node.exe processes whose CommandLine is inside $InstallDir
$escaped = [Regex]::Escape($InstallDir)
$ownedNodes = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
  $_.CommandLine -and $_.CommandLine -match $escaped
}
foreach ($n in $ownedNodes) {
  Stop-Process -Id $n.ProcessId -Force
}
