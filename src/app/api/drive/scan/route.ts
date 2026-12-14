import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { classifyDriveEntry, isValidDriveId } from "@/lib/drive";
import {
  downloadDriveFile,
  fetchDriveFileMetadata,
  resolveExtensionFromHeaders,
} from "@/lib/server/drive";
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

  let body: {
    fileId?: unknown;
    name?: unknown;
    mimeType?: unknown;
    resourceKey?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const fileId = typeof body.fileId === "string" ? body.fileId.trim() : "";
  if (!isValidDriveId(fileId)) {
    return NextResponse.json(
      { error: "Invalid Google Drive file ID" },
      { status: 400 }
    );
  }

  const resourceKey =
    typeof body.resourceKey === "string" && body.resourceKey.trim()
      ? body.resourceKey.trim()
      : undefined;

  let rawName =
    typeof body.name === "string" && body.name.trim()
      ? sanitizeFilename(body.name)
      : "";
  let mimeType = typeof body.mimeType === "string" ? body.mimeType.trim() : "";

  let tempJobId: string | null = null;

  try {
    if (!rawName) {
      const meta = await fetchDriveFileMetadata(
        fileId,
        resourceKey,
        request.signal
      );
      rawName = sanitizeFilename(meta.name);
      if (!mimeType) mimeType = meta.mimeType;
    }

    let classified = classifyDriveEntry({ name: rawName, mimeType });
    const initialExt = classified?.ext ?? "bin";
    const tempPaths = await allocateJobPaths(rawName, rawName, initialExt);
    tempJobId = tempPaths.jobId;

    const dlHeaders = await downloadDriveFile(
      fileId,
      resourceKey,
      tempPaths.inputPath,
      request.signal
    );

    let finalInputPath = tempPaths.inputPath;
    if (!classified) {
      const fromHeaders = resolveExtensionFromHeaders(
        dlHeaders.contentDisposition,
        dlHeaders.contentType
      );
      if (fromHeaders.name) {
        rawName = sanitizeFilename(fromHeaders.name);
      }
      classified = classifyDriveEntry({
        name: rawName,
        mimeType: dlHeaders.contentType || mimeType,
      });
      if (!classified && fromHeaders.ext) {
        classified = classifyDriveEntry({
          name: `${rawName}.${fromHeaders.ext}`,
          mimeType: dlHeaders.contentType || mimeType,
        });
      }
      if (!classified) {
        throw new Error(`Unsupported file type: ${rawName}`);
      }
      if (!rawName.includes(".")) {
        rawName = `${rawName}.${classified.ext}`;
      }
      finalInputPath = path.join(tempPaths.jobDir, `input.${classified.ext}`);
      if (finalInputPath !== tempPaths.inputPath) {
        await fs.rename(tempPaths.inputPath, finalInputPath);
      }
    }

    const kind = classified.kind === "photo" ? "image" : "video";
    const ext = classified.ext;
    const outputName = buildCleanOutputName(rawName);
    const outputPath = path.join(
      tempPaths.outputDir,
      sanitizeFilename(outputName)
    );
    const stat = await fs.stat(finalInputPath);

    const scan = await scanMediaFile(finalInputPath, kind, request.signal);

    await writeJobMeta({
      jobId: tempPaths.jobId,
      originalName: rawName,
      outputName,
      ext,
      kind,
      inputPath: finalInputPath,
      outputPath,
      createdAt: Date.now(),
      protected: false,
    });

    return NextResponse.json({
      jobId: tempPaths.jobId,
      name: rawName,
      outputName,
      ext,
      kind,
      sizeBytes: stat.size,
      leaks: scan.leaks,
      provenance: scan.provenance,
      preserved: scan.preserved,
    });
  } catch (err) {
    if (tempJobId) {
      await deleteJobTemp(tempJobId);
    }
    const message =
      err instanceof Error ? err.message : "Failed to fetch Drive file";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
