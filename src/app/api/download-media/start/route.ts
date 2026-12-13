import { NextResponse, type NextRequest } from "next/server";
import { startMediaDownload } from "@/lib/server/downloader";
import { isValidJobId, validateLocalRequestHeaders } from "@/lib/server/security";
import type { DownloadErrorKind, VideoQualityTier } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  let body: {
    jobId?: unknown;
    url?: unknown;
    mode?: unknown;
    quality?: unknown;
    title?: unknown;
    saveFolder?: unknown;
    randomFilename?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const jobId = typeof body.jobId === "string" ? body.jobId : "";
  const url = typeof body.url === "string" ? body.url : "";
  const mode = body.mode === "mp3" ? "mp3" : "video";
  const quality: VideoQualityTier =
    body.quality === "1080p" || body.quality === "720p" || body.quality === "480p"
      ? body.quality
      : "best";
  const title = typeof body.title === "string" ? body.title : undefined;
  const saveFolder =
    typeof body.saveFolder === "string" ? body.saveFolder : undefined;
  const randomFilename = body.randomFilename === true;

  if (!isValidJobId(jobId) || !url.trim()) {
    return NextResponse.json(
      { error: "Invalid jobId or url" },
      { status: 400 }
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          // Stream closed.
        }
      };

      try {
        const result = await startMediaDownload({
          jobId,
          url,
          mode,
          quality,
          title,
          saveFolder,
          randomFilename,
          signal: request.signal,
          onProgress: (p) => {
            send({ type: "progress", ...p });
          },
        });

        send({
          type: "done",
          outputPath: result.outputPath,
          outputName: result.outputName,
        });
      } catch (err) {
        const typed = err as Error & { errorKind?: DownloadErrorKind };
        send({
          type: "error",
          error: typed.message || "Download failed",
          errorKind: typed.errorKind ?? "unknown",
        });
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
