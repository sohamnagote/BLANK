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
import { DropApertureIcon } from "./Icons";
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

  const ingestUrlsInCleanMode = useCallback(
    async (urls: string[]) => {
      const valid = urls.map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u));
      if (valid.length === 0) return;
      setNotice(null);

      const pending = valid.map((url) => {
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
    },
    [scanUrlItem]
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
    async (itemId: string, jobId: string, outputName: string) => {
      const res = await fetch(
        `/api/download?jobId=${encodeURIComponent(jobId)}`
      );
      if (!res.ok) return;
      const blob = await res.blob();
      triggerBlobDownload(blob, outputName);
      updateItem(itemId, (prev) => ({ ...prev, downloaded: true }));
    },
    [updateItem]
  );

  const downloadBatchZip = useCallback(
    async (items: Array<{ id: string; jobId: string }>) => {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobIds: items.map((i) => i.jobId) }),
      });
      if (!res.ok) return;
      const blob = await res.blob();
      triggerBlobDownload(blob, "blank_cleaned.zip");
      const idSet = new Set(items.map((i) => i.id));
      setFiles((prev) =>
        prev.map((f) => (idSet.has(f.id) ? { ...f, downloaded: true } : f))
      );
    },
    []
  );

  const handleCleanAll = useCallback(async () => {
    const candidates = files.filter(
      (f) => f.status === "ready" && Boolean(f.jobId)
    );
    if (candidates.length === 0 || isRunningBatch) return;

    setIsRunningBatch(true);
    setNotice(null);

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

    if (settings.autoDownload && completed.length > 0) {
      if (completed.length > 1 && settings.zipBatches) {
        await downloadBatchZip(completed);
      } else {
        for (const c of completed) {
          await downloadSingleItem(c.id, c.jobId, c.outputName);
        }
      }
    }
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
    for (const ctrl of controllersRef.current.values()) {
      ctrl.abort();
    }
    const toCancel = files.filter((f) => f.jobId);
    setFiles([]);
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

                  {files.length === 0 ? (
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
