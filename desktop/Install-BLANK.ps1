param(
  [string]$SourceDir = $PSScriptRoot,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\BLANK")
)

$ErrorActionPreference = "Stop"

if (-not [Environment]::Is64BitOperatingSystem) {
  throw "BLANK requires Windows x64."
}

function Test-WebView2Runtime {
  $keys = @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
  )
  foreach ($k in $keys) {
    if (Test-Path $k) {
      $pv = (Get-ItemProperty $k -ErrorAction SilentlyContinue).pv
      if ($pv) { return $true }
    }
  }
  return $false
}

if (-not (Test-WebView2Runtime)) {
  Write-Output "WebView2 Runtime not found. Downloading official Microsoft Evergreen Bootstrapper..."
  $bootstrapper = Join-Path $env:TEMP "MicrosoftEdgeWebview2Setup.exe"
  Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $bootstrapper -UseBasicParsing
  $proc = Start-Process -FilePath $bootstrapper -ArgumentList "/silent", "/install" -Wait -PassThru
  Remove-Item -Force $bootstrapper -ErrorAction SilentlyContinue
  if ($proc.ExitCode -ne 0 -or -not (Test-WebView2Runtime)) {
    throw "Failed to install Microsoft Edge WebView2 Runtime. Install it manually from https://developer.microsoft.com/en-us/microsoft-edge/webview2/"
  }
}

$stopScript = Join-Path $SourceDir "Stop-BLANK.ps1"
if (Test-Path $stopScript) {
  & $stopScript -InstallDir $InstallDir
}

# Preserve user data, logs, and backups
$dataDir = Join-Path $env:LOCALAPPDATA "BLANK\data"
$logsDir = Join-Path $env:LOCALAPPDATA "BLANK\logs"
$backupsDir = Join-Path $env:LOCALAPPDATA "BLANK\backups"
New-Item -ItemType Directory -Force -Path $dataDir, $logsDir, $backupsDir, $InstallDir | Out-Null

# Copy application binaries
$itemsToCopy = @(
  "BLANK.exe",
  "Microsoft.Web.WebView2.Core.dll",
  "Microsoft.Web.WebView2.WinForms.dll",
  "WebView2Loader.dll",
  "Uninstall-BLANK.ps1",
  "Stop-BLANK.ps1",
  "README.txt",
  "application",
  "runtime",
  "assets"
)

foreach ($item in $itemsToCopy) {
  $src = Join-Path $SourceDir $item
  $dst = Join-Path $InstallDir $item
  if (Test-Path $src) {
    if (Test-Path $dst) {
      Remove-Item -Recurse -Force $dst
    }
    Copy-Item -Path $src -Destination $dst -Recurse -Force
  }
}

$exePath = Join-Path $InstallDir "BLANK.exe"
$icoPath = Join-Path $InstallDir "assets\blank.ico"

# Helper to set AppUserModelID ("BLANK.Desktop") on .lnk shortcuts
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class ShortcutHelper {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink {}

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    private interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszFile, int cchMaxPath, IntPtr pfd, int fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszName, int cchMaxName);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszDir, int cchMaxPath);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszArgs, int cchMaxPath);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey);
        void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszIconPath, int cchIconPath, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
        void Resolve(IntPtr hwnd, int fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    private interface IPropertyStore {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PROPERTYKEY pkey);
        void GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        void SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        void Commit();
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PROPERTYKEY {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct PROPVARIANT {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
    }

    public static void CreateShortcut(string lnkPath, string targetExe, string workingDir, string iconPath, string appId) {
        var link = (IShellLinkW)new ShellLink();
        link.SetPath(targetExe);
        link.SetWorkingDirectory(workingDir);
        link.SetDescription("BLANK - Local Metadata Cleaner & Downloader");
        link.SetIconLocation(iconPath, 0);

        var store = (IPropertyStore)link;
        var key = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
        var pv = new PROPVARIANT { vt = 31, pwszVal = Marshal.StringToCoTaskMemUni(appId) };
        store.SetValue(ref key, ref pv);
        store.Commit();
        Marshal.FreeCoTaskMem(pv.pwszVal);

        var file = (IPersistFile)link;
        file.Save(lnkPath, true);
    }
}
"@

$desktopLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "BLANK.lnk"
$startMenuLnk = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\BLANK.lnk"
# Remove legacy Blank.lnk if capitalized differently
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath("Desktop")) "Blank.lnk")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Blank.lnk")

[ShortcutHelper]::CreateShortcut($desktopLnk, $exePath, $InstallDir, $icoPath, "BLANK.Desktop")
[ShortcutHelper]::CreateShortcut($startMenuLnk, $exePath, $InstallDir, $icoPath, "BLANK.Desktop")

# Register in Windows Installed Apps (HKCU, no admin required)
$uninstKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\BLANK"
New-Item -Path $uninstKey -Force | Out-Null
Set-ItemProperty -Path $uninstKey -Name "DisplayName" -Value "BLANK"
Set-ItemProperty -Path $uninstKey -Name "DisplayVersion" -Value "0.1.0"
Set-ItemProperty -Path $uninstKey -Name "Publisher" -Value "BLANK"
Set-ItemProperty -Path $uninstKey -Name "InstallLocation" -Value $InstallDir
Set-ItemProperty -Path $uninstKey -Name "DisplayIcon" -Value $icoPath
Set-ItemProperty -Path $uninstKey -Name "UninstallString" -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$InstallDir\Uninstall-BLANK.ps1`""
Set-ItemProperty -Path $uninstKey -Name "NoModify" -Value 1 -Type DWord
Set-ItemProperty -Path $uninstKey -Name "NoRepair" -Value 1 -Type DWord

Write-Output "BLANK installed to $InstallDir"
