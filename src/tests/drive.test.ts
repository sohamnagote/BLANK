import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyDriveEntry,
  parseDriveUrl,
  planWaves,
  type DriveListItem,
} from "@/lib/drive";
import {
  assertAllowedRedirectTarget,
  listDriveFolder,
} from "@/lib/server/drive";

describe("parseDriveUrl", () => {
  it("parses folder URL patterns and resourcekey", () => {
    expect(
      parseDriveUrl("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUv")
    ).toEqual({
      type: "folder",
      id: "1AbCdEfGhIjKlMnOpQrStUv",
    });

    expect(
      parseDriveUrl(
        "https://drive.google.com/drive/u/2/folders/1AbCdEfGhIjKlMnOpQrStUv?resourcekey=0-XYZ123"
      )
    ).toEqual({
      type: "folder",
      id: "1AbCdEfGhIjKlMnOpQrStUv",
      resourceKey: "0-XYZ123",
    });

    expect(
      parseDriveUrl("https://drive.google.com/folderview?id=1AbCdEfGhIjKlMnOpQrStUv")
    ).toEqual({
      type: "folder",
      id: "1AbCdEfGhIjKlMnOpQrStUv",
    });
  });

  it("parses file URL patterns across drive.google.com and docs.google.com", () => {
    expect(
      parseDriveUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view?usp=sharing")
    ).toEqual({
      type: "file",
      id: "1AbCdEfGhIjKlMnOpQrStUv",
    });

    expect(
      parseDriveUrl("https://docs.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUv")
    ).toEqual({
      type: "file",
      id: "1AbCdEfGhIjKlMnOpQrStUv",
    });

    expect(
      parseDriveUrl(
        "https://drive.google.com/uc?id=1AbCdEfGhIjKlMnOpQrStUv&export=download&resourceKey=0-ABC"
      )
    ).toEqual({
      type: "file",
      id: "1AbCdEfGhIjKlMnOpQrStUv",
      resourceKey: "0-ABC",
    });
  });

  it("rejects non-https, wrong host, bad IDs, and embedded credentials", () => {
    expect(parseDriveUrl("http://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUv")).toBeNull();
    expect(parseDriveUrl("https://evil.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUv")).toBeNull();
    expect(parseDriveUrl("https://youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseDriveUrl("https://drive.google.com/drive/folders/short")).toBeNull();
    expect(parseDriveUrl("https://drive.google.com/drive/folders/bad$char!12345")).toBeNull();
    expect(parseDriveUrl("https://user:pass@drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view")).toBeNull();
  });
});

describe("classifyDriveEntry", () => {
  it("classifies photos and videos by mimeType first, then extension fallback", () => {
    expect(classifyDriveEntry({ name: "photo", mimeType: "image/jpeg" })).toEqual({
      kind: "photo",
      ext: "jpg",
    });
    expect(classifyDriveEntry({ name: "clip", mimeType: "video/quicktime" })).toEqual({
      kind: "video",
      ext: "mov",
    });
    expect(
      classifyDriveEntry({ name: "IMG_001.heic", mimeType: "application/octet-stream" })
    ).toEqual({
      kind: "photo",
      ext: "heic",
    });
    expect(
      classifyDriveEntry({ name: "movie.mkv", mimeType: "application/octet-stream" })
    ).toEqual({
      kind: "video",
      ext: "mkv",
    });
  });

  it("returns null for audio, Google Docs, shortcuts, and unknown types", () => {
    expect(classifyDriveEntry({ name: "song.mp3", mimeType: "audio/mpeg" })).toBeNull();
    expect(classifyDriveEntry({ name: "voice.m4a", mimeType: "audio/mp4" })).toBeNull();
    expect(
      classifyDriveEntry({
        name: "Doc",
        mimeType: "application/vnd.google-apps.document",
      })
    ).toBeNull();
    expect(
      classifyDriveEntry({
        name: "Link",
        mimeType: "application/vnd.google-apps.shortcut",
      })
    ).toBeNull();
    expect(classifyDriveEntry({ name: "archive.zip", mimeType: "application/zip" })).toBeNull();
  });
});

describe("planWaves", () => {
  const mkItem = (id: string, sizeBytes: number | null): DriveListItem => ({
    id,
    name: `${id}.jpg`,
    mimeType: "image/jpeg",
    sizeBytes,
    kind: "image",
    ext: "jpg",
  });

  it("splits waves by maxFiles (8) and maxBytes (1.5 GB)", () => {
    const items = Array.from({ length: 19 }, (_, i) => mkItem(`f${i}`, 1024));
    const waves = planWaves(items);
    expect(waves.map((w) => w.length)).toEqual([8, 8, 3]);
  });

  it("puts an oversize single file in its own wave and counts unknown sizes as 100 MB", () => {
    const gb = 1024 ** 3;
    const waves = planWaves([
      mkItem("small", 10 * 1024 * 1024),
      mkItem("huge", 2 * gb),
      mkItem("u1", null),
      mkItem("u2", null),
    ]);
    expect(waves.map((w) => w.map((x) => x.id))).toEqual([
      ["small"],
      ["huge"],
      ["u1", "u2"],
    ]);

    // 16 unknown-size items * 100 MB = 1600 MB > 1.5 GB (1536 MB) -> max 15 items if maxFiles high
    const manyUnknown = Array.from({ length: 16 }, (_, i) => mkItem(`u${i}`, null));
    const byBytes = planWaves(manyUnknown, {
      maxFiles: 100,
      maxBytes: 1.5 * gb,
    });
    expect(byBytes.map((w) => w.length)).toEqual([15, 1]);
  });
});

describe("listDriveFolder & redirect allowlist", () => {
  const originalKey = process.env.GOOGLE_DRIVE_API_KEY;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalKey === undefined) {
      delete process.env.GOOGLE_DRIVE_API_KEY;
    } else {
      process.env.GOOGLE_DRIVE_API_KEY = originalKey;
    }
  });

  it("rejects redirects outside google.com / googleusercontent.com / googleapis.com", () => {
    expect(() =>
      assertAllowedRedirectTarget("https://drive.usercontent.google.com/download?id=123")
    ).not.toThrow();
    expect(() =>
      assertAllowedRedirectTarget("https://evil.example/payload")
    ).toThrow(/Blocked redirect/i);
  });

  it("handles pagination, nested folders, cycle protection, and skips non-media", async () => {
    process.env.GOOGLE_DRIVE_API_KEY = "test-api-key";
    const rootId = "rootFolder12345";
    const subId = "subFolder123456";

    const fetchMock = vi.fn(async (input: string | URL) => {
      const u = decodeURIComponent(String(input));
      if (u.includes(`/files/${rootId}?`)) {
        return new Response(JSON.stringify({ name: "Trip Photos" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.includes(`'${rootId}'`) && !u.includes("pageToken=p2")) {
        return new Response(
          JSON.stringify({
            nextPageToken: "p2",
            files: [
              { id: "img1_1234567890", name: "a.jpg", mimeType: "image/jpeg", size: "1000" },
              { id: subId, name: "Sub", mimeType: "application/vnd.google-apps.folder" },
              { id: "aud1_1234567890", name: "a.mp3", mimeType: "audio/mpeg", size: "500" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (u.includes(`'${rootId}'`) && u.includes("pageToken=p2")) {
        return new Response(
          JSON.stringify({
            files: [
              { id: "vid1_1234567890", name: "b.mkv", mimeType: "application/octet-stream", size: "2000" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (u.includes(`'${subId}'`)) {
        return new Response(
          JSON.stringify({
            files: [
              // Cycle back to rootId should be ignored
              { id: rootId, name: "BackToRoot", mimeType: "application/vnd.google-apps.folder" },
              { id: "img2_1234567890", name: "c.heic", mimeType: "application/octet-stream", size: "1500" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    });

    vi.stubGlobal("fetch", fetchMock);

    const progressUpdates: number[] = [];
    const res = await listDriveFolder(rootId, undefined, undefined, (n) =>
      progressUpdates.push(n)
    );

    expect(res.folderName).toBe("Trip Photos");
    expect(res.photos).toBe(2);
    expect(res.videos).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.items).toHaveLength(3);
    expect(progressUpdates.length).toBeGreaterThan(0);
  });

  it("maps 404, 403 rateLimitExceeded, and 400 keyInvalid to friendly errors", async () => {
    process.env.GOOGLE_DRIVE_API_KEY = "test-api-key";

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 }))
    );
    await expect(listDriveFolder("rootFolder12345")).rejects.toThrow(
      /not found or not shared/i
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { errors: [{ reason: "rateLimitExceeded" }] } }),
          { status: 403 }
        )
      )
    );
    await expect(listDriveFolder("rootFolder12345")).rejects.toThrow(
      /rate limit/i
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { errors: [{ reason: "keyInvalid" }] } }),
          { status: 400 }
        )
      )
    );
    await expect(listDriveFolder("rootFolder12345")).rejects.toThrow(
      /API key is invalid/i
    );
  });
});
