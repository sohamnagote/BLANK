import type { MediaKind } from "@/lib/formats";
import type { LeakCategory, LeakedField, PreservedInfo, ProvenanceInfo } from "@/lib/types";
import { isBinaryAvailable } from "./binaries";
import { spawnArgs } from "./exec";
import { detectProvenance } from "./provenance";

export interface FfprobeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  disposition?: {
    attached_pic?: number;
  };
  tags?: Record<string, string>;
  side_data_list?: Array<{
    side_data_type?: string;
    rotation?: number;
  }>;
}

export interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    tags?: Record<string, string>;
  };
}

export interface ScanResult {
  leaks: LeakedField[];
  provenance: ProvenanceInfo;
  preserved: PreservedInfo;
  durationSeconds?: number;
  ffprobe?: FfprobeOutput;
}

const STRUCTURAL_KEYS = new Set([
  "sourcefile",
  "directory",
  "filename",
  "filesize",
  "filemodifydate",
  "fileaccessdate",
  "filecreatedate",
  "filepermissions",
  "filetype",
  "filetypeextension",
  "mimetype",
  "exifbyteorder",
  "imagewidth",
  "imageheight",
  "encodingprocess",
  "bitspersample",
  "colorcomponents",
  "ycbcrsubsampling",
  "imagesize",
  "megapixels",
  "bitdepth",
  "colortype",
  "compression",
  "filter",
  "interlace",
  "icc_profile",
  "iccprofilename",
  "profiledescription",
  "orientation",
  "major_brand",
  "minor_version",
  "compatible_brands",
  "language",
]);

const STRUCTURAL_HANDLER_VALUES = new Set([
  "videohandler",
  "soundhandler",
  "subtitlehandler",
  "core media video",
  "core media audio",
]);

const CATEGORY_META: Record<LeakCategory, { label: string }> = {
  gps: { label: "GPS" },
  device: { label: "Device" },
  serial: { label: "Serial" },
  author: { label: "Author" },
  timestamps: { label: "Timestamp" },
  software: { label: "Software" },
  comments: { label: "Comment" },
  thumbnail: { label: "Thumbnail" },
  provenance: { label: "Provenance" },
};

function classifyTagKey(rawKey: string): LeakCategory | null {
  const key = rawKey.toLowerCase();
  const bare = key.includes(":") ? key.slice(key.lastIndexOf(":") + 1) : key;

  if (STRUCTURAL_KEYS.has(bare)) return null;

  if (
    bare.includes("gps") ||
    bare === "location" ||
    bare === "location-eng" ||
    bare.includes("quicktime.location") ||
    bare.includes("latitude") ||
    bare.includes("longitude")
  ) {
    return "gps";
  }

  if (
    bare.includes("serial") ||
    bare === "imageuniqueid" ||
    bare === "lensid" ||
    bare === "internalserialnumber"
  ) {
    return "serial";
  }

  if (
    bare === "make" ||
    bare === "model" ||
    bare === "lensmodel" ||
    bare === "lensmake" ||
    bare === "cameramodelname" ||
    bare.includes("quicktime.make") ||
    bare.includes("quicktime.model") ||
    bare.includes("devicemodel")
  ) {
    return "device";
  }

  if (
    bare === "artist" ||
    bare === "author" ||
    bare === "creator" ||
    bare === "by-line" ||
    bare === "copyright" ||
    bare === "ownername" ||
    bare === "album_artist" ||
    bare === "composer" ||
    bare === "performer" ||
    bare === "writer" ||
    bare.includes("quicktime.author")
  ) {
    return "author";
  }

  if (
    bare.includes("date") ||
    bare.includes("time") ||
    bare === "year" ||
    bare === "creation_time"
  ) {
    return "timestamps";
  }

  if (
    bare === "software" ||
    bare === "creatortool" ||
    bare === "encoder" ||
    bare === "writing_application" ||
    bare === "writing_library" ||
    bare === "processingsoftware" ||
    bare.includes("softwareagent") ||
    bare === "handler_name"
  ) {
    return "software";
  }

  if (
    bare.includes("comment") ||
    bare.includes("description") ||
    bare.includes("caption") ||
    bare === "title" ||
    bare === "synopsis" ||
    bare === "keywords" ||
    bare === "subject" ||
    bare === "album"
  ) {
    return "comments";
  }

  if (
    bare.includes("thumbnail") ||
    bare === "previewimage" ||
    bare === "jpgfromraw"
  ) {
    return "thumbnail";
  }

  return null;
}

function formatLeakValue(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("(Binary data")) {
      return "embedded binary";
    }
    return trimmed.length > 72 ? `${trimmed.slice(0, 69)}...` : trimmed;
  }
  if (Array.isArray(val)) {
    return formatLeakValue(val.join(", "));
  }
  return String(val);
}

function addLeak(
  map: Map<string, LeakedField>,
  category: LeakCategory,
  key: string,
  value: string
) {
  if (!value) return;
  const dedupKey = `${category}:${key.toLowerCase()}`;
  if (map.has(dedupKey)) return;
  map.set(dedupKey, {
    id: `${category}-${map.size + 1}`,
    category,
    label: CATEGORY_META[category].label,
    key,
    value,
  });
}

async function runExiftoolJson(
  filePath: string,
  signal?: AbortSignal
): Promise<Record<string, unknown> | null> {
  const res = await spawnArgs("exiftool", ["-j", "-G1", "-a", "-s", filePath], {
    signal,
    timeoutMs: 15000,
  });
  if (res.spawnError) {
    throw new Error("exiftool binary not found on PATH");
  }
  if (res.code !== 0 || !res.stdout.trim()) {
    return null;
  }
  const arr = JSON.parse(res.stdout) as Array<Record<string, unknown>>;
  return arr[0] ?? null;
}

