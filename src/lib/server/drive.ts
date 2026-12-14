import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import {
  classifyDriveEntry,
  isValidDriveId,
  type DriveListItem,
  type DriveListResult,
} from "@/lib/drive";
import type { SupportedExtension } from "@/lib/formats";

const ALLOWED_OUTBOUND_HOSTS = new Set([
  "www.googleapis.com",
  "drive.google.com",
  "drive.usercontent.google.com",
]);

const MAX_FOLDER_DEPTH = 6;
const MAX_TOTAL_ENTRIES = 3000;
const RETRY_DELAYS_MS = [1000, 2500, 5000] as const;

function getDriveApiKey(): string {
  return process.env.GOOGLE_DRIVE_API_KEY?.trim() ?? "";
}

export function assertAllowedDriveUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:") {
    throw new Error("Only https Drive requests are permitted");
  }
  if (!ALLOWED_OUTBOUND_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(`Blocked outbound Drive host: ${url.hostname}`);
  }
  return url;
}

export function assertAllowedRedirectTarget(finalUrl: string): void {
  if (!finalUrl) return;
  let parsed: URL;
  try {
    parsed = new URL(finalUrl);
  } catch {
    throw new Error("Invalid redirect URL from Google Drive");
  }
  const host = parsed.hostname.toLowerCase();
  const allowed =
    host === "google.com" ||
    host.endsWith(".google.com") ||
    host === "googleusercontent.com" ||
    host.endsWith(".googleusercontent.com") ||
    host === "googleapis.com" ||
    host.endsWith(".googleapis.com");
  if (!allowed || parsed.protocol !== "https:") {
    throw new Error(`Blocked redirect to unexpected host: ${host}`);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchDriveWithRetry(
  url: string,
  init: RequestInit,
  signal?: AbortSignal
): Promise<Response> {
  assertAllowedDriveUrl(url);

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        redirect: "follow",
        referrerPolicy: "no-referrer",
        signal,
      });
    } catch (err) {
      if (signal?.aborted || attempt >= RETRY_DELAYS_MS.length) {
        throw err;
      }
      const delay = RETRY_DELAYS_MS[attempt] ?? 1000;
      await sleep(delay, signal);
      continue;
    }

    if (res.url) {
      assertAllowedRedirectTarget(res.url);
    }

    let isRateLimit403 = false;
    if (res.status === 403 && attempt < RETRY_DELAYS_MS.length) {
      const cloneText = await res.clone().text().catch(() => "");
      if (/rateLimitExceeded|userRateLimitExceeded/i.test(cloneText)) {
        isRateLimit403 = true;
      }
    }

    const shouldRetry =
      (res.status === 429 || res.status >= 500 || isRateLimit403) &&
      attempt < RETRY_DELAYS_MS.length;

    if (!shouldRetry) {
      return res;
    }

    if (res.body) {
      await res.body.cancel().catch(() => {});
    }
    const delay = RETRY_DELAYS_MS[attempt] ?? 1000;
    await sleep(delay, signal);
  }

  throw new Error("Google Drive request failed after retries");
}

async function mapDriveApiError(res: Response): Promise<Error> {
  const bodyText = await res.text().catch(() => "");
  let reason = "";
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { errors?: Array<{ reason?: string }> };
    };
    reason = parsed.error?.errors?.[0]?.reason ?? "";
  } catch {
    // Ignore non-JSON error body.
  }

  if (res.status === 404) {
    return new Error("Folder not found or not shared as Anyone with the link");
  }
  if (
    res.status === 403 &&
    (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded")
  ) {
    return new Error("Google rate limit hit, try again in a minute");
  }
  if (res.status === 403) {
    return new Error("Folder not found or not shared as Anyone with the link");
  }
  if (res.status === 400 && reason === "keyInvalid") {
    return new Error("Google Drive API key is invalid");
  }
  return new Error(`Google Drive error (${res.status})`);
}

function buildResourceKeyHeaders(
  id: string,
  resourceKey?: string
): Record<string, string> {
  if (!resourceKey) return {};
  return {
    "X-Goog-Drive-Resource-Keys": `${id}/${resourceKey}`,
  };
}

