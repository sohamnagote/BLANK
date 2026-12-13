const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LOCAL_HOST_RE = /^127\.0\.0\.1(?::\d{1,5})?$/;

export function isAllowedHostHeader(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  if (process.env.BLANK_ALLOW_PUBLIC_HOST === "true") {
    return true;
  }
  return LOCAL_HOST_RE.test(hostHeader.trim());
}

export function isAllowedOriginHeader(
  originHeader: string | null,
  hostHeader: string | null = null
): boolean {
  if (!originHeader) {
    // Non-CORS same-origin navigations or direct local requests may omit Origin.
    return true;
  }
  try {
    const url = new URL(originHeader);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }
    if (process.env.BLANK_ALLOW_PUBLIC_HOST === "true" && hostHeader) {
      return url.host === hostHeader.trim();
    }
    return url.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export function validateLocalRequestHeaders(headers: Headers): {
  ok: boolean;
  reason?: string;
} {
  const host = headers.get("host");
  if (!isAllowedHostHeader(host)) {
    return { ok: false, reason: "Foreign Host header rejected" };
  }

  const origin = headers.get("origin");
  if (!isAllowedOriginHeader(origin, host)) {
    return { ok: false, reason: "Foreign Origin header rejected" };
  }

  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return { ok: false, reason: "Cross-site request rejected" };
  }

  return { ok: true };
}

export function isValidJobId(jobId: string): boolean {
  return UUID_RE.test(jobId);
}

export function sanitizeFilename(rawName: string): string {
  const parts = rawName.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? "";
  const cleaned = last.replace(/[\x00-\x1f<>:"/\\|?*]/g, "_").trim();
  return cleaned || "file";
}

export function buildCleanOutputName(filename: string): string {
  const safe = sanitizeFilename(filename);
  const dot = safe.lastIndexOf(".");
  if (dot <= 0) return `${safe}_clean`;
  const stem = safe.slice(0, dot);
  const ext = safe.slice(dot);
  return `${stem}_clean${ext}`;
}

export function buildRandomOutputName(filename: string, randomToken: string): string {
  const safe = sanitizeFilename(filename);
  const dot = safe.lastIndexOf(".");
  const ext = dot > 0 ? safe.slice(dot) : "";
  return `blank_${randomToken}${ext}`;
}
