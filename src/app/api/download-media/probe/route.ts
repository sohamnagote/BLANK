import { NextResponse, type NextRequest } from "next/server";
import { probeMediaUrl } from "@/lib/server/downloader";
import { validateLocalRequestHeaders } from "@/lib/server/security";
import type { DownloadErrorKind } from "@/lib/types";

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

  const rawUrl = typeof body.url === "string" ? body.url : "";
  if (!rawUrl.trim()) {
    return NextResponse.json({ error: "Missing url" }, { status: 400 });
  }

  try {
    const probe = await probeMediaUrl(rawUrl, request.signal);
    return NextResponse.json({ probe });
  } catch (err) {
    const typed = err as Error & { errorKind?: DownloadErrorKind };
    return NextResponse.json(
      {
        error: typed.message || "Failed to inspect link",
        errorKind: typed.errorKind ?? "unknown",
      },
      { status: 400 }
    );
  }
}