async function runFfprobeJson(
  filePath: string,
  signal?: AbortSignal
): Promise<FfprobeOutput> {
  const res = await spawnArgs(
    "ffprobe",
    [
      "-v",
      "quiet",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      "-show_chapters",
      filePath,
    ],
    { signal, timeoutMs: 15000 }
  );
  if (res.spawnError) {
    throw new Error("ffprobe binary not found on PATH");
  }
  if (res.code !== 0 || !res.stdout.trim()) {
    throw new Error(res.stderr.trim() || "ffprobe failed to inspect media");
  }
  return JSON.parse(res.stdout) as FfprobeOutput;
}

export async function scanMediaFile(
  filePath: string,
  kind: MediaKind,
  signal?: AbortSignal
): Promise<ScanResult> {
  const leaksMap = new Map<string, LeakedField>();
  const preserved: PreservedInfo = {};

  if (kind === "image") {
    const hasExiftool = await isBinaryAvailable("exiftool");
    let exifTags: Record<string, unknown> | undefined;

    if (hasExiftool) {
      exifTags = (await runExiftoolJson(filePath, signal)) ?? undefined;
    }

    const provenance = await detectProvenance(filePath, {
      exifTags,
      signal,
    });

    if (provenance.isProtected) {
      addLeak(
        leaksMap,
        "provenance",
        provenance.mechanism === "c2pa" ? "C2PA" : "DigitalSourceType",
        provenance.mechanism === "c2pa"
          ? "C2PA Content Credentials"
          : provenance.detail ?? "AI DigitalSourceType"
      );
    }

    if (!hasExiftool) {
      throw new Error(
        "exiftool is required to scan and clean images. Install it and restart."
      );
    }

    if (exifTags) {
      for (const [fullKey, rawVal] of Object.entries(exifTags)) {
        const bare = fullKey.includes(":")
          ? fullKey.slice(fullKey.lastIndexOf(":") + 1)
          : fullKey;
        const bareLower = bare.toLowerCase();

        if (bareLower === "iccprofilename" || bareLower === "profiledescription") {
          preserved.iccProfile = formatLeakValue(rawVal);
          continue;
        }
        if (bareLower === "icc_profile" && !preserved.iccProfile) {
          preserved.iccProfile = "present";
          continue;
        }
        if (bareLower === "orientation") {
          preserved.orientation = formatLeakValue(rawVal);
          continue;
        }

        const cat = classifyTagKey(fullKey);
        if (cat) {
          addLeak(leaksMap, cat, bare, formatLeakValue(rawVal));
        }
      }
    }

    return {
      leaks: Array.from(leaksMap.values()),
      provenance: { isProtected: false, mechanism: null, reason: null },
      preserved,
    };
  }

  // Video / Audio via ffprobe
  const ffprobe = await runFfprobeJson(filePath, signal);
  const allFfprobeTags: Record<string, string> = {};

  const formatTags = ffprobe.format?.tags ?? {};
  for (const [k, v] of Object.entries(formatTags)) {
    allFfprobeTags[k] = v;
    const cat = classifyTagKey(k);
    if (cat) {
      addLeak(leaksMap, cat, k, formatLeakValue(v));
    }
  }

  let audioTracks = 0;
  let subtitleTracks = 0;
  let rotation: string | undefined;

  for (const stream of ffprobe.streams ?? []) {
    if (stream.disposition?.attached_pic === 1) {
      addLeak(
        leaksMap,
        "thumbnail",
        "attached_pic",
        stream.codec_name ? `${stream.codec_name} cover art` : "embedded cover"
      );
      continue;
    }

    if (stream.codec_type === "audio") audioTracks += 1;
    if (stream.codec_type === "subtitle") subtitleTracks += 1;

    for (const sd of stream.side_data_list ?? []) {
      if (
        sd.side_data_type === "Display Matrix" &&
        typeof sd.rotation === "number"
      ) {
        rotation = `${sd.rotation} deg`;
      }
    }

    for (const [k, v] of Object.entries(stream.tags ?? {})) {
      allFfprobeTags[k] = v;
      if (k.toLowerCase() === "rotate" && !rotation) {
        rotation = `${v} deg`;
        continue;
      }
      if (
        k.toLowerCase() === "handler_name" &&
        STRUCTURAL_HANDLER_VALUES.has(v.toLowerCase())
      ) {
        continue;
      }
      const cat = classifyTagKey(k);
      if (cat) {
        addLeak(leaksMap, cat, k, formatLeakValue(v));
      }
    }
  }

  if (kind === "video") {
    preserved.audioTracks = audioTracks;
    preserved.subtitleTracks = subtitleTracks;
    if (rotation) preserved.rotation = rotation;
  } else {
    preserved.audioTracks = audioTracks;
  }

  const provenance = await detectProvenance(filePath, {
    ffprobeTags: allFfprobeTags,
    signal,
  });

  if (provenance.isProtected) {
    addLeak(
      leaksMap,
      "provenance",
      provenance.mechanism === "c2pa" ? "C2PA" : "DigitalSourceType",
      provenance.mechanism === "c2pa"
        ? "C2PA Content Credentials"
        : provenance.detail ?? "AI DigitalSourceType"
    );
  }

  const parsedDuration = ffprobe.format?.duration
    ? Number.parseFloat(ffprobe.format.duration)
    : undefined;

  return {
    leaks: Array.from(leaksMap.values()),
    provenance: { isProtected: false, mechanism: null, reason: null },
    preserved,
    durationSeconds:
      parsedDuration !== undefined && Number.isFinite(parsedDuration) && parsedDuration > 0
        ? parsedDuration
        : undefined,
    ffprobe,
  };
}
