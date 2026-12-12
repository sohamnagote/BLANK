# BLANK

Local-only metadata cleaner and public media downloader packaged as a standalone Windows x64 desktop application (`BLANK.exe`) using Windows Forms and Microsoft Edge WebView2.

## Features

- **Clean mode**: Strips private metadata (GPS, device model, serial numbers, author, timestamps, software, comments, embedded thumbnails, C2PA Content Credentials, and IPTC `DigitalSourceType`) from `jpg`, `png`, `webp`, `heic`, `mp4`, `mov`, `mkv`, `mp3`, `m4a`, and `wav` files locally. Preserves ICC profiles, image orientation, video rotation, audio tracks, and subtitle tracks, and writes new `_clean` files without modifying originals.
- **Video mode**: Inspects public links via `yt-dlp` + `Deno`, shows available quality tiers (`Best`, `1080p`, `720p`, `480p` preferring H.264 + AAC MP4), and downloads directly to your `Downloads` folder with speed, ETA, cancel, retry, and playlist confirmation.
- **MP3 mode**: Extracts best VBR audio (`-x --audio-format mp3 --audio-quality 0`) with title, artist, and cover art embedded.
- **Native desktop shell**: Runs inside a dedicated WebView2 window (`BLANK.Desktop` AppUserModelID) with single-instance focus, close-to-tray, optional Start with Windows (`OFF` by default), rotating logs, and zero external browser dependency.

---

## Windows Installation Guide (v1.0.0)

### Option 1: Install from Release Archive
1. Download `BLANK-v1.0.0-win-x64.zip` and extract it.
2. Run **`BLANK-Setup.exe`** (or run `Install-BLANK.ps1` in PowerShell).
3. The installer verifies Microsoft Edge WebView2 Runtime (installing the official Evergreen Runtime silently if missing), copies BLANK to `%LOCALAPPDATA%\Programs\BLANK`, and creates Desktop and Start Menu shortcuts.
4. Open **BLANK** from your Desktop or Start Menu.
5. *(Optional)* Right-click **BLANK** on your taskbar and choose **Pin to taskbar**.

### Paths & Data
- **Application binaries**: `%LOCALAPPDATA%\Programs\BLANK`
- **User data & settings**: `%LOCALAPPDATA%\BLANK\data`
- **Logs**: `%LOCALAPPDATA%\BLANK\logs` (`launcher.log`, `backend.log`, `backend_error.log`)
- **Default downloads**: `%USERPROFILE%\Downloads`

### Uninstall
- Open Windows **Installed Apps**, search for **BLANK**, and click **Uninstall** (or run `Uninstall-BLANK.ps1`). User data in `%LOCALAPPDATA%\BLANK\data` is preserved by default unless `-RemoveUserData` is passed.

---

## Build from Source (Windows x64)

### Prerequisites
- Node.js 20+
- .NET Framework 4.x (`csc.exe`, included with Windows)
- `ffmpeg`, `ffprobe`, `exiftool`, `c2patool`, `yt-dlp`, `deno` on `PATH`

### Commands
```powershell
npm install
npm test
powershell -NoProfile -ExecutionPolicy Bypass -File desktop\Build-Distribution.ps1
```

`Build-Distribution.ps1` produces the complete standalone distribution in `dist\BLANK\`, including `BLANK.exe`, `BLANK-Setup.exe`, `application\`, `runtime\`, and WebView2 SDK dependencies.
