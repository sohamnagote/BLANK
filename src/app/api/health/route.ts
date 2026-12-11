import { NextResponse, type NextRequest } from "next/server";
import { checkAllBinaries } from "@/lib/server/binaries";
import { getDefaultSaveFolder } from "@/lib/server/downloader";
import { validateLocalRequestHeaders } from "@/lib/server/security";
import { ensureTempRootAndSweep } from "@/lib/server/temp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  await ensureTempRootAndSweep();
  const binaries = await checkAllBinaries();
  return NextResponse.json({
    binaries,
    defaultSaveFolder: getDefaultSaveFolder(),
  });
}
