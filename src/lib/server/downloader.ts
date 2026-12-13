import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  DownloadErrorKind,
  MediaProbeResult,
  ProbePlaylistEntry,
  VideoQualityOption,
  VideoQualityTier,
} from "@/lib/types";
import { spawnArgs } from "./exec";
import { sanitizeFilename } from "./security";
import { detectPlatformFromUrl, validatePublicHttpUrl } from "./urlSafety";

export function getDefaultSaveFolder(): string {
  return path.join(os.homedir(), "Downloads");
}

export function resolveSaveFolder(rawFolder?: string): string {
  const trimmed = (rawFolder ?? "").trim();
  if (!trimmed) return getDefaultSaveFolder();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function classifyYtDlpError(rawOutput: string): {
  kind: DownloadErrorKind;
  message: string;
} {
  const text = rawOutput.trim();
  if (/drm|widevine|fairplay|playready|is encrypted/i.test(text)) {
    return {
      kind: "drm",
      message: "This stream is DRM-protected and cannot be downloaded.",
    };
  }
  if (
    /private video|sign in|log in|cookies|members-only|join this channel|authentication|login required/i.test(
      text
    )
  ) {
    return {
      kind: "private",
      message:
        "This link is private or requires login. Blank only downloads public links.",
    };
  }
  if (
    /geo-?restricted|not available in your country|blocked it in your country|country/i.test(
      text
    )
  ) {
    return {
      kind: "region",
      message: "This content is region-locked or unavailable in your area.",
    };
  }
  if (
    /unable to extract|extractor|nsig|signature|http error 403|precondition failed|player/i.test(
      text
    )
  ) {
    return {
      kind: "outdated",
      message: "Extractor failed — yt-dlp may be outdated. Try updating yt-dlp.",
    };
  }
  if (/unsupported url|not a valid url|no video formats/i.test(text)) {
    return {
      kind: "unsupported",
      message: "Unsupported URL or no downloadable public media found.",
    };
  }
  if (/timed out|name or service not known|getaddrinfo|connection/i.test(text)) {
    return {
      kind: "network",
      message: "Network error while contacting the source.",
    };
  }
  const lastLine =
    text
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .pop() ?? "Download failed";
  return {
    kind: "unknown",
    message: lastLine.replace(/^ERROR:\s*/i, "").slice(0, 180),
  };
}

interface RawYtDlpFormat {
  format_id?: string;
  ext?: string;
  vcodec?: string;
  acodec?: string;
  height?: number;
  width?: number;
  filesize?: number;
  filesize_approx?: number;
  tbr?: number;
}

interface RawYtDlpEntry {
  url?: string;
  webpage_url?: string;
  id?: string;
  title?: string;
  duration?: number;
}

interface RawYtDlpJson {
  _type?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  creator?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  extractor_key?: string;
  playlist_count?: number;
  entries?: RawYtDlpEntry[];
  formats?: RawYtDlpFormat[];
}

function estimateFormatSize(
  fmt: RawYtDlpFormat,
  durationSeconds: number | null
): number | null {
  if (typeof fmt.filesize === "number" && fmt.filesize > 0) return fmt.filesize;
  if (typeof fmt.filesize_approx === "number" && fmt.filesize_approx > 0) {
    return fmt.filesize_approx;
  }
  if (
    typeof fmt.tbr === "number" &&
    fmt.tbr > 0 &&
    durationSeconds &&
    durationSeconds > 0
  ) {
    return Math.round((fmt.tbr * 1000 * durationSeconds) / 8);
  }
  return null;
}

function buildQualityOptions(
  formats: RawYtDlpFormat[],
  durationSeconds: number | null
): VideoQualityOption[] {
  const videoFormats = formats.filter(
    (f) => f.vcodec && f.vcodec !== "none" && typeof f.height === "number"
  );
  if (videoFormats.length === 0) {
    return [{ tier: "best", label: "Best", height: null, sizeBytes: null }];
  }

  const audioFormats = formats.filter(
    (f) =>
      (!f.vcodec || f.vcodec === "none") &&
      f.acodec &&
      f.acodec !== "none"
  );
  const bestAudio =
    audioFormats.find((a) => a.acodec?.startsWith("mp4a")) ??
    audioFormats[audioFormats.length - 1];
  const audioSize = bestAudio
    ? estimateFormatSize(bestAudio, durationSeconds) ?? 0
    : 0;

  const pickForCap = (maxHeight: number | null): RawYtDlpFormat | undefined => {
    const eligible = maxHeight
      ? videoFormats.filter((f) => (f.height ?? 0) <= maxHeight)
      : videoFormats;
    if (eligible.length === 0) return undefined;
    // Prefer highest height, then H.264/MP4
    return [...eligible].sort((a, b) => {
      const hDiff = (b.height ?? 0) - (a.height ?? 0);
      if (hDiff !== 0) return hDiff;
      const aMp4 = a.vcodec?.startsWith("avc1") || a.ext === "mp4" ? 1 : 0;
      const bMp4 = b.vcodec?.startsWith("avc1") || b.ext === "mp4" ? 1 : 0;
      return bMp4 - aMp4;
    })[0];
  };

  const options: VideoQualityOption[] = [];
  const bestFmt = pickForCap(null);
  if (bestFmt) {
    const vSize = estimateFormatSize(bestFmt, durationSeconds);
    options.push({
      tier: "best",
      label: "Best",
      height: bestFmt.height ?? null,
      sizeBytes: vSize !== null ? vSize + (bestFmt.acodec === "none" ? audioSize : 0) : null,
    });
  }

  const tiers: Array<{
    tier: VideoQualityTier;
    label: string;
    minH: number;
    maxH: number;
  }> = [
    { tier: "1080p", label: "1080p", minH: 900, maxH: 1080 },
    { tier: "720p", label: "720p", minH: 600, maxH: 720 },
    { tier: "480p", label: "480p", minH: 360, maxH: 480 },
  ];

  for (const t of tiers) {
    const exactMatch = videoFormats.some(
      (f) => (f.height ?? 0) >= t.minH && (f.height ?? 0) <= t.maxH
    );
    if (!exactMatch) continue;
    const picked = pickForCap(t.maxH);
    if (!picked) continue;
    const vSize = estimateFormatSize(picked, durationSeconds);
    options.push({
      tier: t.tier,
      label: t.label,
      height: picked.height ?? t.maxH,
      sizeBytes:
        vSize !== null ? vSize + (picked.acodec === "none" ? audioSize : 0) : null,
    });
  }

  return options;
}

export async function probeMediaUrl(
  rawUrl: string,
  signal?: AbortSignal
): Promise<MediaProbeResult> {
  const validated = await validatePublicHttpUrl(rawUrl);
  if (!validated.ok || !validated.url) {
    throw new Error(validated.error ?? "Invalid URL");
  }

  const res = await spawnArgs(
    "yt-dlp",
    [
      "--ignore-config",
      "--dump-single-json",
      "--flat-playlist",
      "--no-warnings",
      "--",
      validated.url,
    ],
    { signal, timeoutMs: 30000 }
  );

  if (res.cancelled) {
    throw new Error("Cancelled");
  }
  if (res.spawnError) {
    throw new Error("yt-dlp binary not found on PATH");
  }
  if (res.code !== 0 || !res.stdout.trim()) {
    const classified = classifyYtDlpError(res.stderr || res.stdout);
    const err = new Error(classified.message) as Error & {
      errorKind?: DownloadErrorKind;
    };
    err.errorKind = classified.kind;
    throw err;
  }

  const data = JSON.parse(res.stdout) as RawYtDlpJson;
  const platform = validated.platform ?? data.extractor_key ?? "Link";

  if (data._type === "playlist" && Array.isArray(data.entries)) {
    const entries: ProbePlaylistEntry[] = data.entries
      .map((entry) => ({
        url: entry.webpage_url ?? entry.url ?? "",
        title: entry.title ?? "Untitled item",
        durationSeconds:
          typeof entry.duration === "number" ? entry.duration : null,
      }))
      .filter((e) => e.url.startsWith("http"));

    return {
      url: validated.url,
      platform,
      isPlaylist: true,
      title: data.title ?? "Playlist",
      creator: data.uploader ?? data.channel ?? data.creator ?? null,
      durationSeconds: null,
      thumbnailUrl: data.thumbnail ?? null,
      qualities: [{ tier: "best", label: "Best", height: null, sizeBytes: null }],
      playlistCount: data.playlist_count ?? entries.length,
      playlistEntries: entries,
    };
  }

  const durationSeconds =
    typeof data.duration === "number" && Number.isFinite(data.duration)
      ? data.duration
      : null;

  return {
    url: data.webpage_url ?? validated.url,
    platform,
    isPlaylist: false,
    title: data.title ?? "Untitled media",
    creator: data.uploader ?? data.channel ?? data.creator ?? null,
    durationSeconds,
    thumbnailUrl: data.thumbnail ?? null,
    qualities: buildQualityOptions(data.formats ?? [], durationSeconds),
  };
}

export async function allocateUniqueBaseName(
  saveFolder: string,
  rawTitle: string,
  ext: string
): Promise<string> {
  const safeBase = sanitizeFilename(rawTitle).slice(0, 120) || "download";
  const existing = await fs.readdir(saveFolder).catch(() => []);
  const existingSet = new Set(existing.map((f) => f.toLowerCase()));

  let candidate = safeBase;
  let counter = 1;
  while (
    existingSet.has(`${candidate}.${ext}`.toLowerCase()) ||
    existingSet.has(`${candidate}.part`.toLowerCase())
  ) {
    candidate = `${safeBase} (${counter})`;
    counter += 1;
  }
  return candidate;
}

export async function cleanupPartialFiles(
  saveFolder: string,
  baseName: string
): Promise<void> {
  const entries = await fs.readdir(saveFolder).catch(() => []);
  const prefix = baseName.toLowerCase();
  await Promise.all(
    entries.map(async (entry) => {
      const lower = entry.toLowerCase();
      if (
        lower.startsWith(prefix) &&
        (lower.endsWith(".part") ||
          lower.endsWith(".ytdl") ||
          lower.includes(".temp."))
      ) {
        await fs.rm(path.join(saveFolder, entry), { force: true }).catch(() => {});
      }
    })
  );
}

export interface StartDownloadOptions {
  jobId: string;
  url: string;
  mode: "video" | "mp3";
  quality: VideoQualityTier;
  title?: string;
  saveFolder?: string;
  randomFilename?: boolean;
  signal?: AbortSignal;
  onProgress?: (data: {
    progress: number;
    speed: string | null;
    eta: string | null;
  }) => void;
}

export interface StartDownloadResult {
  outputPath: string;
  outputName: string;
}

function buildVideoFormatArg(quality: VideoQualityTier): string {
  const h =
    quality === "1080p"
      ? "[height<=1080]"
      : quality === "720p"
        ? "[height<=720]"
        : quality === "480p"
          ? "[height<=480]"
          : "";
  return `bv*${h}[vcodec^=avc1]+ba[acodec^=mp4a]/bv*${h}[ext=mp4]+ba[ext=m4a]/bv*${h}+ba/b${h}/b`;
}

export async function startMediaDownload(
  options: StartDownloadOptions
): Promise<StartDownloadResult> {
  const validated = await validatePublicHttpUrl(options.url);
  if (!validated.ok || !validated.url) {
    throw new Error(validated.error ?? "Invalid URL");
  }

  const saveFolder = resolveSaveFolder(options.saveFolder);
  await fs.mkdir(saveFolder, { recursive: true });

  const targetExt = options.mode === "mp3" ? "mp3" : "mp4";
  const rawBase = options.randomFilename
    ? `blank_${randomBytes(5).toString("hex")}`
    : options.title || detectPlatformFromUrl(validated.url);
  const baseName = await allocateUniqueBaseName(
    saveFolder,
    rawBase,
    targetExt
  );
  const outputTemplate = path.join(saveFolder, `${baseName}.%(ext)s`);

  const args: string[] = [
    "--ignore-config",
    "--no-playlist",
    "--newline",
    "--no-warnings",
    "--progress",
    "--progress-template",
    "download:BLANK_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
    "--print",
    "after_move:BLANK_OUT|%(filepath)s",
  ];

  if (options.mode === "mp3") {
    args.push(
      "-x",
      "--audio-format",
      "mp3",
      "--audio-quality",
      "0",
      "--embed-thumbnail",
      "--add-metadata",
      "--parse-metadata",
      "uploader:%(artist)s"
    );
  } else {
    args.push(
      "-f",
      buildVideoFormatArg(options.quality),
      "--merge-output-format",
      "mp4"
    );
  }

  args.push("-o", outputTemplate, "--", validated.url);

  let resolvedOutputPath: string | null = null;

  const res = await spawnArgs("yt-dlp", args, {
    jobId: options.jobId,
    signal: options.signal,
    timeoutMs: 30 * 60 * 1000,
    onStdoutLine: (line) => {
      if (line.startsWith("BLANK_PROG|")) {
        const [, pctRaw, speedRaw, etaRaw] = line.split("|");
        const pct = Number.parseFloat((pctRaw ?? "").replace("%", "").trim());
        const speed = speedRaw?.trim() && speedRaw.trim() !== "NA" ? speedRaw.trim() : null;
        const eta = etaRaw?.trim() && etaRaw.trim() !== "NA" ? etaRaw.trim() : null;
        if (Number.isFinite(pct)) {
          options.onProgress?.({
            progress: Math.min(99, Math.max(0, Math.round(pct))),
            speed,
            eta,
          });
        }
      } else if (line.startsWith("BLANK_OUT|")) {
        resolvedOutputPath = line.slice("BLANK_OUT|".length).trim();
      }
    },
  });

  if (res.cancelled) {
    await cleanupPartialFiles(saveFolder, baseName);
    throw new Error("Cancelled");
  }
  if (res.spawnError) {
    await cleanupPartialFiles(saveFolder, baseName);
    throw new Error("yt-dlp binary not found on PATH");
  }
  if (res.code !== 0) {
    await cleanupPartialFiles(saveFolder, baseName);
    const classified = classifyYtDlpError(res.stderr || res.stdout);
    const err = new Error(classified.message) as Error & {
      errorKind?: DownloadErrorKind;
    };
    err.errorKind = classified.kind;
    throw err;
  }

  if (!resolvedOutputPath) {
    // Fallback lookup by baseName in saveFolder
    const entries = await fs.readdir(saveFolder).catch(() => []);
    const match = entries.find(
      (e) =>
        e.toLowerCase().startsWith(baseName.toLowerCase() + ".") &&
        !e.endsWith(".part") &&
        !e.endsWith(".ytdl")
    );
    if (match) {
      resolvedOutputPath = path.join(saveFolder, match);
    }
  }

  if (!resolvedOutputPath) {
    throw new Error("Download finished but output file could not be located");
  }

  return {
    outputPath: resolvedOutputPath,
    outputName: path.basename(resolvedOutputPath),
  };
}

export async function revealInFolder(filePath: string): Promise<void> {
  const resolved = path.resolve(filePath);
  await fs.stat(resolved);

  if (process.platform === "win32") {
    await spawnArgs("explorer.exe", [`/select,${resolved}`], {
      timeoutMs: 4000,
    });
    return;
  }
  if (process.platform === "darwin") {
    await spawnArgs("open", ["-R", resolved], { timeoutMs: 4000 });
    return;
  }
  await spawnArgs("xdg-open", [path.dirname(resolved)], { timeoutMs: 4000 });
}

export async function pickSaveFolderDialog(
  initialFolder?: string
): Promise<string | null> {
  const startDir = resolveSaveFolder(initialFolder);
  if (process.platform === "win32") {
    const escaped = startDir.replace(/'/g, "''");
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
      `$d.SelectedPath = '${escaped}';`,
      "$d.Description = 'Choose download folder for Blank';",
      "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }",
    ].join(" ");
    const res = await spawnArgs(
      "powershell.exe",
      ["-NoProfile", "-STA", "-Command", script],
      { timeoutMs: 60000 }
    );
    const chosen = res.stdout.trim();
    return chosen || null;
  }
  if (process.platform === "darwin") {
    const res = await spawnArgs(
      "osascript",
      ["-e", 'POSIX path of (choose folder with prompt "Choose download folder for Blank")'],
      { timeoutMs: 60000 }
    );
    const chosen = res.stdout.trim();
    return chosen || null;
  }
  return null;
}

export async function updateYtDlp(): Promise<{ ok: boolean; message: string }> {
  const res = await spawnArgs("yt-dlp", ["--ignore-config", "-U"], {
    timeoutMs: 60000,
  });
  if (res.code === 0) {
    return {
      ok: true,
      message: (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? "yt-dlp updated",
    };
  }
  if (process.platform === "win32") {
    const wg = await spawnArgs(
      "winget",
      [
        "upgrade",
        "--id",
        "yt-dlp.yt-dlp",
        "--exact",
        "--accept-source-agreements",
        "--accept-package-agreements",
      ],
      { timeoutMs: 90000 }
    );
    if (wg.code === 0) {
      return { ok: true, message: "yt-dlp updated via winget" };
    }
  }
  return {
    ok: false,
    message: (res.stderr || res.stdout).trim() || "Failed to update yt-dlp",
  };
}
