import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import JSZip from "jszip";
import { NextResponse, type NextRequest } from "next/server";
import { isValidJobId, validateLocalRequestHeaders } from "@/lib/server/security";
import { deleteJobTemp, readJobMeta } from "@/lib/server/temp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function encodeContentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  const utf8 = encodeURIComponent(filename);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

export async function GET(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  const jobId = request.nextUrl.searchParams.get("jobId") ?? "";
  if (!isValidJobId(jobId)) {
    return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
  }

  const meta = await readJobMeta(jobId);
  if (!meta) {
    return NextResponse.json(
      { error: "Cleaned file not found or already purged" },
      { status: 404 }
    );
  }

  const stat = await fs.stat(meta.outputPath).catch(() => null);
  if (!stat) {
    return NextResponse.json(
      { error: "Cleaned output missing" },
      { status: 404 }
    );
  }

  const nodeStream = createReadStream(meta.outputPath);
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on("data", (chunk: Buffer | string) => {
        const bytes =
          typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk);
        controller.enqueue(bytes);
      });
      nodeStream.on("end", () => {
        controller.close();
        void deleteJobTemp(jobId);
      });
      nodeStream.on("error", (err) => {
        controller.error(err);
        void deleteJobTemp(jobId);
      });
    },
    cancel() {
      nodeStream.destroy();
      void deleteJobTemp(jobId);
    },
  });

  return new Response(webStream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(stat.size),
      "Content-Disposition": encodeContentDisposition(meta.outputName),
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  let body: { jobIds?: unknown };
  try {
    body = (await request.json()) as { jobIds?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!Array.isArray(body.jobIds) || body.jobIds.length === 0) {
    return NextResponse.json({ error: "Missing jobIds" }, { status: 400 });
  }

  const validIds = body.jobIds.filter(
    (id): id is string => typeof id === "string" && isValidJobId(id)
  );
  if (validIds.length === 0) {
    return NextResponse.json({ error: "No valid jobIds" }, { status: 400 });
  }

  const zip = new JSZip();
  const usedNames = new Map<string, number>();
  const includedIds: string[] = [];

  for (const jobId of validIds) {
    const meta = await readJobMeta(jobId);
    if (!meta) continue;
    const data = await fs.readFile(meta.outputPath).catch(() => null);
    if (!data) continue;

    const count = usedNames.get(meta.outputName) ?? 0;
    usedNames.set(meta.outputName, count + 1);

    let entryName = meta.outputName;
    if (count > 0) {
      const dot = entryName.lastIndexOf(".");
      entryName =
        dot > 0
          ? `${entryName.slice(0, dot)}_${count + 1}${entryName.slice(dot)}`
          : `${entryName}_${count + 1}`;
    }

    zip.file(entryName, data);
    includedIds.push(jobId);
  }

  if (includedIds.length === 0) {
    return NextResponse.json(
      { error: "No cleaned outputs available to archive" },
      { status: 404 }
    );
  }

  const zipBuffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "STORE",
  });

  // Delete temp files once archive bytes are materialized in memory for response.
  await Promise.all(includedIds.map((id) => deleteJobTemp(id)));

  return new Response(new Uint8Array(zipBuffer), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(zipBuffer.byteLength),
      "Content-Disposition": encodeContentDisposition("blank_cleaned.zip"),
      "Cache-Control": "no-store",
    },
  });
}
