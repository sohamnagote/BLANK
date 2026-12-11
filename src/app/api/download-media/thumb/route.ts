import { NextResponse, type NextRequest } from "next/server";
import { validateLocalRequestHeaders } from "@/lib/server/security";
import { validatePublicHttpUrl } from "@/lib/server/urlSafety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  const rawUrl = request.nextUrl.searchParams.get("url") ?? "";
  const validated = await validatePublicHttpUrl(rawUrl);
  if (!validated.ok || !validated.url) {
    return NextResponse.json({ error: "Blocked thumbnail URL" }, { status: 400 });
  }

  try {
    const res = await fetch(validated.url, {
      redirect: "follow",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return new NextResponse(null, { status: 404 });
    }
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    if (!contentType.startsWith("image/")) {
      return new NextResponse(null, { status: 415 });
    }
    const buf = await res.arrayBuffer();
    return new Response(buf, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
