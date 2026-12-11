BLANK — Standalone Windows x64 Desktop Application
====================================================

Installation:
  1. Run BLANK-Setup.exe (or Install-BLANK.ps1).
  2. BLANK installs to %LOCALAPPDATA%\Programs\BLANK.
  3. Launch BLANK from your Desktop or Start Menu shortcut.
  4. Right-click the BLANK icon on your taskbar -> Pin to taskbar.

User Data & Logs:
  - Settings & WebView2 profile: %LOCALAPPDATA%\BLANK\data
  - Logs (launcher, backend):   %LOCALAPPDATA%\BLANK\logs
  - Default downloads:          %USERPROFILE%\Downloads

Uninstall:
  - Use Windows Installed Apps ("BLANK") or run Uninstall-BLANK.ps1.
  - User data is preserved by default unless -RemoveUserData is passed.
