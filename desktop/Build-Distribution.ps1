$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$distDir = Join-Path $projectRoot "dist\BLANK"
$csc = Get-ChildItem "C:\Windows\Microsoft.NET\Framework64\v4*" -Filter "csc.exe" -Recurse | Select-Object -First 1 -ExpandProperty FullName
if (-not $csc) { throw "Could not locate .NET Framework x64 csc.exe" }

$wvLibDir = Join-Path $PSScriptRoot "vendor\webview2\lib\net462"
$wvNativeDll = Join-Path $PSScriptRoot "vendor\webview2\runtimes\win-x64\native\WebView2Loader.dll"
$wvCore = Join-Path $wvLibDir "Microsoft.Web.WebView2.Core.dll"
$wvWinForms = Join-Path $wvLibDir "Microsoft.Web.WebView2.WinForms.dll"

foreach ($req in @($wvCore, $wvWinForms, $wvNativeDll)) {
  if (-not (Test-Path $req)) { throw "Missing WebView2 SDK file: $req" }
}

Write-Output "1. Building Next.js production standalone..."
Push-Location $projectRoot
try {
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw "next build failed" }
  & node scripts\prepare-standalone.mjs
  if ($LASTEXITCODE -ne 0) { throw "prepare-standalone failed" }
} finally {
  Pop-Location
}

Write-Output "2. Assembling dist\BLANK\..."
if (Test-Path $distDir) { Remove-Item -Recurse -Force $distDir }
New-Item -ItemType Directory -Force -Path `
  $distDir, `
  (Join-Path $distDir "application"), `
  (Join-Path $distDir "runtime\node"), `
  (Join-Path $distDir "runtime\ffmpeg"), `
  (Join-Path $distDir "runtime\exiftool"), `
  (Join-Path $distDir "runtime\c2patool"), `
  (Join-Path $distDir "runtime\yt-dlp"), `
  (Join-Path $distDir "runtime\deno"), `
  (Join-Path $distDir "assets") | Out-Null

# Copy production Next.js standalone
Copy-Item -Path (Join-Path $projectRoot ".next\standalone\*") -Destination (Join-Path $distDir "application") -Recurse -Force

# Copy assets & WebView2 SDK DLLs
Copy-Item -Path (Join-Path $projectRoot "public\blank.ico") -Destination (Join-Path $distDir "assets\blank.ico") -Force
Copy-Item -Path $wvCore, $wvWinForms, $wvNativeDll -Destination $distDir -Force

# Copy bundled runtimes
$nodeExe = (Get-Command node.exe).Source
Copy-Item -Path $nodeExe -Destination (Join-Path $distDir "runtime\node\node.exe") -Force

$ffmpegExe = (Get-Command ffmpeg.exe -ErrorAction SilentlyContinue).Source
$ffprobeExe = (Get-Command ffprobe.exe -ErrorAction SilentlyContinue).Source
if ($ffmpegExe) { Copy-Item -Path $ffmpegExe -Destination (Join-Path $distDir "runtime\ffmpeg\ffmpeg.exe") -Force }
if ($ffprobeExe) { Copy-Item -Path $ffprobeExe -Destination (Join-Path $distDir "runtime\ffmpeg\ffprobe.exe") -Force }

$exifExe = (Get-Command exiftool.exe -ErrorAction SilentlyContinue).Source
if ($exifExe) {
  $exifDir = Split-Path -Parent $exifExe
  Copy-Item -Path (Join-Path $exifDir "*") -Destination (Join-Path $distDir "runtime\exiftool") -Recurse -Force
}

$c2paExe = (Get-Command c2patool.exe -ErrorAction SilentlyContinue).Source
if ($c2paExe) { Copy-Item -Path $c2paExe -Destination (Join-Path $distDir "runtime\c2patool\c2patool.exe") -Force }

$ytdlpExe = (Get-Command yt-dlp.exe -ErrorAction SilentlyContinue).Source
if ($ytdlpExe) { Copy-Item -Path $ytdlpExe -Destination (Join-Path $distDir "runtime\yt-dlp\yt-dlp.exe") -Force }

$denoExe = (Get-Command deno.exe -ErrorAction SilentlyContinue).Source
if ($denoExe) { Copy-Item -Path $denoExe -Destination (Join-Path $distDir "runtime\deno\deno.exe") -Force }

Write-Output "3. Compiling BLANK.exe (native Windows Forms + WebView2 x64)..."
$icoFile = Join-Path $distDir "assets\blank.ico"
& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  /win32icon:"$icoFile" `
  /out:"$(Join-Path $distDir 'BLANK.exe')" `
  /r:System.dll,System.Drawing.dll,System.Windows.Forms.dll,System.Core.dll `
  /r:"$wvCore" /r:"$wvWinForms" `
  "$(Join-Path $PSScriptRoot 'BLANKLauncher.cs')"
if ($LASTEXITCODE -ne 0) { throw "CSC failed compiling BLANKLauncher.cs" }

Write-Output "4. Compiling BLANK-Setup.exe..."
& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  /win32icon:"$icoFile" `
  /out:"$(Join-Path $distDir 'BLANK-Setup.exe')" `
  /r:System.dll,System.Drawing.dll,System.Windows.Forms.dll `
  "$(Join-Path $PSScriptRoot 'BLANKSetup.cs')"
if ($LASTEXITCODE -ne 0) { throw "CSC failed compiling BLANKSetup.cs" }

# Copy installer & helper scripts
Copy-Item -Path `
  (Join-Path $PSScriptRoot "Install-BLANK.ps1"), `
  (Join-Path $PSScriptRoot "Uninstall-BLANK.ps1"), `
  (Join-Path $PSScriptRoot "Stop-BLANK.ps1"), `
  (Join-Path $PSScriptRoot "README.txt") `
  -Destination $distDir -Force

Write-Output "5. Sanity check..."
foreach ($essential in @("BLANK.exe", "BLANK-Setup.exe", "WebView2Loader.dll", "application\server.js", "runtime\node\node.exe")) {
  $p = Join-Path $distDir $essential
  if (-not (Test-Path $p)) { throw "Sanity check failed: missing $p" }
}
Write-Output "SUCCESS: dist\BLANK\ is ready."
