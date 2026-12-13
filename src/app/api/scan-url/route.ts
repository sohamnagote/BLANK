import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { NextResponse, type NextRequest } from "next/server";
import { getFormatForFilename, SUPPORTED_FORMATS } from "@/lib/formats";
import { classifyYtDlpError } from "@/lib/server/downloader";
import { spawnArgs } from "@/lib/server/exec";
import { scanMediaFile } from "@/lib/server/scanner";
import {
  buildCleanOutputName,
  sanitizeFilename,
  validateLocalRequestHeaders,
} from "@/lib/server/security";
import {
  allocateJobPaths,
  deleteJobTemp,
  writeJobMeta,
} from "@/lib/server/temp";
import { detectPlatformFromUrl, validatePublicHttpUrl } from "@/lib/server/urlSafety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function guessExtensionFromMime(mime: string | null): string | null {
  if (!mime) return null;
  const clean = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  const found = SUPPORTED_FORMATS.find((f) => f.mimeTypes.includes(clean));
  return found ? found.ext : null;
}

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  let body: { url?: unknown };
  try {
    body = (await request.json()) as { url?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
  const validated = await validatePublicHttpUrl(rawUrl);
  if (!validated.ok || !validated.url) {
    return NextResponse.json(
      { error: validated.error ?? "Invalid URL" },
      { status: 400 }
    );
  }

  const urlObj = new URL(validated.url);
  const rawBaseName = sanitizeFilename(
    path.basename(urlObj.pathname) || detectPlatformFromUrl(validated.url)
  );

  // Allocate temp workspace
  const tempPaths = await allocateJobPaths(rawBaseName, rawBaseName, "tmp");

  try {
    let finalInputPath = "";
    let finalName = rawBaseName;

    // 1. Check if URL points directly to a supported media file
    const directRes = await fetch(validated.url, {
      redirect: "follow",
      referrerPolicy: "no-referrer",
      signal: request.signal,
    }).catch(() => null);

    const contentType = directRes?.headers.get("content-type") ?? "";
    const mimeExt = guessExtensionFromMime(contentType);
    const urlFormat = getFormatForFilename(rawBaseName);

    if (directRes && directRes.ok && directRes.body && (mimeExt || urlFormat)) {
      const ext = urlFormat?.ext ?? mimeExt ?? "mp4";
      finalName = urlFormat ? rawBaseName : `${rawBaseName}.${ext}`;
      finalInputPath = path.join(tempPaths.jobDir, `input.${ext}`);
      const nodeReadable = Readable.fromWeb(
        directRes.body as unknown as NodeWebReadableStream<Uint8Array>
      );
      await pipeline(nodeReadable, createWriteStream(finalInputPath), {
        signal: request.signal,
      });
    } else {
      // 2. Fall back to yt-dlp for platform links (YouTube, X, Instagram, etc.)
      if (directRes?.body) {
        await directRes.body.cancel().catch(() => {});
      }
      const outTpl = path.join(tempPaths.jobDir, "dl_%(title).60s.%(ext)s");
      const dlRes = await spawnArgs(
        "yt-dlp",
        [
          "--ignore-config",
          "--no-playlist",
          "--no-warnings",
          "-f",
          "bv*[vcodec^=avc1]+ba[acodec^=mp4a]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
          "--merge-output-format",
          "mp4",
          "--print",
          "after_move:BLANK_DL|%(filepath)s",
          "-o",
          outTpl,
          "--",
          validated.url,
        ],
        {
          jobId: tempPaths.jobId,
          signal: request.signal,
          timeoutMs: 10 * 60 * 1000,
        }
      );

      if (dlRes.code !== 0) {
        const classified = classifyYtDlpError(dlRes.stderr || dlRes.stdout);
        throw new Error(classified.message);
      }

      const line = dlRes.stdout
        .split(/\r?\n/)
        .find((l) => l.startsWith("BLANK_DL|"));
      const dlPath = line ? line.slice("BLANK_DL|".length).trim() : "";
      if (!dlPath) {
        throw new Error("Could not locate downloaded media file");
      }

      finalInputPath = dlPath;
      finalName = sanitizeFilename(path.basename(dlPath).replace(/^dl_/, ""));
    }

    const format = getFormatForFilename(finalName) ?? getFormatForFilename(finalInputPath);
    if (!format) {
      throw new Error(`Unsupported downloaded format: ${finalName}`);
    }

    const outputName = buildCleanOutputName(finalName);
    const outputPath = path.join(tempPaths.outputDir, sanitizeFilename(outputName));
    const stat = await fs.stat(finalInputPath);

    const scan = await scanMediaFile(
      finalInputPath,
      format.kind,
      request.signal
    );

    await writeJobMeta({
      jobId: tempPaths.jobId,
      originalName: finalName,
      outputName,
      ext: format.ext,
      kind: format.kind,
      inputPath: finalInputPath,
      outputPath,
      createdAt: Date.now(),
      protected: false,
    });

    return NextResponse.json({
      jobId: tempPaths.jobId,
      name: finalName,
      outputName,
      ext: format.ext,
      kind: format.kind,
      sizeBytes: stat.size,
      leaks: scan.leaks,
      provenance: scan.provenance,
      preserved: scan.preserved,
    });
  } catch (err) {
    await deleteJobTemp(tempPaths.jobId);
    const message =
      err instanceof Error ? err.message : "Failed to fetch and scan link";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
