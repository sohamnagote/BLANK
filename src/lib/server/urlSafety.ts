import dns from "node:dns/promises";
import net from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "169.254.169.254",
]);

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, "").toLowerCase();

  // Handle IPv4-mapped IPv6 in both dotted (::ffff:127.0.0.1) and URL-normalized hex (::ffff:7f00:1) forms
  if (cleaned.startsWith("::ffff:")) {
    const v4Part = cleaned.slice("::ffff:".length);
    if (net.isIPv4(v4Part)) {
      return isPrivateOrReservedIp(v4Part);
    }
    const hexMatch = v4Part.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMatch && hexMatch[1] && hexMatch[2]) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(dotted);
    }
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split(".").map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
      return true;
    }
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;

    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === "::" || cleaned === "::1") return true;
    if (cleaned.startsWith("fe80:") || cleaned.startsWith("fe9") || cleaned.startsWith("fea") || cleaned.startsWith("feb")) {
      return true; // fe80::/10 link-local
    }
    if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) {
      return true; // fc00::/7 ULA
    }
    return false;
  }

  return false;
}

export interface UrlValidationResult {
  ok: boolean;
  url?: string;
  hostname?: string;
  platform?: string;
  error?: string;
}

export function detectPlatformFromUrl(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be" || host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
      return "YouTube";
    }
    if (host.endsWith("instagram.com")) return "Instagram";
    if (host.endsWith("rumble.com")) return "Rumble";
    if (host === "x.com" || host.endsWith("twitter.com") || host === "t.co") return "X";
    if (host.endsWith("tiktok.com")) return "TikTok";
    if (host.endsWith("facebook.com") || host === "fb.watch") return "Facebook";
    if (host.endsWith("vimeo.com")) return "Vimeo";
    if (host.endsWith("reddit.com") || host === "redd.it" || host === "v.redd.it") return "Reddit";
    return host;
  } catch {
    return "Link";
  }
}

export function validatePublicHttpUrlSync(rawInput: string): UrlValidationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "Empty URL" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL format" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Only http and https links are allowed",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "URLs with embedded credentials are not allowed",
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  const bareHost = hostname.replace(/^\[|\]$/g, "");

  if (
    BLOCKED_HOSTNAMES.has(bareHost) ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal")
  ) {
    return {
      ok: false,
      error: "Localhost and internal network addresses are blocked",
    };
  }

  if (net.isIP(bareHost) && isPrivateOrReservedIp(bareHost)) {
    return {
      ok: false,
      error: "Private and loopback IP addresses are blocked",
    };
  }

  return {
    ok: true,
    url: parsed.toString(),
    hostname: bareHost,
    platform: detectPlatformFromUrl(parsed.toString()),
  };
}

export async function validatePublicHttpUrl(
  rawInput: string
): Promise<UrlValidationResult> {
  const syncResult = validatePublicHttpUrlSync(rawInput);
  if (!syncResult.ok || !syncResult.hostname) {
    return syncResult;
  }

  const host = syncResult.hostname;
  if (!net.isIP(host)) {
    try {
      const resolved = await dns.lookup(host, { all: true });
      if (resolved.length === 0) {
        return { ok: false, error: "Could not resolve hostname" };
      }
      for (const entry of resolved) {
        if (isPrivateOrReservedIp(entry.address)) {
          return {
            ok: false,
            error: "Hostname resolves to a private or loopback network address",
          };
        }
      }
    } catch {
      return { ok: false, error: "Could not resolve hostname" };
    }
  }

  return syncResult;
}
