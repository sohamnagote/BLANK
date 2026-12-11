import fs from "node:fs/promises";
import type { MediaKind } from "@/lib/formats";
import type { LeakedField, PreservedInfo, ProvenanceInfo } from "@/lib/types";
import { spawnArgs } from "./exec";
import { scanMediaFile, type FfprobeOutput } from "./scanner";

export interface CleanResult {
  protected: boolean;
  provenance: ProvenanceInfo;
  beforeLeaks: LeakedField[];
  afterLeaks: LeakedField[];
  preserved: PreservedInfo;
  outputSizeBytes: number;
}

export interface CleanOptions {
  inputPath: string;
  outputPath: string;
  kind: MediaKind;
  jobId: string;
  signal?: AbortSignal;
  onProgress?: (pct: number) => void;
}

function buildFfmpegArgs(
  inputPath: string,
  outputPath: string,
  ffprobe: FfprobeOutput | undefined
): string[] {
  const streams = ffprobe?.streams ?? [];
  const inputPreArgs: string[] = [];
  const mapArgs: string[] = [];
  let hasVideo = false;
  let hasAudio = false;
  let videoOutIdx = 0;

  for (const stream of streams) {
    if (stream.disposition?.attached_pic === 1) {
      // Drop embedded thumbnail / cover art streams.
      continue;
    }

    if (
      stream.codec_type === "video" ||
      stream.codec_type === "audio" ||
      stream.codec_type === "subtitle"
    ) {
      mapArgs.push("-map", `0:${stream.index}`);
      if (stream.codec_type === "video") {
        hasVideo = true;
        const hasMatrix = (stream.side_data_list ?? []).some(
          (sd) => sd.side_data_type === "Display Matrix"
        );
        const tagRotate = stream.tags?.rotate;
        if (!hasMatrix && tagRotate && /^-?\d+(?:\.\d+)?$/.test(tagRotate)) {
          inputPreArgs.push(`-display_rotation:v:${videoOutIdx}`, tagRotate);
        }
        videoOutIdx += 1;
      }
      if (stream.codec_type === "audio") {
        hasAudio = true;
      }
    }
  }

  if (mapArgs.length === 0) {
    mapArgs.push("-map", "0:v?", "-map", "0:a?", "-map", "0:s?");
  }

  const bitexactFlags = ["-fflags", "+bitexact"];
  if (hasVideo) {
    bitexactFlags.push("-flags:v", "+bitexact");
  }
  if (hasAudio) {
    bitexactFlags.push("-flags:a", "+bitexact");
  }

  return [
    "-y",
    ...inputPreArgs,
    "-i",
    inputPath,
    ...mapArgs,
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-c",
    "copy",
    ...bitexactFlags,
    "-progress",
    "pipe:1",
    "-nostats",
    outputPath,
  ];
}

export async function cleanMediaFile(options: CleanOptions): Promise<CleanResult> {
  const { inputPath, outputPath, kind, jobId, signal, onProgress } = options;

  onProgress?.(5);
  const preScan = await scanMediaFile(inputPath, kind, signal);

  if (preScan.provenance.isProtected) {
    return {
      protected: true,
      provenance: preScan.provenance,
      beforeLeaks: preScan.leaks,
      afterLeaks: preScan.leaks,
      preserved: preScan.preserved,
      outputSizeBytes: 0,
    };
  }

  await fs.rm(outputPath, { force: true }).catch(() => {});

  if (kind === "image") {
    onProgress?.(25);
    const exifArgs = [
      "-all=",
      "-tagsFromFile",
      "@",
      "-ICC_Profile",
      "-Orientation",
      "-o",
      outputPath,
      inputPath,
    ];
    const res = await spawnArgs("exiftool", exifArgs, {
      jobId,
      signal,
      timeoutMs: 60000,
    });
    if (res.cancelled) {
      await fs.rm(outputPath, { force: true }).catch(() => {});
      throw new Error("Cancelled");
    }
    if (res.spawnError) {
      throw new Error("exiftool binary not found on PATH");
    }
    if (res.code !== 0) {
      await fs.rm(outputPath, { force: true }).catch(() => {});
      throw new Error(res.stderr.trim() || "exiftool failed to clean image");
    }
    onProgress?.(85);
  } else {
    onProgress?.(15);
    const ffmpegArgs = buildFfmpegArgs(inputPath, outputPath, preScan.ffprobe);
    const durationUs = preScan.durationSeconds
      ? preScan.durationSeconds * 1_000_000
      : null;

    const res = await spawnArgs("ffmpeg", ffmpegArgs, {
      jobId,
      signal,
      timeoutMs: 10 * 60 * 1000,
      onStdoutLine: (line) => {
        if (!durationUs || !onProgress) return;
        if (line.startsWith("out_time_us=")) {
          const val = Number.parseInt(line.slice("out_time_us=".length), 10);
          if (Number.isFinite(val) && val >= 0) {
            const pct = Math.min(90, Math.max(15, Math.round(15 + (val / durationUs) * 75)));
            onProgress(pct);
          }
        }
      },
    });

    if (res.cancelled) {
      await fs.rm(outputPath, { force: true }).catch(() => {});
      throw new Error("Cancelled");
    }
    if (res.spawnError) {
      throw new Error("ffmpeg binary not found on PATH");
    }
    if (res.code !== 0) {
      await fs.rm(outputPath, { force: true }).catch(() => {});
      throw new Error(res.stderr.trim() || "ffmpeg failed to clean media");
    }
    onProgress?.(92);
  }

  // Re-scan output and verify invariants
  const postScan = await scanMediaFile(outputPath, kind, signal);

  if (kind === "video") {
    const preRot = preScan.preserved.rotation;
    const postRot = postScan.preserved.rotation;
    if (preRot && preRot !== postRot) {
      await fs.rm(outputPath, { force: true }).catch(() => {});
      throw new Error(
        `Verification failed: video rotation changed (${preRot} -> ${postRot ?? "none"})`
      );
    }
    if ((postScan.preserved.audioTracks ?? 0) < (preScan.preserved.audioTracks ?? 0)) {
      await fs.rm(outputPath, { force: true }).catch(() => {});
      throw new Error("Verification failed: audio track count decreased");
    }
    if (
      (postScan.preserved.subtitleTracks ?? 0) <
      (preScan.preserved.subtitleTracks ?? 0)
    ) {
      await fs.rm(outputPath, { force: true }).catch(() => {});
      throw new Error("Verification failed: subtitle track count decreased");
    }
  }

  const outStat = await fs.stat(outputPath);
  onProgress?.(100);

  return {
    protected: false,
    provenance: preScan.provenance,
    beforeLeaks: preScan.leaks,
    afterLeaks: postScan.leaks,
    preserved: postScan.preserved,
    outputSizeBytes: outStat.size,
  };
}
