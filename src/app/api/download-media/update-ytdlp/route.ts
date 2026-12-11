import { NextResponse, type NextRequest } from "next/server";
import { checkAllBinaries } from "@/lib/server/binaries";
import { updateYtDlp } from "@/lib/server/downloader";
import { validateLocalRequestHeaders } from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  const result = await updateYtDlp();
  const binaries = await checkAllBinaries();
  return NextResponse.json(
    { ...result, binaries },
    { status: result.ok ? 200 : 500 }
  );
}
