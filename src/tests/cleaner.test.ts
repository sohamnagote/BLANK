import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as binariesModule from "@/lib/server/binaries";
import { cleanMediaFile } from "@/lib/server/cleaner";
import * as execModule from "@/lib/server/exec";
import { detectProvenance } from "@/lib/server/provenance";
import { scanMediaFile } from "@/lib/server/scanner";
import {
  buildCleanOutputName,
  sanitizeFilename,
  validateLocalRequestHeaders,
} from "@/lib/server/security";

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
  "hex"
);

// Minimal valid JPEG SOI + EOI
const TINY_JPG = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");

describe("Blank security & filename guards", () => {
  it("accepts 127.0.0.1 Host and Origin, rejects foreign Host or Origin", () => {
    const okHeaders = new Headers({
      host: "127.0.0.1:3737",
      origin: "http://127.0.0.1:3737",
    });
    expect(validateLocalRequestHeaders(okHeaders).ok).toBe(true);

    const foreignHost = new Headers({ host: "evil.example:3737" });
    expect(validateLocalRequestHeaders(foreignHost).ok).toBe(false);

    const foreignOrigin = new Headers({
      host: "127.0.0.1:3737",
      origin: "https://attacker.example",
    });
    expect(validateLocalRequestHeaders(foreignOrigin).ok).toBe(false);

    const crossSite = new Headers({
      host: "127.0.0.1:3737",
      "sec-fetch-site": "cross-site",
    });
    expect(validateLocalRequestHeaders(crossSite).ok).toBe(false);
  });

  it("sanitizes path traversal and appends _clean suffix", () => {
    expect(sanitizeFilename("../../secret/photo.jpg")).toBe("photo.jpg");
    expect(buildCleanOutputName("vacation.heic")).toBe("vacation_clean.heic");
  });
});

describe("Blank provenance protection (C2PA & IPTC DigitalSourceType)", () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "blank-prov-test-"));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("detects and removes C2PA Content Credentials while leaving original untouched", async () => {
    const c2paFile = path.join(tmpDir, "signed_c2pa.jpg");
    const outFile = path.join(tmpDir, "signed_c2pa_clean.jpg");

    // Generate a real JPEG via ffmpeg, then insert a valid JPEG APP11 (0xFF 0xEB) C2PA JUMBF segment
    const gen = await execModule.spawnArgs("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0xE09132:s=32x32:d=0.1",
      "-frames:v",
      "1",
      c2paFile,
    ]);
    expect(gen.code).toBe(0);

    const rawJpg = await fs.readFile(c2paFile);
    const jumbPayload = Buffer.concat([
      Buffer.from("jumb", "ascii"),
      Buffer.from("c2pa", "ascii"),
      Buffer.from("d8fec3d61b0e483c92975828877ec481", "hex"),
    ]);
    const app11Len = Buffer.alloc(2);
    app11Len.writeUInt16BE(jumbPayload.length + 2, 0);
    const app11Segment = Buffer.concat([Buffer.from([0xff, 0xeb]), app11Len, jumbPayload]);
    await fs.writeFile(
      c2paFile,
      Buffer.concat([rawJpg.subarray(0, 2), app11Segment, rawJpg.subarray(2)])
    );
    const beforeHash = sha256(await fs.readFile(c2paFile));

    const result = await cleanMediaFile({
      inputPath: c2paFile,
      outputPath: outFile,
      kind: "image",
      jobId: "00000000-0000-4000-8000-000000000001",
    });

    expect(result.protected).toBe(false);
    expect(result.beforeLeaks.some((l) => l.category === "provenance")).toBe(true);
    expect(result.afterLeaks.some((l) => l.category === "provenance")).toBe(false);
    expect(sha256(await fs.readFile(c2paFile))).toBe(beforeHash);
    expect((await fs.stat(outFile)).size).toBeGreaterThan(0);
  });

  it("detects c2patool JSON active_manifest and refuses processing", async () => {
    const sampleFile = path.join(tmpDir, "manifest.png");
    await fs.writeFile(sampleFile, TINY_PNG);

    const spy = vi
      .spyOn(execModule, "spawnArgs")
      .mockImplementation(async (cmd) => {
        if (cmd === "c2patool") {
          return {
            code: 0,
            stdout: JSON.stringify({
              active_manifest: "urn:uuid:1234",
              manifests: { "urn:uuid:1234": { title: "Signed" } },
            }),
            stderr: "",
            cancelled: false,
          };
        }
        return { code: 1, stdout: "", stderr: "", cancelled: false };
      });

    try {
      const prov = await detectProvenance(sampleFile);
      expect(prov.isProtected).toBe(true);
      expect(prov.mechanism).toBe("c2pa");
      expect(prov.detail).toBe("urn:uuid:1234");
    } finally {
      spy.mockRestore();
    }
  });

  it("detects and removes IPTC DigitalSourceType AI-generated tags", async () => {
    const aiFile = path.join(tmpDir, "ai_generated.jpg");
    const outFile = path.join(tmpDir, "ai_generated_clean.jpg");

    const gen = await execModule.spawnArgs("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0xE09132:s=32x32:d=0.1",
      "-frames:v",
      "1",
      aiFile,
    ]);
    expect(gen.code).toBe(0);

    const tag = await execModule.spawnArgs("exiftool", [
      "-overwrite_original",
      "-XMP-iptcExt:DigitalSourceType=http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
      aiFile,
    ]);
    expect(tag.code).toBe(0);
    const beforeHash = sha256(await fs.readFile(aiFile));

    const result = await cleanMediaFile({
      inputPath: aiFile,
      outputPath: outFile,
      kind: "image",
      jobId: "00000000-0000-4000-8000-000000000002",
    });

    expect(result.protected).toBe(false);
    expect(result.beforeLeaks.some((l) => l.category === "provenance")).toBe(true);
    expect(result.afterLeaks.some((l) => l.category === "provenance")).toBe(false);
    expect(sha256(await fs.readFile(aiFile))).toBe(beforeHash);
    expect((await fs.stat(outFile)).size).toBeGreaterThan(0);
  });
});

