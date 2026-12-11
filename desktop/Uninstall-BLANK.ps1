param(
  [switch]$RemoveUserData,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\BLANK")
)

$ErrorActionPreference = "SilentlyContinue"

$stopScript = Join-Path $InstallDir "Stop-BLANK.ps1"
if (Test-Path $stopScript) {
  & $stopScript -InstallDir $InstallDir
}

Remove-Item -Force (Join-Path ([Environment]::GetFolderPath("Desktop")) "BLANK.lnk")
Remove-Item -Force (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\BLANK.lnk")
Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "BLANK"
Remove-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\BLANK" -Recurse -Force

if (Test-Path $InstallDir) {
  Remove-Item -Path $InstallDir -Recurse -Force
}

if ($RemoveUserData) {
  $userRoot = Join-Path $env:LOCALAPPDATA "BLANK"
  if (Test-Path $userRoot) {
    Remove-Item -Path $userRoot -Recurse -Force
  }
}

Write-Output "BLANK uninstalled."
