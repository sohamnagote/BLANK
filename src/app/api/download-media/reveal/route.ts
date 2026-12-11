import { NextResponse, type NextRequest } from "next/server";
import { revealInFolder } from "@/lib/server/downloader";
import { validateLocalRequestHeaders } from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  let body: { filePath?: unknown };
  try {
    body = (await request.json()) as { filePath?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const filePath = typeof body.filePath === "string" ? body.filePath : "";
  if (!filePath.trim()) {
    return NextResponse.json({ error: "Missing filePath" }, { status: 400 });
  }

  try {
    await revealInFolder(filePath);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "File not found on disk" },
      { status: 404 }
    );
  }
}
