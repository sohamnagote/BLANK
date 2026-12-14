import { NextResponse, type NextRequest } from "next/server";
import { validateLocalRequestHeaders } from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  return NextResponse.json({
    ok: true,
    name: "BLANK",
    version: "1.2.0",
    pid: process.pid,
    ready: true,
    port: Number(process.env.PORT || 3737),
  });
}
