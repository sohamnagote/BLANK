import dns from "node:dns/promises";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  allocateUniqueBaseName,
  classifyYtDlpError,
  cleanupPartialFiles,
  startMediaDownload,
} from "@/lib/server/downloader";
import * as execModule from "@/lib/server/exec";
import { sanitizeFilename } from "@/lib/server/security";
import {
  detectPlatformFromUrl,
  isPrivateOrReservedIp,
  validatePublicHttpUrl,
  validatePublicHttpUrlSync,
} from "@/lib/server/urlSafety";

describe("Downloader link validation & SSRF protection", () => {
  it("accepts public http/https links and detects platforms", () => {
    expect(validatePublicHttpUrlSync("https://www.youtube.com/watch?v=dQw4w9WgXcQ").ok).toBe(true);
    expect(validatePublicHttpUrlSync("https://x.com/user/status/123").ok).toBe(true);
    expect(detectPlatformFromUrl("https://youtu.be/abc")).toBe("YouTube");
    expect(detectPlatformFromUrl("https://www.instagram.com/reel/xyz/")).toBe("Instagram");
    expect(detectPlatformFromUrl("https://rumble.com/v123.html")).toBe("Rumble");
    expect(detectPlatformFromUrl("https://x.com/i/status/1")).toBe("X");
    expect(detectPlatformFromUrl("https://www.tiktok.com/@a/video/1")).toBe("TikTok");
    expect(detectPlatformFromUrl("https://www.facebook.com/watch/?v=1")).toBe("Facebook");
    expect(detectPlatformFromUrl("https://vimeo.com/12345")).toBe("Vimeo");
    expect(detectPlatformFromUrl("https://www.reddit.com/r/all/comments/1/")).toBe("Reddit");
  });

  it("blocks non-http/https schemes and embedded credentials", () => {
    expect(validatePublicHttpUrlSync("file:///C:/Windows/win.ini").ok).toBe(false);
    expect(validatePublicHttpUrlSync("ftp://example.com/file.mp4").ok).toBe(false);
    expect(validatePublicHttpUrlSync("javascript:alert(1)").ok).toBe(false);
    expect(validatePublicHttpUrlSync("https://user:pass@youtube.com/watch?v=1").ok).toBe(false);
  });

  it("blocks localhost and private/loopback/link-local IP ranges", () => {
    const blocked = [
      "http://localhost:3737/video",
      "http://127.0.0.1:8080/a",
      "http://10.0.0.5/a",
      "http://172.16.0.1/a",
      "http://192.168.1.50/a",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]:3000/a",
      "http://[::ffff:127.0.0.1]/a",
    ];
    for (const url of blocked) {
      expect(validatePublicHttpUrlSync(url).ok).toBe(false);
    }
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
  });

  it("blocks hostnames that resolve via DNS to private IPs", async () => {
    const spy = vi
      .spyOn(dns, "lookup")
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as never);
    try {
      const res = await validatePublicHttpUrl("https://rebind.example/video");
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/private|loopback/i);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Downloader filename sanitizing & collision handling", () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "blank-dl-names-"));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("strips path traversal and unsafe characters", () => {
    expect(sanitizeFilename("../../evil:name*?.mp4")).toBe("evil_name__.mp4");
    expect(sanitizeFilename("C:\\Windows\\System32\\cmd.exe")).toBe("cmd.exe");
  });

  it("allocates non-colliding filenames when output or .part already exists", async () => {
    await fs.writeFile(path.join(tmpDir, "Track.mp3"), "existing");
    await fs.writeFile(path.join(tmpDir, "Track (1).part"), "partial");

    const allocated = await allocateUniqueBaseName(tmpDir, "Track", "mp3");
    expect(allocated).toBe("Track (2)");
  });
});

