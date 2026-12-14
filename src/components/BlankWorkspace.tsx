"use client";

import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
} from "react";
import {
  parseDriveUrl,
  planWaves,
  type DriveListItem,
  type DriveListResult,
} from "@/lib/drive";
import {
  ACCEPT_ATTRIBUTE,
  getFormatForFilename,
} from "@/lib/formats";
import type {
  BinaryCheckResult,
  BlankFileItem,
  BlankMode,
  BlankSettings,
} from "@/lib/types";
import { BinaryStatusNotice } from "./BinaryStatusNotice";
import { DownloaderWorkspace } from "./DownloaderWorkspace";
import { FileRow } from "./FileRow";
import { GlassSurface } from "./GlassSurface";
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  DriveFolderIcon,
  DropApertureIcon,
  PhotoTileIcon,
  VideoTileIcon,
} from "./Icons";
import { ModeSwitch } from "./ModeSwitch";
import { SettingsPopover } from "./SettingsPopover";
import { GradientBlur } from "./ui/gradient-blur";

const MAX_CONCURRENT_JOBS = 2;

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function BlankWorkspace() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const dragDepthRef = useRef(0);

  const [mode, setMode] = useState<BlankMode>("clean");
  const [files, setFiles] = useState<BlankFileItem[]>([]);
  const [binaries, setBinaries] = useState<BinaryCheckResult[]>([]);
  const [settings, setSettings] = useState<BlankSettings>({
    autoDownload: true,
    zipBatches: true,
    randomFilename: false,
    saveFolder: "",
  });
  const [_downloadProgress, setDownloadProgress] = useState(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const [pointerPos, setPointerPos] = useState({ x: 0, y: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const [isRunningBatch, setIsRunningBatch] = useState(false);

  const [driveFolder, setDriveFolder] = useState<null | {
    phase: "exploring" | "choose" | "running" | "done" | "error";
    url: string;
    found: number;
    result?: DriveListResult;
    choice?: "photos" | "videos";
    error?: string;
    waveIndex?: number;
    waveTotal?: number;
    waveItemDone?: number;
    waveItemTotal?: number;
    deliveredCount?: number;
    failedItems?: Array<{ name: string; reason: string; item?: DriveListItem }>;
    failedExpanded?: boolean;
  }>(null);
  const driveCancelledRef = useRef(false);
  const driveRunnerRef = useRef<boolean>(false);

  // Fetch binary status & default save folder + trigger startup temp sweep on mount
  useEffect(() => {
    let active = true;
    fetch("/api/health", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            binaries?: BinaryCheckResult[];
            defaultSaveFolder?: string;
          } | null
        ) => {
          if (!active || !data) return;
          if (data.binaries) {
            setBinaries(data.binaries);
          }
          if (data.defaultSaveFolder) {
            setSettings((prev) =>
              prev.saveFolder
                ? prev
                : { ...prev, saveFolder: data.defaultSaveFolder ?? "" }
            );
          }
        }
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const updateItem = useCallback(
    (id: string, updater: (prev: BlankFileItem) => BlankFileItem) => {
      setFiles((prev) => prev.map((f) => (f.id === id ? updater(f) : f)));
    },
    []
  );

  const scanFileItem = useCallback(
    async (localId: string, file: File) => {
      const controller = new AbortController();
      controllersRef.current.set(localId, controller);

      try {
        const res = await fetch("/api/scan", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Blank-Filename": encodeURIComponent(file.name),
          },
          body: file,
          signal: controller.signal,
        });

        const payload = (await res.json()) as {
          jobId?: string;
          outputName?: string;
          leaks?: BlankFileItem["leaks"];
          provenance?: BlankFileItem["provenance"];
          preserved?: BlankFileItem["preserved"];
          error?: string;
        };

        if (!res.ok) {
          updateItem(localId, (prev) => ({
            ...prev,
            status: "error",
            progress: 100,
            error: payload.error ?? "Failed to inspect file",
          }));
          return;
        }

        const isProtected = Boolean(payload.provenance?.isProtected);
        updateItem(localId, (prev) => ({
          ...prev,
          jobId: payload.jobId,
          outputName: payload.outputName ?? prev.outputName,
          leaks: payload.leaks ?? [],
          provenance: payload.provenance ?? prev.provenance,
          preserved: payload.preserved,
          status: isProtected ? "protected" : "ready",
          progress: 100,
        }));
      } catch (err) {
        if (controller.signal.aborted) return;
        updateItem(localId, (prev) => ({
          ...prev,
          status: "error",
          progress: 100,
          error: err instanceof Error ? err.message : "Scan failed",
        }));
      } finally {
        controllersRef.current.delete(localId);
      }
    },
    [updateItem]
  );

  const ingestFiles = useCallback(
    async (incoming: File[]) => {
      if (incoming.length === 0) return;
      setNotice(null);

      const newEntries: Array<{ id: string; file: File; supported: boolean }> =
        [];
      const itemsToAppend: BlankFileItem[] = [];

      for (const file of incoming) {
        const id = crypto.randomUUID();
        const format = getFormatForFilename(file.name);
        if (!format) {
          itemsToAppend.push({
            id,
            name: file.name,
            outputName: file.name,
            sizeBytes: file.size,
            ext: "jpg",
            kind: "image",
            status: "error",
            progress: 100,
            leaks: [],
            afterLeaks: [],
            provenance: { isProtected: false, mechanism: null, reason: null },
            error: "Unsupported format. Allowed: jpg, png, webp, heic, mp4, mov, mkv, mp3, m4a, wav.",
          });
          continue;
        }

        const dot = file.name.lastIndexOf(".");
        const outputName =
          dot > 0
            ? `${file.name.slice(0, dot)}_clean${file.name.slice(dot)}`
            : `${file.name}_clean`;

        itemsToAppend.push({
          id,
          name: file.name,
          outputName,
          sizeBytes: file.size,
          ext: format.ext,
          kind: format.kind,
          status: "scanning",
          progress: 0,
          leaks: [],
          afterLeaks: [],
          provenance: { isProtected: false, mechanism: null, reason: null },
        });
        newEntries.push({ id, file, supported: true });
      }

      setFiles((prev) => [...prev, ...itemsToAppend]);

      // Scan with max 2 concurrent uploads
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(MAX_CONCURRENT_JOBS, newEntries.length) },
        async () => {
          while (cursor < newEntries.length) {
            const idx = cursor;
            cursor += 1;
            const entry = newEntries[idx];
            if (entry && entry.supported) {
              await scanFileItem(entry.id, entry.file);
            }
          }
        }
      );
      await Promise.all(workers);
    },
    [scanFileItem]
  );

  const scanUrlItem = useCallback(
    async (localId: string, url: string) => {
      const controller = new AbortController();
      controllersRef.current.set(localId, controller);

      try {
        const res = await fetch("/api/scan-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
          signal: controller.signal,
        });

        const payload = (await res.json()) as {
          jobId?: string;
          name?: string;
          outputName?: string;
          ext?: BlankFileItem["ext"];
          kind?: BlankFileItem["kind"];
          sizeBytes?: number;
          leaks?: BlankFileItem["leaks"];
          provenance?: BlankFileItem["provenance"];
          preserved?: BlankFileItem["preserved"];
          error?: string;
        };

        if (!res.ok) {
          updateItem(localId, (prev) => ({
            ...prev,
            status: "error",
            progress: 100,
            error: payload.error ?? "Failed to fetch and inspect link",
          }));
          return;
        }

        updateItem(localId, (prev) => ({
          ...prev,
          jobId: payload.jobId,
          name: payload.name ?? prev.name,
          outputName: payload.outputName ?? prev.outputName,
          ext: payload.ext ?? prev.ext,
          kind: payload.kind ?? prev.kind,
          sizeBytes: payload.sizeBytes ?? prev.sizeBytes,
          leaks: payload.leaks ?? [],
          provenance: payload.provenance ?? prev.provenance,
          preserved: payload.preserved,
          status: "ready",
          progress: 100,
        }));
      } catch (err) {
        if (controller.signal.aborted) return;
        updateItem(localId, (prev) => ({
          ...prev,
          status: "error",
          progress: 100,
          error: err instanceof Error ? err.message : "Link scan failed",
        }));
      } finally {
        controllersRef.current.delete(localId);
      }
    },
    [updateItem]
  );

  const scanDriveItem = useCallback(
    async (
      localId: string,
      params: {
        fileId: string;
        name?: string;
        mimeType?: string;
        resourceKey?: string;
      }
    ): Promise<BlankFileItem | null> => {
      const controller = new AbortController();
      controllersRef.current.set(localId, controller);

      try {
        const res = await fetch("/api/drive/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(params),
          signal: controller.signal,
        });

        const payload = (await res.json()) as {
          jobId?: string;
          name?: string;
          outputName?: string;
          ext?: BlankFileItem["ext"];
          kind?: BlankFileItem["kind"];
          sizeBytes?: number;
          leaks?: BlankFileItem["leaks"];
          provenance?: BlankFileItem["provenance"];
          preserved?: BlankFileItem["preserved"];
          error?: string;
        };

        if (!res.ok) {
          const errMsg = payload.error ?? "Failed to fetch Drive file";
          updateItem(localId, (prev) => ({
            ...prev,
            status: "error",
            progress: 100,
            error: errMsg,
          }));
          return null;
        }

        const isProtected = Boolean(payload.provenance?.isProtected);
        let resolvedItem: BlankFileItem | null = null;
        updateItem(localId, (prev) => {
          const next: BlankFileItem = {
            ...prev,
            jobId: payload.jobId,
            name: payload.name ?? prev.name,
            outputName: payload.outputName ?? prev.outputName,
            ext: payload.ext ?? prev.ext,
            kind: payload.kind ?? prev.kind,
            sizeBytes: payload.sizeBytes ?? prev.sizeBytes,
            leaks: payload.leaks ?? [],
            provenance: payload.provenance ?? prev.provenance,
            preserved: payload.preserved,
            status: isProtected ? "protected" : "ready",
            progress: 100,
          };
          resolvedItem = next;
          return next;
        });
        return resolvedItem;
      } catch (err) {
        if (controller.signal.aborted) return null;
        const errMsg = err instanceof Error ? err.message : "Drive scan failed";
        updateItem(localId, (prev) => ({
          ...prev,
          status: "error",
          progress: 100,
          error: errMsg,
        }));
        return null;
      } finally {
        controllersRef.current.delete(localId);
      }
    },
    [updateItem]
  );

  const startDriveFolderFlow = useCallback(async (url: string) => {
    driveCancelledRef.current = false;
    setNotice(null);
    setDriveFolder({ phase: "exploring", url, found: 0 });

    const controller = new AbortController();
    controllersRef.current.set("drive-list", controller);

    try {
      const res = await fetch("/api/drive/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        setDriveFolder({
          phase: "error",
          url,
          found: 0,
          error: err?.error ?? "Failed to read Google Drive folder",
        });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            const evt = JSON.parse(line) as {
              type: string;
              found?: number;
              result?: DriveListResult;
              error?: string;
            };
            if (evt.type === "progress" && typeof evt.found === "number") {
              setDriveFolder((prev) =>
                prev && prev.phase === "exploring"
                  ? { ...prev, found: evt.found ?? prev.found }
                  : prev
              );
            } else if (evt.type === "done" && evt.result) {
              setDriveFolder({
                phase: "choose",
                url,
                found: evt.result.photos + evt.result.videos + evt.result.skipped,
                result: evt.result,
              });
            } else if (evt.type === "error") {
              setDriveFolder({
                phase: "error",
                url,
                found: 0,
                error: evt.error ?? "Failed to read Google Drive folder",
              });
            }
          }
          nl = buf.indexOf("\n");
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setDriveFolder({
        phase: "error",
        url,
        found: 0,
        error: err instanceof Error ? err.message : "Failed to explore folder",
      });
    } finally {
      controllersRef.current.delete("drive-list");
    }
  }, []);

  const ingestUrlsInCleanMode = useCallback(
    async (urls: string[]) => {
      const trimmed = urls.map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u));
      if (trimmed.length === 0) return;
      setNotice(null);

      const folderUrls: string[] = [];
      const driveFiles: Array<{ url: string; fileId: string; resourceKey?: string }> = [];
      const otherUrls: string[] = [];

      for (const u of trimmed) {
        const parsed = parseDriveUrl(u);
        if (parsed?.type === "folder") {
          folderUrls.push(u);
        } else if (parsed?.type === "file") {
          driveFiles.push({
            url: u,
            fileId: parsed.id,
            resourceKey: parsed.resourceKey,
          });
        } else {
          otherUrls.push(u);
        }
      }

      if (folderUrls.length > 0) {
        if (folderUrls.length > 1) {
          setNotice("One folder at a time.");
        }
        const firstFolder = folderUrls[0];
        if (firstFolder) {
          void startDriveFolderFlow(firstFolder);
        }
      }

      if (driveFiles.length > 0) {
        const pendingDrive = driveFiles.map((df) => {
          const id = crypto.randomUUID();
          const item: BlankFileItem = {
            id,
            name: df.url,
            outputName: "fetching...",
            sizeBytes: 0,
            ext: "jpg",
            kind: "image",
            status: "scanning",
            progress: 0,
            leaks: [],
            afterLeaks: [],
            provenance: { isProtected: false, mechanism: null, reason: null },
          };
          return { id, df, item };
        });

        setFiles((prev) => [...prev, ...pendingDrive.map((p) => p.item)]);
        await Promise.all(
          pendingDrive.map((p) =>
            scanDriveItem(p.id, {
              fileId: p.df.fileId,
              resourceKey: p.df.resourceKey,
            })
          )
        );
      }

      if (otherUrls.length > 0) {
        const pending = otherUrls.map((url) => {
          const id = crypto.randomUUID();
          const item: BlankFileItem = {
            id,
            name: url,
            outputName: "fetching...",
            sizeBytes: 0,
            ext: "mp4",
            kind: "video",
            status: "scanning",
            progress: 0,
            leaks: [],
            afterLeaks: [],
            provenance: { isProtected: false, mechanism: null, reason: null },
          };
          return { id, url, item };
        });

        setFiles((prev) => [...prev, ...pending.map((p) => p.item)]);

        await Promise.all(
          pending.map((p) => scanUrlItem(p.id, p.url))
        );
      }
    },
    [scanDriveItem, scanUrlItem, startDriveFolderFlow]
  );

  // Clipboard paste intake in Clean mode (accepts local files AND http/https links)
  useEffect(() => {
    if (mode !== "clean") return;

    function handlePaste(e: ClipboardEvent) {
      const clipboard = e.clipboardData;
      if (!clipboard) return;

      const pastedFiles = Array.from(clipboard.files ?? []);
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void ingestFiles(pastedFiles);
        return;
      }

      const text = clipboard.getData("text/plain").trim();
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /^https?:\/\//i.test(l));
      if (lines.length > 0) {
        e.preventDefault();
        void ingestUrlsInCleanMode(lines);
      }
    }

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [ingestFiles, ingestUrlsInCleanMode, mode]);

  const downloadSingleItem = useCallback(
    async (itemId: string, jobId: string, outputName: string): Promise<boolean> => {
      const res = await fetch(
        `/api/download?jobId=${encodeURIComponent(jobId)}`
      );
      if (!res.ok) return false;
      const blob = await res.blob();
      triggerBlobDownload(blob, outputName);
      updateItem(itemId, (prev) => ({ ...prev, downloaded: true }));
      return true;
    },
    [updateItem]
  );

  const downloadBatchZip = useCallback(
    async (
      items: Array<{ id: string; jobId: string }>,
      filename = "blank_cleaned.zip"
    ): Promise<boolean> => {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobIds: items.map((i) => i.jobId) }),
      });
      if (!res.ok) return false;
      const blob = await res.blob();
      triggerBlobDownload(blob, filename);
      const idSet = new Set(items.map((i) => i.id));
      setFiles((prev) =>
        prev.map((f) => (idSet.has(f.id) ? { ...f, downloaded: true } : f))
      );
      return true;
    },
    []
  );

  const handleCleanAll = useCallback(
    async (options?: {
      items?: BlankFileItem[];
      deliver?: boolean;
    }): Promise<Array<{ id: string; jobId: string; outputName: string }>> => {
      const sourceList = options?.items ?? files;
      const shouldDeliver = options?.deliver ?? true;
      const candidates = sourceList.filter(
        (f) => f.status === "ready" && Boolean(f.jobId)
      );
      if (candidates.length === 0) return [];
      if (!options?.items && isRunningBatch) return [];

      setIsRunningBatch(true);
      if (!options?.items) setNotice(null);

      const candidateIds = new Set(candidates.map((c) => c.id));
      setFiles((prev) =>
        prev.map((f) =>
          candidateIds.has(f.id) ? { ...f, status: "queued", progress: 0 } : f
        )
      );

      const completed: Array<{ id: string; jobId: string; outputName: string }> =
        [];

    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(MAX_CONCURRENT_JOBS, candidates.length) },
      async () => {
        while (cursor < candidates.length) {
          const item = candidates[cursor];
          cursor += 1;
          if (!item || !item.jobId) continue;

          const controller = new AbortController();
          controllersRef.current.set(item.id, controller);

          updateItem(item.id, (prev) => ({
            ...prev,
            status: "cleaning",
            progress: 5,
          }));

          try {
            const res = await fetch("/api/clean", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                jobId: item.jobId,
                randomFilename: settings.randomFilename,
              }),
              signal: controller.signal,
            });

            if (!res.ok || !res.body) {
              const errData = (await res.json().catch(() => null)) as {
                error?: string;
              } | null;
              updateItem(item.id, (prev) => ({
                ...prev,
                status: "error",
                error: errData?.error ?? "Cleaning request failed",
              }));
              continue;
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              let nl = buffer.indexOf("\n");
              while (nl !== -1) {
                const line = buffer.slice(0, nl).trim();
                buffer = buffer.slice(nl + 1);
                if (line) {
                  const evt = JSON.parse(line) as {
                    type: string;
                    progress?: number;
                    outputName?: string;
                    afterLeaks?: BlankFileItem["afterLeaks"];
                    preserved?: BlankFileItem["preserved"];
                    outputSizeBytes?: number;
                    provenance?: BlankFileItem["provenance"];
                    error?: string;
                  };
                  if (evt.type === "progress" && typeof evt.progress === "number") {
                    updateItem(item.id, (prev) => ({
                      ...prev,
                      progress: evt.progress ?? prev.progress,
                    }));
                  } else if (evt.type === "protected") {
                    updateItem(item.id, (prev) => ({
                      ...prev,
                      status: "protected",
                      provenance: evt.provenance ?? prev.provenance,
                      progress: 100,
                    }));
                  } else if (evt.type === "done") {
                    const finalOutName = evt.outputName ?? item.outputName;
                    updateItem(item.id, (prev) => ({
                      ...prev,
                      status: "cleaned",
                      progress: 100,
                      outputName: finalOutName,
                      afterLeaks: evt.afterLeaks ?? [],
                      preserved: evt.preserved ?? prev.preserved,
                      outputSizeBytes: evt.outputSizeBytes,
                    }));
                    completed.push({
                      id: item.id,
                      jobId: item.jobId,
                      outputName: finalOutName,
                    });
                  } else if (evt.type === "error") {
                    updateItem(item.id, (prev) => ({
                      ...prev,
                      status: "error",
                      error: evt.error ?? "Cleaning failed",
                    }));
                  }
                }
                nl = buffer.indexOf("\n");
              }
            }
          } catch (err) {
            if (controller.signal.aborted) {
              updateItem(item.id, (prev) => ({
                ...prev,
                status: "cancelled",
                error: "Cancelled",
              }));
            } else {
              updateItem(item.id, (prev) => ({
                ...prev,
                status: "error",
                error: err instanceof Error ? err.message : "Cleaning failed",
              }));
            }
          } finally {
            controllersRef.current.delete(item.id);
          }
        }
      }
    );

    await Promise.all(workers);
    setIsRunningBatch(false);

    if (shouldDeliver && settings.autoDownload && completed.length > 0) {
      if (completed.length > 1 && settings.zipBatches) {
        await downloadBatchZip(completed);
      } else {
        for (const c of completed) {
          await downloadSingleItem(c.id, c.jobId, c.outputName);
        }
      }
    }
    return completed;
  }, [
    downloadBatchZip,
    downloadSingleItem,
    files,
    isRunningBatch,
    settings.autoDownload,
    settings.randomFilename,
    settings.zipBatches,
    updateItem,
  ]);

  const handleCleanAllRef = useRef(handleCleanAll);
  const downloadSingleItemRef = useRef(downloadSingleItem);
  const downloadBatchZipRef = useRef(downloadBatchZip);
  const settingsRef = useRef(settings);
  useEffect(() => {
    handleCleanAllRef.current = handleCleanAll;
    downloadSingleItemRef.current = downloadSingleItem;
    downloadBatchZipRef.current = downloadBatchZip;
    settingsRef.current = settings;
  }, [downloadBatchZip, downloadSingleItem, handleCleanAll, settings]);

  const runDriveBulk = useCallback(
    async (choice: "photos" | "videos", retryItems?: DriveListItem[]) => {
      if (driveRunnerRef.current) return;
      const result = driveFolder?.result;
      if (!result && !retryItems) return;

      const targetKind = choice === "photos" ? "image" : "video";
      const chosenItems =
        retryItems ??
        (result?.items.filter((it) => it.kind === targetKind) ?? []);
      if (chosenItems.length === 0) return;

      const waves = planWaves(chosenItems);
      driveCancelledRef.current = false;
      driveRunnerRef.current = true;

      let deliveredCount = retryItems ? (driveFolder?.deliveredCount ?? 0) : 0;
      const allCompleted: Array<{ id: string; jobId: string; outputName: string }> = [];
      const failedItems: Array<{ name: string; reason: string; item?: DriveListItem }> = [];

      setDriveFolder((prev) =>
        prev
          ? {
              ...prev,
              phase: "running",
              choice,
              waveIndex: 1,
              waveTotal: waves.length,
              waveItemDone: 0,
              waveItemTotal: waves[0]?.length ?? 0,
              deliveredCount: 0,
              failedItems: [],
            }
          : prev
      );

      try {
        for (let wIdx = 0; wIdx < waves.length; wIdx++) {
          if (driveCancelledRef.current) break;
          const wave = waves[wIdx];
          if (!wave || wave.length === 0) continue;

          const waveRows: BlankFileItem[] = wave.map((entry) => ({
            id: crypto.randomUUID(),
            name: entry.name,
            outputName: `${entry.name}_clean`,
            sizeBytes: entry.sizeBytes ?? 0,
            ext: entry.ext,
            kind: entry.kind,
            status: "scanning",
            progress: 0,
            leaks: [],
            afterLeaks: [],
            provenance: { isProtected: false, mechanism: null, reason: null },
          }));

          setFiles(waveRows);
          setDriveFolder((prev) =>
            prev
              ? {
                  ...prev,
                  waveIndex: wIdx + 1,
                  waveTotal: waves.length,
                  waveItemDone: 0,
                  waveItemTotal: wave.length,
                }
              : prev
          );

          // 1. Scan wave items with MAX_CONCURRENT_JOBS workers
          const readyItems: BlankFileItem[] = [];
          let scanDone = 0;
          let cursor = 0;
          const scanWorkers = Array.from(
            { length: Math.min(MAX_CONCURRENT_JOBS, wave.length) },
            async () => {
              while (cursor < wave.length) {
                if (driveCancelledRef.current) break;
                const idx = cursor;
                cursor += 1;
                const entry = wave[idx];
                const row = waveRows[idx];
                if (!entry || !row) continue;

                let scanned = await scanDriveItem(row.id, {
                  fileId: entry.id,
                  name: entry.name,
                  mimeType: entry.mimeType,
                  resourceKey: entry.resourceKey,
                });

                if ((!scanned || scanned.status !== "ready") && !driveCancelledRef.current) {
                  await new Promise((r) => setTimeout(r, 1000));
                  if (!driveCancelledRef.current) {
                    updateItem(row.id, (prev) => ({
                      ...prev,
                      status: "scanning",
                      progress: 0,
                      error: undefined,
                    }));
                    scanned = await scanDriveItem(row.id, {
                      fileId: entry.id,
                      name: entry.name,
                      mimeType: entry.mimeType,
                      resourceKey: entry.resourceKey,
                    });
                  }
                }

                scanDone += 1;
                setDriveFolder((prev) =>
                  prev ? { ...prev, waveItemDone: scanDone } : prev
                );

                if (scanned && scanned.status === "ready") {
                  readyItems.push(scanned);
                } else if (!driveCancelledRef.current) {
                  failedItems.push({
                    name: entry.name,
                    reason:
                      scanned?.error ?? "Failed to download or scan",
                    item: entry,
                  });
                }
              }
            }
          );
          await Promise.all(scanWorkers);

          if (driveCancelledRef.current) break;

          // 2. Clean wave items (skip auto-download, handle wave delivery below)
          if (readyItems.length > 0) {
            const completed = await handleCleanAllRef.current({
              items: readyItems,
              deliver: false,
            });

            const completedIdSet = new Set(completed.map((c) => c.id));
            for (const r of readyItems) {
              if (!completedIdSet.has(r.id) && !driveCancelledRef.current) {
                const origItem = wave.find((w) => w.name === r.name);
                failedItems.push({
                  name: r.name,
                  reason: "Cleaning failed",
                  item: origItem,
                });
              }
            }

            if (driveCancelledRef.current) {
              await Promise.all(
                [...allCompleted, ...completed].map((c) =>
                  fetch("/api/cancel", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ jobId: c.jobId }),
                  }).catch(() => {})
                )
              );
              break;
            }

            allCompleted.push(...completed);
          }

          // Clear wave rows so DOM stays small
          setFiles([]);
          setDriveFolder((prev) =>
            prev
              ? {
                  ...prev,
                  deliveredCount: allCompleted.length,
                  failedItems: [...failedItems],
                }
              : prev
          );
        }

        // Deliver all cleaned files from the folder in ONE single ZIP
        if (!driveCancelledRef.current && allCompleted.length > 0) {
          const zipName = retryItems
            ? `blank_drive_${choice}_retry.zip`
            : `blank_drive_${choice}.zip`;
          const deliveredOk = await downloadBatchZipRef.current(
            allCompleted.map((c) => ({ id: c.id, jobId: c.jobId })),
            zipName
          );
          if (deliveredOk) {
            deliveredCount += allCompleted.length;
          } else {
            for (const c of allCompleted) {
              failedItems.push({
                name: c.outputName,
                reason: "ZIP delivery failed",
              });
            }
          }
        } else if (driveCancelledRef.current && allCompleted.length > 0) {
          await Promise.all(
            allCompleted.map((c) =>
              fetch("/api/cancel", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jobId: c.jobId }),
              }).catch(() => {})
            )
          );
        }
      } finally {
        driveRunnerRef.current = false;
      }

      setFiles([]);
      if (driveCancelledRef.current) {
        setDriveFolder((prev) =>
          prev
            ? {
                ...prev,
                phase: "done",
                deliveredCount,
                failedItems: [...failedItems],
              }
            : null
        );
      } else {
        setDriveFolder((prev) =>
          prev
            ? {
                ...prev,
                phase: "done",
                deliveredCount,
                failedItems: [...failedItems],
              }
            : prev
        );
      }
    },
    [driveFolder?.deliveredCount, driveFolder?.result, scanDriveItem, updateItem]
  );

  const handleStopDriveBulk = useCallback(async () => {
    driveCancelledRef.current = true;
    for (const ctrl of controllersRef.current.values()) {
      ctrl.abort();
    }
    const pendingJobs = files.filter((f) => f.jobId);
    await Promise.all(
      pendingJobs.map((f) =>
        fetch("/api/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: f.jobId }),
        }).catch(() => {})
      )
    );
  }, [files]);

  const handleCancelJob = useCallback(
    async (id: string) => {
      controllersRef.current.get(id)?.abort();
      const target = files.find((f) => f.id === id);
      if (target?.jobId) {
        await fetch("/api/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: target.jobId }),
        }).catch(() => {});
      }
      updateItem(id, (prev) => ({
        ...prev,
        status: "cancelled",
        error: "Cancelled",
      }));
    },
    [files, updateItem]
  );

  const handleRemoveFile = useCallback(
    async (id: string) => {
      controllersRef.current.get(id)?.abort();
      const target = files.find((f) => f.id === id);
      setFiles((prev) => prev.filter((f) => f.id !== id));
      if (target?.jobId) {
        await fetch("/api/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: target.jobId }),
        }).catch(() => {});
      }
    },
    [files]
  );

  const handleClearAll = useCallback(async () => {
    driveCancelledRef.current = true;
    for (const ctrl of controllersRef.current.values()) {
      ctrl.abort();
    }
    const toCancel = files.filter((f) => f.jobId);
    setFiles([]);
    setDriveFolder(null);
    setNotice(null);
    await Promise.all(
      toCancel.map((f) =>
        fetch("/api/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: f.jobId }),
        }).catch(() => {})
      )
    );
  }, [files]);

  const handleManualDownload = useCallback(
    (id: string) => {
      const target = files.find((f) => f.id === id);
      if (!target || !target.jobId || target.downloaded) return;
      void downloadSingleItem(target.id, target.jobId, target.outputName);
    },
    [downloadSingleItem, files]
  );

  const updatePointerFromEvent = (clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPointerPos({
      x: clientX - rect.left,
      y: clientY - rect.top,
    });
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
    updatePointerFromEvent(e.clientX, e.clientY);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!isDragOver) setIsDragOver(true);
    updatePointerFromEvent(e.clientX, e.clientY);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);

    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) {
      void ingestFiles(dropped);
      return;
    }

    const droppedUri = e.dataTransfer.getData("text/uri-list").trim();
    if (/^https?:\/\//i.test(droppedUri)) {
      setNotice("URL downloads are disabled. Drop local files only.");
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!isDragOver) return;
    updatePointerFromEvent(e.clientX, e.clientY);
  };

  const readyCount = files.filter((f) => f.status === "ready").length;
  const protectedCount = files.filter((f) => f.status === "protected").length;
  const cleanedPendingDownload = files.filter(
    (f) => f.status === "cleaned" && !f.downloaded && Boolean(f.jobId)
  );

  return (
    <MotionConfig reducedMotion="user">
      <GradientBlur color={[224, 145, 50]} radius={44} opacityDecay={0.05} />

      <main className="relative z-10 flex min-h-dvh w-full flex-col items-center justify-between px-6 py-8 sm:px-8">
        <header className="flex w-full max-w-[720px] items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="text-base font-medium tracking-[-0.015em] text-[var(--ink-primary)]">
              Blank
            </span>
          </div>

          <ModeSwitch
            mode={mode}
            onChange={(next) => {
              setMode(next);
              setNotice(null);
            }}
          />

          <SettingsPopover
            settings={settings}
            onChangeSettings={setSettings}
            binaries={binaries}
          />
        </header>

        <section
          aria-label={mode === "clean" ? "Metadata cleaner" : "Media downloader"}
          className="my-auto w-full max-w-[720px] py-8"
        >
          <BinaryStatusNotice binaries={binaries} />

          {notice ? (
            <div
              role="status"
              className="mb-4 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3 text-xs text-[var(--ink-primary)]"
            >
              {notice}
            </div>
          ) : null}

          <div
            ref={surfaceRef}
            onDragEnter={mode === "clean" ? handleDragEnter : undefined}
            onDragOver={mode === "clean" ? handleDragOver : undefined}
            onDragLeave={mode === "clean" ? handleDragLeave : undefined}
            onDrop={mode === "clean" ? handleDrop : undefined}
            onPointerMove={mode === "clean" ? handlePointerMove : undefined}
          >
            <GlassSurface
              isDragOver={mode === "clean" && isDragOver}
              pointerX={pointerPos.x}
              pointerY={pointerPos.y}
              className="w-full p-8 sm:p-10"
            >
              {mode !== "clean" ? (
                <DownloaderWorkspace
                  mode={mode}
                  saveFolder={settings.saveFolder}
                  randomFilename={settings.randomFilename}
                  onChangeSaveFolder={(folder) =>
                    setSettings((prev) => ({ ...prev, saveFolder: folder }))
                  }
                  onLinkPaste={() => {}}
                  onProgressChange={setDownloadProgress}
                  onBinariesUpdated={setBinaries}
                />
              ) : (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={ACCEPT_ATTRIBUTE}
                    onChange={(e) => {
                      const chosen = Array.from(e.target.files ?? []);
                      e.target.value = "";
                      void ingestFiles(chosen);
                    }}
                    className="sr-only"
                    aria-label="Choose files to inspect"
                  />

                  {driveFolder ? (
                    <div className="space-y-6">
                      {/* Header row */}
                      <div className="flex items-center justify-between gap-4 border-b border-white/10 pb-4">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-white/12 bg-white/[0.04] text-[var(--ink-primary)]">
                            <DriveFolderIcon className="h-5 w-5" />
                          </div>
                          <div className="min-w-0">
                            <h1 className="truncate text-base font-medium text-[var(--ink-primary)]">
                              {driveFolder.result?.folderName ?? "Google Drive folder"}
                            </h1>
                            <div className="font-mono-meta text-xs text-[var(--ink-muted)]">
                              drive.google.com
                            </div>
                          </div>
                        </div>
                      </div>

                      {driveFolder.phase === "exploring" ? (
                        <div className="space-y-4 py-4">
                          <div
                            role="status"
                            aria-live="polite"
                            className="flex items-baseline justify-between gap-4 text-sm"
                          >
                            <span className="text-[var(--ink-primary)]">
                              Exploring folder
                            </span>
                            <span className="font-mono-meta text-xs text-[var(--ink-secondary)]">
                              found: {driveFolder.found}
                            </span>
                          </div>
                          <div className="relative h-px w-full overflow-hidden bg-white/10">
                            <motion.div
                              aria-hidden="true"
                              className="h-full w-1/3 bg-[var(--accent)]"
                              animate={{ x: ["-100%", "300%"] }}
                              transition={{
                                duration: 1.6,
                                ease: "easeInOut",
                                repeat: Infinity,
                              }}
                            />
                          </div>
                          <div className="flex justify-start pt-2">
                            <button
                              type="button"
                              onClick={() => void handleClearAll()}
                              className="h-8 rounded-lg px-3 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.05] hover:text-[var(--ink-primary)]"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {driveFolder.phase === "choose" && driveFolder.result ? (
                        <div className="space-y-5">
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            <motion.button
                              type="button"
                              disabled={driveFolder.result.photos === 0}
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.22, ease: "easeOut" }}
                              whileTap={
                                driveFolder.result.photos > 0
                                  ? {
                                      scale: 0.985,
                                      transition: {
                                        type: "spring",
                                        stiffness: 420,
                                        damping: 28,
                                      },
                                    }
                                  : undefined
                              }
                              onClick={() => void runDriveBulk("photos")}
                              className={`flex flex-col items-start rounded-2xl border p-5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-colors ${
                                driveFolder.result.photos === 0
                                  ? "cursor-not-allowed border-white/12 bg-white/[0.04] opacity-40"
                                  : "border-white/12 bg-white/[0.04] hover:border-white/20 hover:bg-white/[0.07] active:border-[var(--accent-border)] active:bg-[var(--accent-soft)]"
                              }`}
                            >
                              <PhotoTileIcon className="h-5 w-5 text-[var(--ink-secondary)]" />
                              <span className="mt-4 text-sm font-medium text-[var(--ink-primary)]">
                                Photos
                              </span>
                              <span className="font-mono-meta mt-1 text-3xl tracking-tight text-[var(--ink-primary)]">
                                {driveFolder.result.photos}
                              </span>
                              <span className="mt-2 text-xs text-[var(--ink-muted)]">
                                jpg, png, webp, heic
                              </span>
                            </motion.button>

                            <motion.button
                              type="button"
                              disabled={driveFolder.result.videos === 0}
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{
                                duration: 0.22,
                                delay: 0.04,
                                ease: "easeOut",
                              }}
                              whileTap={
                                driveFolder.result.videos > 0
                                  ? {
                                      scale: 0.985,
                                      transition: {
                                        type: "spring",
                                        stiffness: 420,
                                        damping: 28,
                                      },
                                    }
                                  : undefined
                              }
                              onClick={() => void runDriveBulk("videos")}
                              className={`flex flex-col items-start rounded-2xl border p-5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-colors ${
                                driveFolder.result.videos === 0
                                  ? "cursor-not-allowed border-white/12 bg-white/[0.04] opacity-40"
                                  : "border-white/12 bg-white/[0.04] hover:border-white/20 hover:bg-white/[0.07] active:border-[var(--accent-border)] active:bg-[var(--accent-soft)]"
                              }`}
                            >
                              <VideoTileIcon className="h-5 w-5 text-[var(--ink-secondary)]" />
                              <span className="mt-4 text-sm font-medium text-[var(--ink-primary)]">
                                Videos
                              </span>
                              <span className="font-mono-meta mt-1 text-3xl tracking-tight text-[var(--ink-primary)]">
                                {driveFolder.result.videos}
                              </span>
                              <span className="mt-2 text-xs text-[var(--ink-muted)]">
                                mp4, mov, mkv
                              </span>
                            </motion.button>
                          </div>

                          {driveFolder.result.skipped > 0 ? (
                            <div className="font-mono-meta text-xs text-[var(--ink-muted)]">
                              {driveFolder.result.skipped} other files skipped
                            </div>
                          ) : null}

                          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-4">
                            <button
                              type="button"
                              onClick={() => void handleClearAll()}
                              className="h-8 rounded-lg px-3 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.05] hover:text-[var(--ink-primary)]"
                            >
                              Cancel
                            </button>
                            <span className="text-xs text-[var(--ink-muted)]">
                              Nothing downloads until you choose.
                            </span>
                          </div>
                        </div>
                      ) : null}

                      {driveFolder.phase === "running" ? (
                        <div className="space-y-4">
                          <div className="rounded-2xl border border-white/12 bg-white/[0.04] p-5">
                            <div
                              role="status"
                              aria-live="polite"
                              className="flex flex-wrap items-center justify-between gap-3"
                            >
                              <div className="flex flex-wrap items-baseline gap-3 font-mono-meta text-xs">
                                <span className="text-sm font-medium text-[var(--ink-primary)]">
                                  Batch {driveFolder.waveIndex ?? 1} of{" "}
                                  {driveFolder.waveTotal ?? 1}
                                </span>
                                <span className="text-[var(--ink-secondary)]">
                                  Cleaning {driveFolder.waveItemDone ?? 0} of{" "}
                                  {driveFolder.waveItemTotal ?? 0}
                                </span>
                                <span className="text-[var(--ink-muted)]">
                                  {driveFolder.deliveredCount ?? 0} delivered
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleStopDriveBulk()}
                                className="h-8 rounded-lg px-3 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.05] hover:text-[var(--ink-primary)]"
                              >
                                Stop
                              </button>
                            </div>

                            <div className="mt-4 h-[2px] w-full overflow-hidden rounded-full bg-white/10">
                              <motion.div
                                className="h-full rounded-full bg-[var(--accent)]"
                                initial={{ width: "0%" }}
                                animate={{
                                  width: `${Math.min(
                                    100,
                                    Math.round(
                                      ((((driveFolder.waveIndex ?? 1) - 1) +
                                        (driveFolder.waveItemTotal
                                          ? (driveFolder.waveItemDone ?? 0) /
                                            driveFolder.waveItemTotal
                                          : 0)) /
                                        Math.max(1, driveFolder.waveTotal ?? 1)) *
                                        100
                                    )
                                  )}%`,
                                }}
                                transition={{
                                  type: "spring",
                                  stiffness: 260,
                                  damping: 30,
                                }}
                              />
                            </div>
                          </div>

                          {files.length > 0 ? (
                            <ul
                              className="max-h-[42vh] space-y-3 overflow-y-auto pr-1"
                              aria-label="Current wave files"
                            >
                              <AnimatePresence initial={false}>
                                {files.map((item) => (
                                  <FileRow
                                    key={item.id}
                                    item={item}
                                    onRemove={(id) => void handleRemoveFile(id)}
                                    onCancel={(id) => void handleCancelJob(id)}
                                    onDownload={handleManualDownload}
                                  />
                                ))}
                              </AnimatePresence>
                            </ul>
                          ) : null}
                        </div>
                      ) : null}

                      {driveFolder.phase === "done" ? (
                        <div className="space-y-4">
                          <div className="flex items-start justify-between gap-4 rounded-2xl border border-white/12 bg-white/[0.04] p-5">
                            <div className="flex items-start gap-3">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]">
                                <CheckIcon className="h-4 w-4" />
                              </div>
                              <div>
                                <div className="text-sm font-medium text-[var(--ink-primary)]">
                                  {driveFolder.deliveredCount ?? 0} cleaned and delivered
                                  {(driveFolder.failedItems?.length ?? 0) > 0
                                    ? `, ${driveFolder.failedItems?.length ?? 0} failed`
                                    : ""}
                                </div>
                                {(driveFolder.failedItems?.length ?? 0) > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDriveFolder((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              failedExpanded: !prev.failedExpanded,
                                            }
                                          : prev
                                      )
                                    }
                                    className="mt-2 inline-flex items-center gap-1 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                                  >
                                    <ChevronDownIcon
                                      className={`h-3.5 w-3.5 transition-transform ${
                                        driveFolder.failedExpanded ? "rotate-180" : ""
                                      }`}
                                    />
                                    Show failed items
                                  </button>
                                ) : null}
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {(driveFolder.failedItems?.some((fi) => fi.item) ?? false) &&
                              driveFolder.choice ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const retryList = (driveFolder.failedItems ?? [])
                                      .map((fi) => fi.item)
                                      .filter((it): it is DriveListItem => Boolean(it));
                                    if (retryList.length > 0 && driveFolder.choice) {
                                      void runDriveBulk(driveFolder.choice, retryList);
                                    }
                                  }}
                                  className="h-8 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
                                >
                                  Retry failed (
                                  {
                                    (driveFolder.failedItems ?? []).filter((fi) =>
                                      Boolean(fi.item)
                                    ).length
                                  }
                                  )
                                </button>
                              ) : null}

                              <button
                                type="button"
                                onClick={() => {
                                  setDriveFolder(null);
                                  setFiles([]);
                                }}
                                className="h-8 rounded-lg px-3 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.05] hover:text-[var(--ink-primary)]"
                              >
                                Close
                              </button>
                            </div>
                          </div>

                          {driveFolder.failedExpanded &&
                          (driveFolder.failedItems?.length ?? 0) > 0 ? (
                            <ul className="max-h-40 space-y-1.5 overflow-y-auto rounded-2xl border border-white/10 bg-black/30 p-3 text-xs">
                              {driveFolder.failedItems?.map((fi, idx) => (
                                <li
                                  key={`${fi.name}-${idx}`}
                                  className="flex items-baseline justify-between gap-3 text-[var(--ink-secondary)]"
                                >
                                  <span className="truncate text-[var(--ink-primary)]">
                                    {fi.name}
                                  </span>
                                  <span className="font-mono-meta shrink-0 text-[var(--ink-muted)]">
                                    {fi.reason}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}

                      {driveFolder.phase === "error" ? (
                        <div className="space-y-4 rounded-2xl border border-red-400/30 bg-white/[0.04] p-5">
                          <div className="flex items-start gap-3">
                            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                            <p className="text-sm text-[var(--ink-secondary)]">
                              {driveFolder.error ?? "Could not access Google Drive folder."}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void startDriveFolderFlow(driveFolder.url)}
                              className="h-8 rounded-lg border border-white/15 px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-white/[0.06]"
                            >
                              Try again
                            </button>
                            <button
                              type="button"
                              onClick={() => setDriveFolder(null)}
                              className="h-8 rounded-lg px-3 text-xs font-medium text-[var(--ink-muted)] hover:bg-white/[0.05] hover:text-[var(--ink-primary)]"
                            >
                              Close
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : files.length === 0 ? (
                <div className="flex flex-col items-center py-8 text-center sm:py-12">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/12 bg-white/[0.04] text-[var(--ink-primary)]">
                    <DropApertureIcon className="h-6 w-6" />
                  </div>

                  <h1 className="mt-6 text-xl font-medium tracking-[-0.02em] text-[var(--ink-primary)]">
                    {isDragOver
                      ? "Release to inspect metadata"
                      : "Drop files to strip metadata"}
                  </h1>

                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="h-10 rounded-xl bg-[var(--accent)] px-5 text-sm font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)]"
                    >
                      Choose files
                    </button>
                    <span className="font-mono-meta rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-[var(--ink-secondary)]">
                      Paste Ctrl+V
                    </span>
                  </div>
                </div>
              ) : (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.2 }}
                  className="space-y-6"
                >
                  <div className="flex items-center justify-between gap-4 border-b border-white/10 pb-4">
                    <div className="flex items-baseline gap-3">
                      <h1 className="text-base font-medium text-[var(--ink-primary)]">
                        {files.length} {files.length === 1 ? "file" : "files"}
                      </h1>
                      <span className="font-mono-meta text-xs text-[var(--ink-muted)]">
                        {readyCount} ready
                        {protectedCount > 0 ? `, ${protectedCount} protected` : ""}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="h-8 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-white/20 hover:text-[var(--ink-primary)]"
                      >
                        Add files
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleClearAll()}
                        className="h-8 rounded-lg px-3 text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-white/[0.05] hover:text-[var(--ink-primary)]"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <ul
                    className="max-h-[52vh] space-y-3 overflow-y-auto pr-1"
                    aria-label="Queued files"
                  >
                    <AnimatePresence initial={false}>
                      {files.map((item) => (
                        <FileRow
                          key={item.id}
                          item={item}
                          onRemove={(id) => void handleRemoveFile(id)}
                          onCancel={(id) => void handleCancelJob(id)}
                          onDownload={handleManualDownload}
                        />
                      ))}
                    </AnimatePresence>
                  </ul>

                  <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-4">
                    <span className="text-xs text-[var(--ink-muted)]">
                      Writes new{" "}
                      <span className="font-mono-meta text-[var(--ink-secondary)]">
                        _clean
                      </span>{" "}
                      files. Originals never modified.
                    </span>

                    <div className="flex items-center gap-2">
                      {cleanedPendingDownload.length > 1 && settings.zipBatches ? (
                        <button
                          type="button"
                          onClick={() =>
                            void downloadBatchZip(
                              cleanedPendingDownload.flatMap((f) =>
                                f.jobId ? [{ id: f.id, jobId: f.jobId }] : []
                              )
                            )
                          }
                          className="h-10 rounded-xl border border-white/15 bg-white/[0.04] px-4 text-sm font-medium text-[var(--ink-primary)] transition-colors hover:bg-white/[0.08]"
                        >
                          Download ZIP
                        </button>
                      ) : null}

                      <button
                        type="button"
                        disabled={readyCount === 0 || isRunningBatch}
                        onClick={() => void handleCleanAll()}
                        className="h-10 rounded-xl bg-[var(--accent)] px-6 text-sm font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {isRunningBatch ? "Cleaning..." : "Clean"}
                      </button>
                    </div>
                  </div>
                </motion.div>
              )}
                </>
              )}
            </GlassSurface>
          </div>
        </section>

        <div aria-hidden="true" className="h-8 w-full max-w-[720px]" />
      </main>
    </MotionConfig>
  );
}
