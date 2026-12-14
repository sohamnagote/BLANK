import { NextResponse, type NextRequest } from "next/server";
import { parseDriveUrl } from "@/lib/drive";
import { listDriveFolder } from "@/lib/server/drive";
import { validateLocalRequestHeaders } from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const parsed = parseDriveUrl(rawUrl);
  if (!parsed || parsed.type !== "folder") {
    return NextResponse.json(
      { error: "Expected a valid Google Drive folder link" },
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
          // Stream closed by client abort.
        }
      };

      try {
        const result = await listDriveFolder(
          parsed.id,
          parsed.resourceKey,
          request.signal,
          (found) => {
            send({ type: "progress", found });
          }
        );
        send({ type: "done", result });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to list Drive folder";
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
