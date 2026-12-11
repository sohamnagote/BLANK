import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { NextResponse, type NextRequest } from "next/server";
import { getFormatForFilename } from "@/lib/formats";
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

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  const contentType = request.headers.get("content-type") ?? "";
  const encodedNameHeader = request.headers.get("x-blank-filename");

  let originalName = "";
  let fileSize = 0;
  let multipartFile: File | null = null;

  if (encodedNameHeader) {
    try {
      originalName = sanitizeFilename(decodeURIComponent(encodedNameHeader));
    } catch {
      originalName = sanitizeFilename(encodedNameHeader);
    }
  } else if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Invalid multipart payload";
      return NextResponse.json(
        { error: `Upload parse failed: ${detail}` },
        { status: 400 }
      );
    }
    const entry = formData.get("file");
    if (!(entry instanceof File)) {
      return NextResponse.json({ error: "Missing file field" }, { status: 400 });
    }
    multipartFile = entry;
    originalName = sanitizeFilename(entry.name);
    fileSize = entry.size;
  } else {
    return NextResponse.json(
      { error: "Missing X-Blank-Filename header or multipart file" },
      { status: 400 }
    );
  }

  const format = getFormatForFilename(originalName);
  if (!format) {
    return NextResponse.json(
      { error: `Unsupported file format: ${originalName}` },
      { status: 415 }
    );
  }

  const outputName = buildCleanOutputName(originalName);
  const paths = await allocateJobPaths(originalName, outputName, format.ext);

  try {
    if (multipartFile) {
      const buffer = Buffer.from(await multipartFile.arrayBuffer());
      await fs.writeFile(paths.inputPath, buffer);
    } else if (request.body) {
      const nodeReadable = Readable.fromWeb(
        request.body as unknown as NodeWebReadableStream<Uint8Array>
      );
      await pipeline(nodeReadable, createWriteStream(paths.inputPath), {
        signal: request.signal,
      });
      const stat = await fs.stat(paths.inputPath);
      fileSize = stat.size;
    } else {
      await deleteJobTemp(paths.jobId);
      return NextResponse.json({ error: "Empty upload body" }, { status: 400 });
    }

    const scan = await scanMediaFile(
      paths.inputPath,
      format.kind,
      request.signal
    );

    if (scan.provenance.isProtected) {
      await deleteJobTemp(paths.jobId);
      return NextResponse.json({
        jobId: paths.jobId,
        name: originalName,
        outputName,
        ext: format.ext,
        kind: format.kind,
        sizeBytes: fileSize,
        leaks: scan.leaks,
        provenance: scan.provenance,
        preserved: scan.preserved,
      });
    }

    await writeJobMeta({
      jobId: paths.jobId,
      originalName,
      outputName,
      ext: format.ext,
      kind: format.kind,
      inputPath: paths.inputPath,
      outputPath: paths.outputPath,
      createdAt: Date.now(),
      protected: false,
    });

    return NextResponse.json({
      jobId: paths.jobId,
      name: originalName,
      outputName,
      ext: format.ext,
      kind: format.kind,
      sizeBytes: fileSize,
      leaks: scan.leaks,
      provenance: scan.provenance,
      preserved: scan.preserved,
    });
  } catch (err) {
    await deleteJobTemp(paths.jobId);
    const message =
      err instanceof Error ? err.message : "Failed to inspect file";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
