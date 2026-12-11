import { NextResponse, type NextRequest } from "next/server";
import { cancelActiveJobProcesses } from "@/lib/server/exec";
import { isValidJobId, validateLocalRequestHeaders } from "@/lib/server/security";
import { deleteJobTemp } from "@/lib/server/temp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const sec = validateLocalRequestHeaders(request.headers);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.reason }, { status: 403 });
  }

  let body: { jobId?: unknown };
  try {
    body = (await request.json()) as { jobId?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const jobId = typeof body.jobId === "string" ? body.jobId : "";
  if (!isValidJobId(jobId)) {
    return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
  }

  const killed = cancelActiveJobProcesses(jobId);
  await deleteJobTemp(jobId);

  return NextResponse.json({ ok: true, killed });
}
