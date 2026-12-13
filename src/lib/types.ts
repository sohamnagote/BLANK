import type { MediaKind, SupportedExtension } from "./formats";

export type LeakCategory =
  | "gps"
  | "device"
  | "serial"
  | "author"
  | "timestamps"
  | "software"
  | "comments"
  | "thumbnail"
  | "provenance";

export interface LeakedField {
  id: string;
  category: LeakCategory;
  label: string;
  key: string;
  value: string;
  removed?: boolean;
}

export interface ProvenanceInfo {
  isProtected: boolean;
  mechanism: "c2pa" | "iptc-digital-source-type" | null;
  reason: string | null;
  detail?: string;
}

export interface PreservedInfo {
  iccProfile?: string;
  orientation?: string;
  rotation?: string;
  audioTracks?: number;
  subtitleTracks?: number;
}

export type FileJobStatus =
  | "scanning"
  | "ready"
  | "protected"
  | "queued"
  | "cleaning"
  | "cleaned"
  | "cancelled"
  | "error";

export interface BlankFileItem {
  id: string;
  jobId?: string;
  name: string;
  outputName: string;
  sizeBytes: number;
  outputSizeBytes?: number;
  ext: SupportedExtension;
  kind: MediaKind;
  status: FileJobStatus;
  progress: number;
  leaks: LeakedField[];
  afterLeaks: LeakedField[];
  provenance: ProvenanceInfo;
  preserved?: PreservedInfo;
  downloaded?: boolean;
  error?: string;
}

export type BlankMode = "clean" | "video" | "mp3";

export interface BinaryCheckResult {
  name: "ffmpeg" | "ffprobe" | "exiftool" | "c2patool" | "yt-dlp" | "deno";
  found: boolean;
  version: string | null;
  path: string | null;
  installHint: string;
}

export interface BlankSettings {
  autoDownload: boolean;
  zipBatches: boolean;
  randomFilename: boolean;
  saveFolder: string;
}

export type VideoQualityTier = "best" | "1080p" | "720p" | "480p";

export interface VideoQualityOption {
  tier: VideoQualityTier;
  label: string;
  height: number | null;
  sizeBytes: number | null;
}

export interface ProbePlaylistEntry {
  url: string;
  title: string;
  durationSeconds: number | null;
}

export interface MediaProbeResult {
  url: string;
  platform: string;
  isPlaylist: boolean;
  title: string;
  creator: string | null;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  qualities: VideoQualityOption[];
  playlistCount?: number;
  playlistEntries?: ProbePlaylistEntry[];
}

export type DownloadErrorKind =
  | "private"
  | "region"
  | "drm"
  | "outdated"
  | "unsupported"
  | "network"
  | "cancelled"
  | "unknown";

export type DownloadJobStatus =
  | "probing"
  | "ready"
  | "confirm-playlist"
  | "queued"
  | "downloading"
  | "completed"
  | "cancelled"
  | "error";

export interface DownloadJobItem {
  id: string;
  url: string;
  mode: "video" | "mp3";
  quality: VideoQualityTier;
  status: DownloadJobStatus;
  progress: number;
  speed: string | null;
  eta: string | null;
  probe?: MediaProbeResult;
  outputPath?: string;
  outputName?: string;
  error?: string;
  errorKind?: DownloadErrorKind;
}

export interface DownloadHistoryItem {
  id: string;
  url: string;
  title: string;
  creator: string | null;
  platform: string;
  mode: "video" | "mp3";
  quality: VideoQualityTier;
  outputPath: string;
  outputName: string;
  completedAt: number;
}