describe("Downloader MP3 output, error classification, cancel & cleanup", () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "blank-dl-run-"));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("invokes yt-dlp with --ignore-config, MP3 VBR+tags+cover flags, and -- before URL", async () => {
    const dnsSpy = vi
      .spyOn(dns, "lookup")
      .mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);

    let capturedArgs: string[] = [];
    const execSpy = vi
      .spyOn(execModule, "spawnArgs")
      .mockImplementation(async (cmd, args) => {
        if (cmd === "yt-dlp") {
          capturedArgs = [...args];
          const outArgIdx = args.indexOf("-o");
          const template = outArgIdx >= 0 ? args[outArgIdx + 1] ?? "" : "";
          const mp3Path = template.replace("%(ext)s", "mp3");
          await fs.writeFile(mp3Path, Buffer.from("ID3dummy"));
          return {
            code: 0,
            stdout: `BLANK_OUT|${mp3Path}\n`,
            stderr: "",
            cancelled: false,
          };
        }
        return { code: 1, stdout: "", stderr: "", cancelled: false };
      });

    try {
      const result = await startMediaDownload({
        jobId: "00000000-0000-4000-8000-000000000010",
        url: "https://example.com/watch?v=123",
        mode: "mp3",
        quality: "best",
        title: "Sample Track",
        saveFolder: tmpDir,
      });

      expect(capturedArgs).toContain("--ignore-config");
      expect(capturedArgs).toContain("-x");
      expect(capturedArgs).toContain("--audio-format");
      expect(capturedArgs).toContain("mp3");
      expect(capturedArgs).toContain("--audio-quality");
      expect(capturedArgs).toContain("0");
      expect(capturedArgs).toContain("--embed-thumbnail");
      expect(capturedArgs).toContain("--add-metadata");
      const sepIdx = capturedArgs.indexOf("--");
      expect(sepIdx).toBeGreaterThan(-1);
      expect(capturedArgs[sepIdx + 1]).toBe("https://example.com/watch?v=123");
      expect(result.outputName).toBe("Sample Track.mp3");
    } finally {
      execSpy.mockRestore();
      dnsSpy.mockRestore();
    }
  });

  it("classifies private, region-locked, DRM, outdated yt-dlp, and unsupported errors", () => {
    expect(classifyYtDlpError("ERROR: Private video. Sign in if you've been granted access").kind).toBe("private");
    expect(classifyYtDlpError("ERROR: Video unavailable. This video is not available in your country").kind).toBe("region");
    expect(classifyYtDlpError("ERROR: This video is DRM protected").kind).toBe("drm");
    expect(classifyYtDlpError("ERROR: Unable to extract uploader id; please report this issue").kind).toBe("outdated");
    expect(classifyYtDlpError("ERROR: Unsupported URL: https://example.com").kind).toBe("unsupported");
  });

  it("cleans up .part, .ytdl, and .temp files on cancel without deleting completed files", async () => {
    const dnsSpy = vi
      .spyOn(dns, "lookup")
      .mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);

    const keepFile = path.join(tmpDir, "Already Done.mp4");
    await fs.writeFile(keepFile, "done");

    const execSpy = vi
      .spyOn(execModule, "spawnArgs")
      .mockImplementation(async (_cmd, args) => {
        const outArgIdx = args.indexOf("-o");
        const template = outArgIdx >= 0 ? args[outArgIdx + 1] ?? "" : "";
        const base = template.replace(".%(ext)s", "");
        await fs.writeFile(`${base}.mp4.part`, "partial");
        await fs.writeFile(`${base}.mp4.ytdl`, "state");
        return { code: null, stdout: "", stderr: "", cancelled: true };
      });

    try {
      const controller = new AbortController();
      await expect(
        startMediaDownload({
          jobId: "00000000-0000-4000-8000-000000000011",
          url: "https://example.com/watch?v=cancel",
          mode: "video",
          quality: "720p",
          title: "Canceled Clip",
          saveFolder: tmpDir,
          signal: controller.signal,
        })
      ).rejects.toThrow("Cancelled");

      await cleanupPartialFiles(tmpDir, "Canceled Clip");
      const files = await fs.readdir(tmpDir);
      expect(files.some((f) => f.endsWith(".part") || f.endsWith(".ytdl"))).toBe(false);
      expect(files).toContain("Already Done.mp4");
    } finally {
      execSpy.mockRestore();
      dnsSpy.mockRestore();
    }
  });
});