interface DriveApiFile {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
}

interface DriveApiListResponse {
  nextPageToken?: string;
  files?: DriveApiFile[];
}

// Best-effort HTML parser for public Drive folders when GOOGLE_DRIVE_API_KEY is not set.
function parseEmbeddedFolderEntries(
  html: string
): Array<{ id: string; name: string; isFolder: boolean }> {
  const results: Array<{ id: string; name: string; isFolder: boolean }> = [];
  const seen = new Set<string>();

  const entryBlocks = html.split(/class="flip-entry"[^>]*id="entry-([^"]+)"/g);
  for (let i = 1; i < entryBlocks.length; i += 2) {
    const rawId = entryBlocks[i]?.trim() ?? "";
    const block = entryBlocks[i + 1] ?? "";
    if (!isValidDriveId(rawId) || seen.has(rawId)) continue;
    seen.add(rawId);

    const isFolder =
      /\/folders\//i.test(block) || /flip-entry-folder/i.test(block);
    const titleMatch = block.match(
      /class="flip-entry-title"[^>]*>([^<]+)</i
    );
    const name = titleMatch?.[1]?.trim() ?? rawId;
    results.push({ id: rawId, name, isFolder });
  }

  return results;
}

export async function listDriveFolder(
  folderId: string,
  resourceKey?: string,
  signal?: AbortSignal,
  onProgress?: (foundSoFar: number) => void
): Promise<DriveListResult> {
  if (!isValidDriveId(folderId)) {
    throw new Error("Invalid Google Drive folder ID");
  }

  const apiKey = getDriveApiKey();
  const items: DriveListItem[] = [];
  let photos = 0;
  let videos = 0;
  let skipped = 0;
  let totalSeen = 0;

  if (apiKey) {
    // 1. Fetch root folder name (fail soft to "Drive folder")
    let folderName = "Drive folder";
    const metaUrl = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}`
    );
    metaUrl.searchParams.set("fields", "name");
    metaUrl.searchParams.set("supportsAllDrives", "true");
    metaUrl.searchParams.set("key", apiKey);

    const metaRes = await fetchDriveWithRetry(
      metaUrl.toString(),
      { headers: buildResourceKeyHeaders(folderId, resourceKey) },
      signal
    ).catch(() => null);

    if (metaRes && metaRes.ok) {
      const metaJson = (await metaRes.json().catch(() => null)) as {
        name?: string;
      } | null;
      if (metaJson?.name) {
        folderName = metaJson.name;
      }
    } else if (metaRes && !metaRes.ok) {
      throw await mapDriveApiError(metaRes);
    }

    // 2. BFS traversal across nested folders
    const queue: Array<{ id: string; depth: number }> = [
      { id: folderId, depth: 0 },
    ];
    const visited = new Set<string>([folderId]);

    while (queue.length > 0 && totalSeen < MAX_TOTAL_ENTRIES) {
      const current = queue.shift();
      if (!current) break;

      let pageToken: string | undefined;
      do {
        if (totalSeen >= MAX_TOTAL_ENTRIES) break;

        const listUrl = new URL("https://www.googleapis.com/drive/v3/files");
        listUrl.searchParams.set(
          "q",
          `'${current.id}' in parents and trashed=false`
        );
        listUrl.searchParams.set(
          "fields",
          "nextPageToken,files(id,name,mimeType,size)"
        );
        listUrl.searchParams.set("pageSize", "1000");
        listUrl.searchParams.set("supportsAllDrives", "true");
        listUrl.searchParams.set("includeItemsFromAllDrives", "true");
        listUrl.searchParams.set("key", apiKey);
        if (pageToken) {
          listUrl.searchParams.set("pageToken", pageToken);
        }

        const res = await fetchDriveWithRetry(
          listUrl.toString(),
          { headers: buildResourceKeyHeaders(folderId, resourceKey) },
          signal
        );

        if (!res.ok) {
          throw await mapDriveApiError(res);
        }

        const data = (await res.json()) as DriveApiListResponse;
        const files = data.files ?? [];

        for (const f of files) {
          if (totalSeen >= MAX_TOTAL_ENTRIES) break;
          if (!f.id || !f.name) continue;
          totalSeen += 1;

          const mime = f.mimeType ?? "";
          if (mime === "application/vnd.google-apps.shortcut") {
            skipped += 1;
            continue;
          }

          if (mime === "application/vnd.google-apps.folder") {
            if (current.depth + 1 <= MAX_FOLDER_DEPTH && !visited.has(f.id)) {
              visited.add(f.id);
              queue.push({ id: f.id, depth: current.depth + 1 });
            }
            continue;
          }

          const classified = classifyDriveEntry({ name: f.name, mimeType: mime });
          if (!classified) {
            skipped += 1;
            continue;
          }

          const parsedSize = f.size ? Number.parseInt(f.size, 10) : NaN;
          const sizeBytes =
            Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : null;

          if (classified.kind === "photo") photos += 1;
          else videos += 1;

          items.push({
            id: f.id,
            name: f.name,
            mimeType: mime,
            sizeBytes,
            kind: classified.kind === "photo" ? "image" : "video",
            ext: classified.ext,
            ...(resourceKey ? { resourceKey } : {}),
          });
        }

        onProgress?.(totalSeen);
        pageToken = data.nextPageToken;
      } while (pageToken && totalSeen < MAX_TOTAL_ENTRIES);
    }

    if (totalSeen === 0) {
      throw new Error(
        "Folder not found or not shared as Anyone with the link"
      );
    }

    return {
      folderId,
      folderName,
      photos,
      videos,
      skipped,
      items,
    };
  }

  // Fallback without API key: best-effort embeddedfolderview scraping
  const queue: Array<{ id: string; depth: number }> = [
    { id: folderId, depth: 0 },
  ];
  const visited = new Set<string>([folderId]);
  let folderName = "Drive folder";

  while (queue.length > 0 && totalSeen < MAX_TOTAL_ENTRIES) {
    const current = queue.shift();
    if (!current) break;

    const embedUrl = new URL("https://drive.google.com/embeddedfolderview");
    embedUrl.searchParams.set("id", current.id);
    if (resourceKey) {
      embedUrl.searchParams.set("resourcekey", resourceKey);
    }

    const res = await fetchDriveWithRetry(embedUrl.toString(), {}, signal);
    if (!res.ok) {
      if (res.status === 404 || res.status === 403) {
        throw new Error(
          "Folder not found or not shared as Anyone with the link"
        );
      }
      throw new Error(`Google Drive error (${res.status})`);
    }

    const html = await res.text();
    if (current.depth === 0) {
      const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
      if (titleMatch?.[1]?.trim()) {
        folderName = titleMatch[1].trim();
      }
    }

    const entries = parseEmbeddedFolderEntries(html);
    if (current.depth === 0 && entries.length === 0) {
      throw new Error("Couldn't read this folder. Add GOOGLE_DRIVE_API_KEY.");
    }

    for (const entry of entries) {
      if (totalSeen >= MAX_TOTAL_ENTRIES) break;
      totalSeen += 1;

      if (entry.isFolder) {
        if (current.depth + 1 <= MAX_FOLDER_DEPTH && !visited.has(entry.id)) {
          visited.add(entry.id);
          queue.push({ id: entry.id, depth: current.depth + 1 });
        }
        continue;
      }

      const classified = classifyDriveEntry({ name: entry.name, mimeType: "" });
      if (!classified) {
        skipped += 1;
        continue;
      }

      if (classified.kind === "photo") photos += 1;
      else videos += 1;

      items.push({
        id: entry.id,
        name: entry.name,
        mimeType: "",
        sizeBytes: null,
        kind: classified.kind === "photo" ? "image" : "video",
        ext: classified.ext,
        ...(resourceKey ? { resourceKey } : {}),
      });
    }

    onProgress?.(totalSeen);
  }

  return {
    folderId,
    folderName,
    photos,
    videos,
    skipped,
    items,
  };
}

export async function fetchDriveFileMetadata(
  fileId: string,
  resourceKey?: string,
  signal?: AbortSignal
): Promise<{ name: string; mimeType: string }> {
  if (!isValidDriveId(fileId)) {
    throw new Error("Invalid Google Drive file ID");
  }

  const apiKey = getDriveApiKey();
  if (apiKey) {
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
    );
    url.searchParams.set("fields", "name,mimeType");
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("key", apiKey);

    const res = await fetchDriveWithRetry(
      url.toString(),
      { headers: buildResourceKeyHeaders(fileId, resourceKey) },
      signal
    );
    if (!res.ok) {
      throw await mapDriveApiError(res);
    }
    const json = (await res.json()) as { name?: string; mimeType?: string };
    return {
      name: json.name ?? `${fileId}.mp4`,
      mimeType: json.mimeType ?? "",
    };
  }

  return {
    name: `${fileId}`,
    mimeType: "",
  };
}

function parseDriveConfirmForm(html: string): string | null {
  const formMatch = html.match(
    /<form[^>]*action="([^"]*(?:usercontent\.google\.com|export=download)[^"]*)"[^>]*>([\s\S]*?)<\/form>/i
  );
  if (!formMatch) return null;

  const rawAction = formMatch[1]?.replace(/&amp;/g, "&") ?? "";
  const formBody = formMatch[2] ?? "";
  if (!rawAction) return null;

  const actionUrl = new URL(rawAction);
  assertAllowedDriveUrl(actionUrl.toString());

  const inputMatches = formBody.matchAll(
    /<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/gi
  );
  for (const m of inputMatches) {
    if (m[1]) {
      actionUrl.searchParams.set(m[1], m[2] ?? "");
    }
  }

  return actionUrl.toString();
}

export async function downloadDriveFile(
  fileId: string,
  resourceKey: string | undefined,
  destPath: string,
  signal?: AbortSignal
): Promise<{ contentType: string; contentDisposition: string | null }> {
  if (!isValidDriveId(fileId)) {
    throw new Error("Invalid Google Drive file ID");
  }

  const apiKey = getDriveApiKey();
  let res: Response;

  if (apiKey) {
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
    );
    url.searchParams.set("alt", "media");
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("key", apiKey);

    res = await fetchDriveWithRetry(
      url.toString(),
      { headers: buildResourceKeyHeaders(fileId, resourceKey) },
      signal
    );
  } else {
    const url = new URL("https://drive.usercontent.google.com/download");
    url.searchParams.set("id", fileId);
    url.searchParams.set("export", "download");
    url.searchParams.set("confirm", "t");
    if (resourceKey) {
      url.searchParams.set("resourcekey", resourceKey);
    }

    res = await fetchDriveWithRetry(url.toString(), {}, signal);
    const firstType = res.headers.get("content-type")?.toLowerCase() ?? "";
    if (res.ok && firstType.includes("text/html")) {
      const html = await res.text();
      const confirmUrl = parseDriveConfirmForm(html);
      if (!confirmUrl) {
        throw new Error("File is private or Drive download quota exceeded");
      }
      res = await fetchDriveWithRetry(confirmUrl, {}, signal);
    }
  }

  if (!res.ok) {
    throw await mapDriveApiError(res);
  }

  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("text/html") || !res.body) {
    if (res.body) await res.body.cancel().catch(() => {});
    throw new Error("File is private or Drive download quota exceeded");
  }

  const nodeReadable = Readable.fromWeb(
    res.body as unknown as NodeWebReadableStream<Uint8Array>
  );
  await pipeline(nodeReadable, createWriteStream(destPath), { signal });

  return {
    contentType,
    contentDisposition: res.headers.get("content-disposition"),
  };
}

export function resolveExtensionFromHeaders(
  contentDisposition: string | null,
  contentType: string
): { name?: string; ext?: SupportedExtension } {
  if (contentDisposition) {
    const match = contentDisposition.match(
      /filename\*=UTF-8''([^;]+)|filename="([^"]+)"/i
    );
    const raw = match?.[1] ? decodeURIComponent(match[1]) : match?.[2];
    if (raw) {
      const classified = classifyDriveEntry({ name: raw, mimeType: contentType });
      if (classified) return { name: raw, ext: classified.ext };
    }
  }
  const classified = classifyDriveEntry({ name: "", mimeType: contentType });
  return classified ? { ext: classified.ext } : {};
}
