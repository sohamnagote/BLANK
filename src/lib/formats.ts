export type SupportedExtension =
  | "jpg"
  | "png"
  | "webp"
  | "heic"
  | "mp4"
  | "mov"
  | "mkv"
  | "mp3"
  | "m4a"
  | "wav";

export type MediaKind = "image" | "video" | "audio";

export interface FormatSpec {
  ext: SupportedExtension;
  label: string;
  kind: MediaKind;
  mimeTypes: readonly string[];
}

export const SUPPORTED_FORMATS: readonly FormatSpec[] = [
  { ext: "jpg", label: "JPG", kind: "image", mimeTypes: ["image/jpeg"] },
  { ext: "png", label: "PNG", kind: "image", mimeTypes: ["image/png"] },
  { ext: "webp", label: "WEBP", kind: "image", mimeTypes: ["image/webp"] },
  { ext: "heic", label: "HEIC", kind: "image", mimeTypes: ["image/heic", "image/heif"] },
  { ext: "mp4", label: "MP4", kind: "video", mimeTypes: ["video/mp4"] },
  { ext: "mov", label: "MOV", kind: "video", mimeTypes: ["video/quicktime"] },
  { ext: "mkv", label: "MKV", kind: "video", mimeTypes: ["video/x-matroska"] },
  { ext: "mp3", label: "MP3", kind: "audio", mimeTypes: ["audio/mpeg"] },
  { ext: "m4a", label: "M4A", kind: "audio", mimeTypes: ["audio/mp4", "audio/x-m4a"] },
  { ext: "wav", label: "WAV", kind: "audio", mimeTypes: ["audio/wav", "audio/x-wav"] },
] as const;

export const ACCEPT_ATTRIBUTE = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".heic",
  ".mp4",
  ".mov",
  ".mkv",
  ".mp3",
  ".m4a",
  ".wav",
].join(",");

export function getFormatForFilename(filename: string): FormatSpec | null {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return null;
  const rawExt = filename.slice(dot + 1).toLowerCase();
  const normalized = rawExt === "jpeg" ? "jpg" : rawExt;
  return SUPPORTED_FORMATS.find((f) => f.ext === normalized) ?? null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}
