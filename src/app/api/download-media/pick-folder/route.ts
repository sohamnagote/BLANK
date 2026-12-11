import { NextResponse, type NextRequest } from "next/server";
import { pickSaveFolderDialog } from "@/lib/server/downloader";
import { validateLocalRequestHeaders } from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  let body: { currentFolder?: unknown } = {};
  try {
    body = (await request.json()) as { currentFolder?: unknown };
  } catch {
    // Optional body.
  }

  const currentFolder =
    typeof body.currentFolder === "string" ? body.currentFolder : undefined;
  const folder = await pickSaveFolderDialog(currentFolder);
  return NextResponse.json({ folder });
}
