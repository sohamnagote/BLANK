import fs from "node:fs/promises";
import type { ProvenanceInfo } from "@/lib/types";
import { spawnArgs } from "./exec";

const AI_DIGITAL_SOURCE_PATTERNS = [
  "trainedalgorithmicmedia",
  "compositewithtrainedalgorithmicmedia",
  "algorithmicmedia",
  "algorithmicallyenhanced",
  "trainedalgorithmicdata",
] as const;

// 16-byte C2PA JUMBF UUID: d8fec3d6-1b0e-483c-9297-5828877ec481
const C2PA_JUMBF_UUID = Buffer.from(
  "d8fec3d61b0e483c92975828877ec481",
  "hex"
);

export function isAiDigitalSourceType(value: string | undefined | null): boolean {
  if (!value) return false;
  const normalized = value.toLowerCase().replace(/[^a-z]/g, "");
  return AI_DIGITAL_SOURCE_PATTERNS.some((pattern) =>
    normalized.includes(pattern)
  );
}

export function detectC2paInBuffer(buf: Buffer): boolean {
  if (buf.includes(C2PA_JUMBF_UUID)) {
    return true;
  }

  // JUMBF box ("jumb") followed closely by C2PA box markers ("c2pa", "c2ma", "c2cl")
  let offset = 0;
  while (offset < buf.length) {
    const jumbIdx = buf.indexOf("jumb", offset, "ascii");
    if (jumbIdx === -1) break;
    const windowSlice = buf.subarray(jumbIdx, Math.min(buf.length, jumbIdx + 48));
    if (
      windowSlice.includes(Buffer.from("c2pa", "ascii")) ||
      windowSlice.includes(Buffer.from("c2ma", "ascii")) ||
      windowSlice.includes(Buffer.from("c2cl", "ascii"))
    ) {
      return true;
    }
    offset = jumbIdx + 4;
  }

  // PNG C2PA chunk ("caBX")
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (buf.includes(Buffer.from("caBX", "ascii"))) {
      return true;
    }
  }

  return false;
}

export function detectIptcAiInBuffer(buf: Buffer): string | null {
  const text = buf.toString("latin1");
  const match = text.match(
    /(?:iptcExt:)?DigitalSourceType[^>]*>([^<]+)<|DigitalSourceType["':\s=]+([^"'\s,<}]+)/i
  );
  const candidate = match?.[1] ?? match?.[2];
  if (candidate && isAiDigitalSourceType(candidate)) {
    return candidate.trim();
  }
  return null;
}

async function readInspectSlices(filePath: string): Promise<Buffer> {
  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat();
    const maxBytes = 2 * 1024 * 1024;
    if (stat.size <= maxBytes * 2) {
      const full = Buffer.alloc(stat.size);
      await handle.read(full, 0, stat.size, 0);
      return full;
    }
    const head = Buffer.alloc(maxBytes);
    const tail = Buffer.alloc(maxBytes);
    await handle.read(head, 0, maxBytes, 0);
    await handle.read(tail, 0, maxBytes, stat.size - maxBytes);
    return Buffer.concat([head, tail]);
  } finally {
    await handle.close();
  }
}

export async function detectProvenance(
  filePath: string,
  options: {
    exifTags?: Record<string, unknown>;
    ffprobeTags?: Record<string, string>;
    signal?: AbortSignal;
  } = {}
): Promise<ProvenanceInfo> {
  // 1. Check via c2patool when available
  const c2paRes = await spawnArgs("c2patool", [filePath], {
    signal: options.signal,
    timeoutMs: 10000,
  });

  if (!c2paRes.spawnError && c2paRes.code === 0 && c2paRes.stdout.trim()) {
    try {
      const parsed = JSON.parse(c2paRes.stdout) as {
        active_manifest?: string;
        manifests?: Record<string, unknown>;
      };
      const hasManifest =
        Boolean(parsed.active_manifest) ||
        (parsed.manifests != null && Object.keys(parsed.manifests).length > 0);
      if (hasManifest) {
        return {
          isProtected: true,
          mechanism: "c2pa",
          reason:
            "C2PA Content Credentials detected. Blank does not strip cryptographic provenance manifests.",
          detail: parsed.active_manifest,
        };
      }
    } catch {
      // Fall through to binary check if stdout wasn't JSON.
    }
  }

  // 2. Check structured metadata tags for IPTC DigitalSourceType
  if (options.exifTags) {
    for (const [key, val] of Object.entries(options.exifTags)) {
      if (key.toLowerCase().includes("digitalsourcetype")) {
        const str = Array.isArray(val) ? val.join(" ") : String(val ?? "");
        if (isAiDigitalSourceType(str)) {
          return {
            isProtected: true,
            mechanism: "iptc-digital-source-type",
            reason: `IPTC DigitalSourceType marks this file as AI-generated (${str}). Blank leaves provenance-marked files untouched.`,
            detail: str,
          };
        }
      }
    }
  }

  if (options.ffprobeTags) {
    for (const [key, val] of Object.entries(options.ffprobeTags)) {
      if (key.toLowerCase().includes("digitalsourcetype")) {
        if (isAiDigitalSourceType(val)) {
          return {
            isProtected: true,
            mechanism: "iptc-digital-source-type",
            reason: `IPTC DigitalSourceType marks this file as AI-generated (${val}). Blank leaves provenance-marked files untouched.`,
            detail: val,
          };
        }
      }
    }
  }

  // 3. Structural binary scan for C2PA JUMBF boxes / raw XMP DigitalSourceType
  const slice = await readInspectSlices(filePath).catch(() => Buffer.alloc(0));
  if (slice.length > 0) {
    if (detectC2paInBuffer(slice)) {
      return {
        isProtected: true,
        mechanism: "c2pa",
        reason:
          "C2PA Content Credentials box detected in file structure. Blank leaves provenance-marked files untouched.",
      };
    }
    const xmpAi = detectIptcAiInBuffer(slice);
    if (xmpAi) {
      return {
        isProtected: true,
        mechanism: "iptc-digital-source-type",
        reason: `IPTC DigitalSourceType marks this file as AI-generated (${xmpAi}). Blank leaves provenance-marked files untouched.`,
        detail: xmpAi,
      };
    }
  }

  return {
    isProtected: false,
    mechanism: null,
    reason: null,
  };
}
