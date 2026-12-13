import { randomBytes } from "node:crypto";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { cleanMediaFile } from "@/lib/server/cleaner";
import {
  buildRandomOutputName,
  isValidJobId,
  validateLocalRequestHeaders,
} from "@/lib/server/security";
import { deleteJobTemp, readJobMeta, writeJobMeta } from "@/lib/server/temp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  let body: { jobId?: unknown; randomFilename?: unknown };
  try {
    body = (await request.json()) as { jobId?: unknown; randomFilename?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const jobId = typeof body.jobId === "string" ? body.jobId : "";
  const randomFilename = body.randomFilename === true;
  if (!isValidJobId(jobId)) {
    return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
  }

  const meta = await readJobMeta(jobId);
  if (!meta) {
    return NextResponse.json(
      { error: "Job expired or not found" },
      { status: 404 }
    );
  }

  if (meta.protected) {
    return NextResponse.json(
      { error: "File is provenance protected and cannot be processed" },
      { status: 409 }
    );
  }

  let targetOutputName = meta.outputName;
  let targetOutputPath = meta.outputPath;
  if (randomFilename) {
    targetOutputName = buildRandomOutputName(
      meta.originalName,
      randomBytes(5).toString("hex")
    );
    targetOutputPath = path.join(path.dirname(meta.outputPath), targetOutputName);
    await writeJobMeta({
      ...meta,
      outputName: targetOutputName,
      outputPath: targetOutputPath,
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          // Stream closed by client abort.
        }
      };

      try {
        const result = await cleanMediaFile({
          inputPath: meta.inputPath,
          outputPath: targetOutputPath,
          kind: meta.kind,
          jobId: meta.jobId,
          signal: request.signal,
          onProgress: (progress) => {
            send({ type: "progress", progress });
          },
        });

        if (result.protected) {
          await deleteJobTemp(meta.jobId);
          send({
            type: "protected",
            provenance: result.provenance,
          });
        } else {
          send({
            type: "done",
            outputName: targetOutputName,
            afterLeaks: result.afterLeaks,
            preserved: result.preserved,
            outputSizeBytes: result.outputSizeBytes,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Cleaning failed";
        if (request.signal.aborted || message === "Cancelled") {
          await deleteJobTemp(meta.jobId);
        }
        send({ type: "error", error: message });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