describe("Blank video & audio cleaning (live ffmpeg + ffprobe)", async () => {
  const hasFfmpeg = await binariesModule.isBinaryAvailable("ffmpeg");
  const hasFfprobe = await binariesModule.isBinaryAvailable("ffprobe");

  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "blank-media-test-"));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it.skipIf(!hasFfmpeg || !hasFfprobe)(
    "strips fake GPS, author, comment, and timestamps from MP4 while preserving rotation, audio, and subtitles",
    async () => {
      const rawMp4 = path.join(tmpDir, "raw.mp4");
      const inputMp4 = path.join(tmpDir, "leaky_clip.mp4");
      const cleanMp4 = path.join(tmpDir, "leaky_clip_clean.mp4");
      const srtPath = path.join(tmpDir, "subs.srt");

      await fs.writeFile(
        srtPath,
        "1\n00:00:00,000 --> 00:00:00,800\nHello Blank\n",
        "utf8"
      );

      // 1. Encode short synthetic video + audio + subtitle
      const genRes = await execModule.spawnArgs("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=1:size=160x120",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1",
        "-i",
        srtPath,
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-c:s",
        "mov_text",
        rawMp4,
      ]);
      expect(genRes.code).toBe(0);

      // 2. Inject Display Matrix rotation (90 deg) + fake GPS + Author + Comment + Timestamp
      const tagRes = await execModule.spawnArgs("ffmpeg", [
        "-y",
        "-display_rotation:v:0",
        "90",
        "-i",
        rawMp4,
        "-map",
        "0",
        "-c",
        "copy",
        "-metadata",
        "location=+37.7749-122.4194/",
        "-metadata",
        "artist=Jane Doe",
        "-metadata",
        "comment=Internal camera roll",
        "-metadata",
        "creation_time=2026-12-01T12:34:56Z",
        inputMp4,
      ]);
      expect(tagRes.code).toBe(0);

      const originalHash = sha256(await fs.readFile(inputMp4));

      // Verify scanner sees the fake GPS and author tags before cleaning
      const preScan = await scanMediaFile(inputMp4, "video");
      expect(preScan.leaks.some((l) => l.category === "gps")).toBe(true);
      expect(preScan.leaks.some((l) => l.category === "author")).toBe(true);
      expect(preScan.leaks.some((l) => l.category === "comments")).toBe(true);
      expect(preScan.leaks.some((l) => l.category === "timestamps")).toBe(true);
      expect(preScan.preserved.rotation).toBe("90 deg");
      expect(preScan.preserved.audioTracks).toBe(1);
      expect(preScan.preserved.subtitleTracks).toBe(1);

      // Clean into leaky_clip_clean.mp4
      const result = await cleanMediaFile({
        inputPath: inputMp4,
        outputPath: cleanMp4,
        kind: "video",
        jobId: "00000000-0000-4000-8000-000000000003",
      });

      expect(result.protected).toBe(false);
      // Original file untouched
      expect(sha256(await fs.readFile(inputMp4))).toBe(originalHash);
      // Fake GPS, author, comments, timestamps are gone in re-scan
      expect(result.afterLeaks.some((l) => l.category === "gps")).toBe(false);
      expect(result.afterLeaks.some((l) => l.category === "author")).toBe(false);
      expect(result.afterLeaks.some((l) => l.category === "comments")).toBe(false);
      expect(result.afterLeaks.some((l) => l.category === "timestamps")).toBe(false);
      // Rotation, audio, and subtitle tracks survived
      expect(result.preserved.rotation).toBe("90 deg");
      expect(result.preserved.audioTracks).toBe(1);
      expect(result.preserved.subtitleTracks).toBe(1);
    }
  );

  it.skipIf(!hasFfmpeg || !hasFfprobe)(
    "strips author, comment, and embedded thumbnail cover art from M4A audio",
    async () => {
      const coverJpg = path.join(tmpDir, "cover.jpg");
      const inputM4a = path.join(tmpDir, "leaky_audio.m4a");
      const cleanM4a = path.join(tmpDir, "leaky_audio_clean.m4a");

      // Create small real JPEG cover image via ffmpeg
      const coverRes = await execModule.spawnArgs("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0xE09132:s=64x64:d=0.1",
        "-frames:v",
        "1",
        coverJpg,
      ]);
      expect(coverRes.code).toBe(0);

      const audioGen = await execModule.spawnArgs("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=520:duration=0.6",
        "-i",
        coverJpg,
        "-map",
        "0:a",
        "-map",
        "1:v",
        "-c:a",
        "aac",
        "-c:v",
        "mjpeg",
        "-disposition:v:0",
        "attached_pic",
        "-metadata",
        "artist=Hidden Voice",
        "-metadata",
        "comment=Recorded at home",
        inputM4a,
      ]);
      expect(audioGen.code).toBe(0);

      const preScan = await scanMediaFile(inputM4a, "audio");
      expect(preScan.leaks.some((l) => l.category === "author")).toBe(true);
      expect(preScan.leaks.some((l) => l.category === "thumbnail")).toBe(true);

      const result = await cleanMediaFile({
        inputPath: inputM4a,
        outputPath: cleanM4a,
        kind: "audio",
        jobId: "00000000-0000-4000-8000-000000000004",
      });

      expect(result.afterLeaks.some((l) => l.category === "author")).toBe(false);
      expect(result.afterLeaks.some((l) => l.category === "comments")).toBe(false);
      expect(result.afterLeaks.some((l) => l.category === "thumbnail")).toBe(false);
      expect(result.preserved.audioTracks).toBe(1);
    }
  );
});

