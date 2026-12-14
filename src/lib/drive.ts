import {
  getFormatForFilename,
  SUPPORTED_FORMATS,
  type SupportedExtension,
} from "./formats";

export interface ParsedDriveUrl {
  type: "folder" | "file";
  id: string;
  resourceKey?: string;
}

export interface DriveListItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  kind: "image" | "video";
  ext: SupportedExtension;
  resourceKey?: string;
}

export interface DriveListResult {
  folderId: string;
  folderName: string;
  photos: number;
  videos: number;
  skipped: number;
  items: DriveListItem[];
}

const DRIVE_HOSTS = new Set(["drive.google.com", "docs.google.com"]);
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,}$/;

export function isValidDriveId(id: string): boolean {
  return DRIVE_ID_RE.test(id);
}

export function parseDriveUrl(raw: string): ParsedDriveUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!DRIVE_HOSTS.has(url.hostname.toLowerCase())) return null;

  const resourceKey =
    url.searchParams.get("resourcekey") ??
    url.searchParams.get("resourceKey") ??
    undefined;

  const pathname = url.pathname;

  // Folder path patterns: /drive/folders/ID or /drive/u/N/folders/ID
  const folderMatch = pathname.match(
    /^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,})(?:\/.*)?$/
  );
  if (folderMatch && folderMatch[1] && isValidDriveId(folderMatch[1])) {
    return {
      type: "folder",
      id: folderMatch[1],
      ...(resourceKey ? { resourceKey } : {}),
    };
  }

  // /folderview?id=ID
  if (pathname === "/folderview") {
    const id = url.searchParams.get("id") ?? "";
    if (isValidDriveId(id)) {
      return {
        type: "folder",
        id,
        ...(resourceKey ? { resourceKey } : {}),
      };
    }
  }

  // File path pattern: /file/d/ID/...
  const fileMatch = pathname.match(
    /^\/file\/d\/([A-Za-z0-9_-]{10,})(?:\/.*)?$/
  );
  if (fileMatch && fileMatch[1] && isValidDriveId(fileMatch[1])) {
    return {
      type: "file",
      id: fileMatch[1],
      ...(resourceKey ? { resourceKey } : {}),
    };
  }

  // /open?id=ID or /uc?id=ID
  if (pathname === "/open" || pathname === "/uc") {
    const id = url.searchParams.get("id") ?? "";
    if (isValidDriveId(id)) {
      return {
        type: "file",
        id,
        ...(resourceKey ? { resourceKey } : {}),
      };
    }
  }

  return null;
}

export function classifyDriveEntry(entry: {
  name: string;
  mimeType: string;
}): { kind: "photo" | "video"; ext: SupportedExtension } | null {
  const mime = (entry.mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

  if (mime.startsWith("application/vnd.google-apps.")) {
    return null;
  }
  if (mime.startsWith("audio/")) {
    return null;
  }

  if (mime) {
    const byMime = SUPPORTED_FORMATS.find((f) => f.mimeTypes.includes(mime));
    if (byMime) {
      if (byMime.kind === "image") return { kind: "photo", ext: byMime.ext };
      if (byMime.kind === "video") return { kind: "video", ext: byMime.ext };
      return null;
    }
  }

  // Fallback by filename extension (e.g. application/octet-stream for HEIC/MKV)
  const byExt = getFormatForFilename(entry.name);
  if (!byExt) return null;
  if (byExt.kind === "image") return { kind: "photo", ext: byExt.ext };
  if (byExt.kind === "video") return { kind: "video", ext: byExt.ext };
  return null;
}

const UNKNOWN_ITEM_BYTES = 100 * 1024 * 1024; // 100 MB

export function planWaves(
  items: readonly DriveListItem[],
  limits: { maxFiles: number; maxBytes: number } = {
    maxFiles: 8,
    maxBytes: 1.5 * 1024 ** 3,
  }
): DriveListItem[][] {
  if (items.length === 0) return [];

  const waves: DriveListItem[][] = [];
  let current: DriveListItem[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes =
      item.sizeBytes !== null && item.sizeBytes > 0
        ? item.sizeBytes
        : UNKNOWN_ITEM_BYTES;

    const hitsFileLimit = current.length >= limits.maxFiles;
    const hitsByteLimit =
      current.length > 0 && currentBytes + itemBytes > limits.maxBytes;

    if (hitsFileLimit || hitsByteLimit) {
      waves.push(current);
      current = [];
      currentBytes = 0;
    }

    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    waves.push(current);
  }

  return waves;
}
