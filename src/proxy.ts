import { NextResponse, type NextRequest } from "next/server";
import { validateLocalRequestHeaders } from "@/lib/server/security";

export function proxy(request: NextRequest) {
  const check = validateLocalRequestHeaders(request.headers);
  if (!check.ok) {
    return NextResponse.json(
      { error: check.reason ?? "Forbidden" },
      { status: 403 }
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