describe("Blank image cleaning (exiftool argument & ICC/Orientation contract)", async () => {
  const hasExiftool = await binariesModule.isBinaryAvailable("exiftool");
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "blank-img-test-"));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it.skipIf(!hasExiftool)(
    "strips fake GPS & author tags from a real JPEG via live exiftool while preserving Orientation",
    async () => {
      const hasFfmpeg = await binariesModule.isBinaryAvailable("ffmpeg");
      if (!hasFfmpeg) return;

      const inputJpg = path.join(tmpDir, "live_photo.jpg");
      const cleanJpg = path.join(tmpDir, "live_photo_clean.jpg");

      const gen = await execModule.spawnArgs("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0xE09132:s=32x32:d=0.1",
        "-frames:v",
        "1",
        inputJpg,
      ]);
      expect(gen.code).toBe(0);

      const tag = await execModule.spawnArgs("exiftool", [
        "-overwrite_original",
        "-GPSLatitude=37.7749",
        "-GPSLatitudeRef=N",
        "-GPSLongitude=122.4194",
        "-GPSLongitudeRef=W",
        "-Artist=Live Test Author",
        "-Orientation#=6",
        inputJpg,
      ]);
      expect(tag.code).toBe(0);

      const originalHash = sha256(await fs.readFile(inputJpg));

      const result = await cleanMediaFile({
        inputPath: inputJpg,
        outputPath: cleanJpg,
        kind: "image",
        jobId: "00000000-0000-4000-8000-000000000006",
      });

      expect(result.protected).toBe(false);
      expect(sha256(await fs.readFile(inputJpg))).toBe(originalHash);
      expect(result.beforeLeaks.some((l) => l.category === "gps")).toBe(true);
      expect(result.beforeLeaks.some((l) => l.category === "author")).toBe(true);
      expect(result.afterLeaks).toEqual([]);
      expect(result.preserved.orientation).toBe("Rotate 90 CW");
    }
  );

  it("strips fake GPS & author tags while preserving ICC profile and Orientation via exiftool arg array", async () => {
    const inputImg = path.join(tmpDir, "photo.jpg");
    const outputImg = path.join(tmpDir, "photo_clean.jpg");
    await fs.writeFile(inputImg, TINY_JPG);

    const binSpy = vi
      .spyOn(binariesModule, "isBinaryAvailable")
      .mockImplementation(async (name) => name === "exiftool");

    let cleaned = false;
    const exifCalls: string[][] = [];

    const execSpy = vi
      .spyOn(execModule, "spawnArgs")
      .mockImplementation(async (cmd, args) => {
        if (cmd === "c2patool") {
          return { code: 1, stdout: "", stderr: "No claim found", cancelled: false };
        }
        if (cmd === "exiftool") {
          exifCalls.push([...args]);
          if (args.includes("-all=")) {
            cleaned = true;
            await fs.writeFile(outputImg, TINY_JPG);
            return {
              code: 0,
              stdout: "1 image files created",
              stderr: "",
              cancelled: false,
            };
          }
          const target = args[args.length - 1];
          const isPost = target === outputImg || cleaned;
          const record = isPost
            ? {
                SourceFile: target,
                "ICC_Profile:ProfileDescription": "Display P3",
                "EXIF:Orientation": 6,
              }
            : {
                SourceFile: target,
                "EXIF:GPSPosition": "37.7749 N, 122.4194 W",
                "EXIF:Artist": "Fake Author",
                "ICC_Profile:ProfileDescription": "Display P3",
                "EXIF:Orientation": 6,
              };
          return {
            code: 0,
            stdout: JSON.stringify([record]),
            stderr: "",
            cancelled: false,
          };
        }
        return { code: 1, stdout: "", stderr: "", cancelled: false };
      });

    try {
      const result = await cleanMediaFile({
        inputPath: inputImg,
        outputPath: outputImg,
        kind: "image",
        jobId: "00000000-0000-4000-8000-000000000005",
      });

      const cleanCall = exifCalls.find((c) => c.includes("-all="));
      expect(cleanCall).toEqual([
        "-m",
        "-all=",
        "-tagsFromFile",
        "@",
        "-ICC_Profile",
        "-Orientation",
        "-o",
        outputImg,
        inputImg,
      ]);
      expect(result.beforeLeaks.some((l) => l.category === "gps")).toBe(true);
      expect(result.beforeLeaks.some((l) => l.category === "author")).toBe(true);
      expect(result.afterLeaks).toEqual([]);
      expect(result.preserved.iccProfile).toBe("Display P3");
      expect(result.preserved.orientation).toBe("6");
    } finally {
      execSpy.mockRestore();
      binSpy.mockRestore();
    }
  });
});
