"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatBytes } from "@/lib/formats";
import type {
  BinaryCheckResult,
  DownloadHistoryItem,
  DownloadJobItem,
  MediaProbeResult,
  VideoQualityTier,
} from "@/lib/types";
import { CheckIcon, CloseIcon, DownloadIcon } from "./Icons";

interface DownloaderWorkspaceProps {
  mode: "video" | "mp3";
  saveFolder: string;
  randomFilename: boolean;
  onChangeSaveFolder: (folder: string) => void;
  onLinkPaste: () => void;
  onProgressChange: (progress: number) => void;
  onBinariesUpdated: (binaries: BinaryCheckResult[]) => void;
}

const HISTORY_KEY = "blank.download.history.v1";
const MAX_CONCURRENT_DOWNLOADS = 2;

function formatDuration(seconds: number | null): string {
  if (!seconds || !Number.isFinite(seconds)) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function DownloaderWorkspace({
  mode,
  saveFolder,
  randomFilename,
  onChangeSaveFolder,
  onLinkPaste,
  onProgressChange,
  onBinariesUpdated,
}: DownloaderWorkspaceProps) {
  const [inputText, setInputText] = useState("");
  const [jobs, setJobs] = useState<DownloadJobItem[]>([]);
  const [history, setHistory] = useState<DownloadHistoryItem[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      return raw ? (JSON.parse(raw) as DownloadHistoryItem[]) : [];
    } catch {
      return [];
    }
  });
  const [updatingYtDlp, setUpdatingYtDlp] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const activeCountRef = useRef(0);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 40)));
    } catch {
      // Ignore storage quota errors.
    }
  }, [history]);

  // Report aggregate progress to background WebGL amber light
  useEffect(() => {
    const active = jobs.filter((j) => j.status === "downloading");
    if (active.length === 0) {
      onProgressChange(0);
      return;
    }
    const avg =
      active.reduce((sum, j) => sum + j.progress, 0) / active.length / 100;
    onProgressChange(avg);
  }, [jobs, onProgressChange]);

  const updateJob = useCallback(
    (id: string, updater: (prev: DownloadJobItem) => DownloadJobItem) => {
      setJobs((prev) => prev.map((j) => (j.id === id ? updater(j) : j)));
    },
    []
  );

  const executeDownload = useCallback(
    async (job: DownloadJobItem) => {
      const controller = new AbortController();
      controllersRef.current.set(job.id, controller);
      activeCountRef.current += 1;

      updateJob(job.id, (prev) => ({
        ...prev,
        status: "downloading",
        progress: 0,
        speed: null,
        eta: null,
        error: undefined,
        errorKind: undefined,
      }));

      try {
        const res = await fetch("/api/download-media/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jobId: job.id,
            url: job.url,
            mode: job.mode,
            quality: job.quality,
            title: job.probe?.title,
            saveFolder,
            randomFilename,
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const err = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          updateJob(job.id, (prev) => ({
            ...prev,
            status: "error",
            error: err?.error ?? "Download failed",
          }));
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
                progress?: number;
                speed?: string | null;
                eta?: string | null;
                outputPath?: string;
                outputName?: string;
                error?: string;
                errorKind?: DownloadJobItem["errorKind"];
              };
              if (evt.type === "progress") {
                updateJob(job.id, (prev) => ({
                  ...prev,
                  progress: evt.progress ?? prev.progress,
                  speed: evt.speed ?? prev.speed,
                  eta: evt.eta ?? prev.eta,
                }));
              } else if (evt.type === "done" && evt.outputPath) {
                const outPath = evt.outputPath;
                const outName = evt.outputName ?? outPath;
                updateJob(job.id, (prev) => ({
                  ...prev,
                  status: "completed",
                  progress: 100,
                  outputPath: outPath,
                  outputName: outName,
                }));
                setHistory((prev) => [
                  {
                    id: crypto.randomUUID(),
                    url: job.url,
                    title: job.probe?.title ?? outName,
                    creator: job.probe?.creator ?? null,
                    platform: job.probe?.platform ?? "Link",
                    mode: job.mode,
                    quality: job.quality,
                    outputPath: outPath,
                    outputName: outName,
                    completedAt: Date.now(),
                  },
                  ...prev,
                ]);
              } else if (evt.type === "error") {
                updateJob(job.id, (prev) => ({
                  ...prev,
                  status:
                    evt.errorKind === "cancelled" || evt.error === "Cancelled"
                      ? "cancelled"
                      : "error",
                  error: evt.error ?? "Download failed",
                  errorKind: evt.errorKind,
                }));
              }
            }
            nl = buf.indexOf("\n");
          }
        }
      } catch (err) {
        if (controller.signal.aborted) {
          updateJob(job.id, (prev) => ({
            ...prev,
            status: "cancelled",
            error: "Cancelled",
          }));
        } else {
          updateJob(job.id, (prev) => ({
            ...prev,
            status: "error",
            error: err instanceof Error ? err.message : "Download failed",
          }));
        }
      } finally {
        controllersRef.current.delete(job.id);
        activeCountRef.current = Math.max(0, activeCountRef.current - 1);
      }
    },
    [randomFilename, saveFolder, updateJob]
  );

  // Pump queued jobs up to MAX_CONCURRENT_DOWNLOADS
  useEffect(() => {
    if (activeCountRef.current >= MAX_CONCURRENT_DOWNLOADS) return;
    const queued = jobs.filter((j) => j.status === "queued");
    const slots = MAX_CONCURRENT_DOWNLOADS - activeCountRef.current;
    for (const job of queued.slice(0, slots)) {
      void executeDownload(job);
    }
  }, [executeDownload, jobs]);

  const probeAndAddUrls = useCallback(
    async (urls: string[]) => {
      const cleaned = urls.map((u) => u.trim()).filter(Boolean);
      if (cleaned.length === 0) return;

      const newJobs: DownloadJobItem[] = cleaned.map((url) => ({
        id: crypto.randomUUID(),
        url,
        mode,
        quality: "best",
        status: "probing",
        progress: 0,
        speed: null,
        eta: null,
      }));

      setJobs((prev) => [...newJobs, ...prev]);

      await Promise.all(
        newJobs.map(async (job) => {
          try {
            const res = await fetch("/api/download-media/probe", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ url: job.url }),
            });
            const data = (await res.json()) as {
              probe?: MediaProbeResult;
              error?: string;
              errorKind?: DownloadJobItem["errorKind"];
            };
            if (!res.ok || !data.probe) {
              updateJob(job.id, (prev) => ({
                ...prev,
                status: "error",
                error: data.error ?? "Failed to inspect link",
                errorKind: data.errorKind ?? "unknown",
              }));
              return;
            }

            const probe = data.probe;
            if (probe.isPlaylist) {
              updateJob(job.id, (prev) => ({
                ...prev,
                probe,
                status: "confirm-playlist",
              }));
            } else {
              updateJob(job.id, (prev) => ({
                ...prev,
                probe,
                quality: probe.qualities[0]?.tier ?? "best",
                status: "ready",
              }));
            }
          } catch (err) {
            updateJob(job.id, (prev) => ({
              ...prev,
              status: "error",
              error: err instanceof Error ? err.message : "Probe failed",
            }));
          }
        })
      );
    },
    [mode, updateJob]
  );

  const handleSubmitInput = useCallback(() => {
    const lines = inputText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    setInputText("");
    void probeAndAddUrls(lines);
  }, [inputText, probeAndAddUrls]);

  const handleConfirmPlaylist = useCallback(
    (job: DownloadJobItem) => {
      const entries = job.probe?.playlistEntries ?? [];
      setJobs((prev) => prev.filter((j) => j.id !== job.id));
      if (entries.length > 0) {
        const queuedItems: DownloadJobItem[] = entries.map((entry) => ({
          id: crypto.randomUUID(),
          url: entry.url,
          mode: job.mode,
          quality: job.quality,
          status: "queued",
          progress: 0,
          speed: null,
          eta: null,
          probe: {
            url: entry.url,
            platform: job.probe?.platform ?? "Playlist",
            isPlaylist: false,
            title: entry.title,
            creator: job.probe?.creator ?? null,
            durationSeconds: entry.durationSeconds,
            thumbnailUrl: job.probe?.thumbnailUrl ?? null,
            qualities: [{ tier: "best", label: "Best", height: null, sizeBytes: null }],
          },
        }));
        setJobs((prev) => [...queuedItems, ...prev]);
      }
    },
    []
  );

  const handleCancel = useCallback(
    async (id: string) => {
      controllersRef.current.get(id)?.abort();
      await fetch("/api/download-media/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: id }),
      }).catch(() => {});
      updateJob(id, (prev) => ({
        ...prev,
        status: "cancelled",
        error: "Cancelled",
      }));
    },
    [updateJob]
  );

  const handleReveal = useCallback(async (filePath: string) => {
    await fetch("/api/download-media/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePath }),
    }).catch(() => {});
  }, []);

  const handlePickFolder = useCallback(async () => {
    const res = await fetch("/api/download-media/pick-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentFolder: saveFolder }),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { folder?: string | null };
    if (data.folder) {
      onChangeSaveFolder(data.folder);
    }
  }, [onChangeSaveFolder, saveFolder]);

  const handleUpdateYtDlp = useCallback(async () => {
    setUpdatingYtDlp(true);
    setUpdateMsg(null);
    try {
      const res = await fetch("/api/download-media/update-ytdlp", {
        method: "POST",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        binaries?: BinaryCheckResult[];
      };
      setUpdateMsg(data.message ?? (data.ok ? "yt-dlp updated" : "Update failed"));
      if (data.binaries) {
        onBinariesUpdated(data.binaries);
      }
    } finally {
      setUpdatingYtDlp(false);
    }
  }, [onBinariesUpdated]);

  const readyJobs = jobs.filter((j) => j.status === "ready");

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-base font-medium text-[var(--ink-primary)]">
            {mode === "video" ? "Download public video" : "Extract MP3 audio"}
          </h1>
          <span className="font-mono-meta text-xs text-[var(--ink-muted)]">
            {mode === "mp3" ? "VBR 0 · Cover + Tags" : "Prefer MP4 (H.264 + AAC)"}
          </span>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <textarea
            rows={2}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onPaste={(e) => {
              onLinkPaste();
              const text = e.clipboardData.getData("text/plain").trim();
              if (
                text &&
                !inputText.trim() &&
                !text.includes("\n") &&
                /^https?:\/\//i.test(text)
              ) {
                e.preventDefault();
                void probeAndAddUrls([text]);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmitInput();
              }
            }}
            placeholder="Paste a public link (or one link per line for batch)"
            aria-label="Public media URL input"
            className="font-mono-meta w-full flex-1 resize-none rounded-xl border border-white/12 bg-black/35 px-4 py-3 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent-border)] focus:outline-none"
          />

          <button
            type="button"
            disabled={!inputText.trim()}
            onClick={handleSubmitInput}
            className="h-10 shrink-0 rounded-xl bg-[var(--accent)] px-5 text-sm font-medium text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Inspect
          </button>
        </div>

        {/* Save folder selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 text-[var(--ink-muted)]">Save to</span>
            <input
              type="text"
              value={saveFolder}
              onChange={(e) => onChangeSaveFolder(e.target.value)}
              aria-label="Save folder path"
              className="font-mono-meta min-w-0 flex-1 bg-transparent text-[var(--ink-secondary)] focus:text-[var(--ink-primary)] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void handlePickFolder()}
            className="shrink-0 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-[var(--ink-secondary)] transition-colors hover:border-white/20 hover:text-[var(--ink-primary)]"
          >
            Choose folder
          </button>
        </div>
      </div>

      {updateMsg ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 font-mono-meta text-xs text-[var(--ink-secondary)]">
          {updateMsg}
        </div>
      ) : null}

      {/* Active / Probed Jobs */}
      {jobs.length > 0 ? (
        <div className="space-y-3">
          {readyJobs.length > 1 ? (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() =>
                  setJobs((prev) =>
                    prev.map((j) =>
                      j.status === "ready" ? { ...j, status: "queued" } : j
                    )
                  )
                }
                className="h-8 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                Download all ({readyJobs.length})
              </button>
            </div>
          ) : null}

          <ul className="max-h-[44vh] space-y-3 overflow-y-auto pr-1">
            <AnimatePresence initial={false}>
              {jobs.map((job) => (
                <motion.li
                  key={job.id}
                  layout
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ type: "spring", stiffness: 360, damping: 32 }}
                  className="rounded-2xl border border-white/[0.08] bg-[var(--glass-row)] p-4"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      {job.probe?.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`/api/download-media/thumb?url=${encodeURIComponent(
                            job.probe.thumbnailUrl
                          )}`}
                          alt=""
                          className="h-14 w-24 shrink-0 rounded-lg border border-white/10 object-cover"
                        />
                      ) : null}

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-meta rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]">
                            {job.probe?.platform ?? "Link"}
                          </span>
                          <span className="truncate text-sm font-medium text-[var(--ink-primary)]">
                            {job.probe?.title ?? job.url}
                          </span>
                        </div>

                        {job.probe ? (
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-meta text-xs text-[var(--ink-muted)]">
                            {job.probe.creator ? (
                              <span>{job.probe.creator}</span>
                            ) : null}
                            {job.probe.durationSeconds ? (
                              <span>
                                {formatDuration(job.probe.durationSeconds)}
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        {job.status === "probing" ? (
                          <div className="mt-2 font-mono-meta text-xs text-[var(--ink-secondary)]">
                            Fetching metadata...
                          </div>
                        ) : null}

                        {/* Playlist confirmation */}
                        {job.status === "confirm-playlist" && job.probe ? (
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-xs">
                            <span className="text-[var(--ink-primary)]">
                              Playlist detected ({job.probe.playlistCount ?? 0} items). Confirm before queuing.
                            </span>
                            <button
                              type="button"
                              onClick={() => handleConfirmPlaylist(job)}
                              className="rounded-lg bg-[var(--accent)] px-3 py-1 font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                            >
                              Queue {job.probe.playlistCount ?? 0} items
                            </button>
                          </div>
                        ) : null}

                        {/* Ready state: quality selector (Video) or MP3 badge + Download */}
                        {job.status === "ready" && job.probe ? (
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                            {job.mode === "video" ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {job.probe.qualities.map((q) => {
                                  const selected = job.quality === q.tier;
                                  return (
                                    <button
                                      key={q.tier}
                                      type="button"
                                      onClick={() =>
                                        updateJob(job.id, (prev) => ({
                                          ...prev,
                                          quality: q.tier as VideoQualityTier,
                                        }))
                                      }
                                      className={`font-mono-meta rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                                        selected
                                          ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--ink-primary)]"
                                          : "border-white/10 bg-white/[0.03] text-[var(--ink-secondary)] hover:border-white/20"
                                      }`}
                                    >
                                      {q.label}
                                      {q.sizeBytes
                                        ? ` · ${formatBytes(q.sizeBytes)}`
                                        : ""}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <span className="font-mono-meta text-xs text-[var(--ink-secondary)]">
                                MP3 · Best VBR · Title, Artist & Cover
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                updateJob(job.id, (prev) => ({
                                  ...prev,
                                  status: "queued",
                                }))
                              }
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                            >
                              <DownloadIcon className="h-3.5 w-3.5" />
                              Download
                            </button>
                          </div>
                        ) : null}

                        {/* Downloading progress */}
                        {(job.status === "downloading" || job.status === "queued") ? (
                          <div className="mt-3 space-y-1.5">
                            <div className="flex items-center justify-between font-mono-meta text-xs">
                              <span className="text-[var(--ink-secondary)]">
                                {job.status === "queued"
                                  ? "Queued"
                                  : [
                                      `${job.progress}%`,
                                      job.speed,
                                      job.eta ? `ETA ${job.eta}` : null,
                                    ]
                                      .filter(Boolean)
                                      .join(" · ")}
                              </span>
                            </div>
                            <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full w-full origin-left rounded-full bg-[var(--accent)] transition-transform duration-200"
                                style={{
                                  transform: `scaleX(${Math.max(
                                    0.04,
                                    job.progress / 100
                                  )})`,
                                }}
                              />
                            </div>
                          </div>
                        ) : null}

                        {/* Completed */}
                        {job.status === "completed" && job.outputPath ? (
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-1.5 text-[var(--ink-primary)]">
                              <CheckIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                              <span className="font-mono-meta truncate">
                                {job.outputName}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (job.outputPath) {
                                  void handleReveal(job.outputPath);
                                }
                              }}
                              className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-[var(--ink-secondary)] hover:border-white/20 hover:text-[var(--ink-primary)]"
                            >
                              Show in folder
                            </button>
                          </div>
                        ) : null}

                        {/* Error / Cancelled */}
                        {(job.status === "error" || job.status === "cancelled") &&
                        job.error ? (
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/12 bg-black/30 px-3 py-2 text-xs">
                            <span className="text-[var(--ink-secondary)]">
                              {job.error}
                            </span>
                            <div className="flex items-center gap-2">
                              {job.errorKind === "outdated" ? (
                                <button
                                  type="button"
                                  disabled={updatingYtDlp}
                                  onClick={() => void handleUpdateYtDlp()}
                                  className="rounded-lg bg-[var(--accent)] px-2.5 py-1 font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                                >
                                  {updatingYtDlp ? "Updating..." : "Update yt-dlp"}
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => {
                                  if (job.probe) {
                                    updateJob(job.id, (prev) => ({
                                      ...prev,
                                      status: "queued",
                                      error: undefined,
                                    }));
                                  } else {
                                    setJobs((prev) =>
                                      prev.filter((j) => j.id !== job.id)
                                    );
                                    void probeAndAddUrls([job.url]);
                                  }
                                }}
                                className="rounded-lg border border-white/15 px-2.5 py-1 text-[var(--ink-primary)] hover:bg-white/[0.06]"
                              >
                                Retry
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {job.status === "downloading" || job.status === "queued" ? (
                        <button
                          type="button"
                          onClick={() => void handleCancel(job.id)}
                          className="h-8 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        >
                          Cancel
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-label="Remove item"
                          onClick={() =>
                            setJobs((prev) => prev.filter((j) => j.id !== job.id))
                          }
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-white/[0.06] hover:text-[var(--ink-primary)]"
                        >
                          <CloseIcon className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </div>
      ) : null}

      {/* Local Download History */}
      {history.length > 0 ? (
        <div className="border-t border-white/10 pt-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--ink-secondary)]">
              Recent downloads ({history.length})
            </span>
            <button
              type="button"
              onClick={() => setHistory([])}
              className="text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              Clear
            </button>
          </div>
          <ul className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
            {history.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[var(--ink-primary)]">
                    {item.title}
                  </div>
                  <div className="font-mono-meta text-[11px] text-[var(--ink-muted)]">
                    {item.platform} · {item.mode.toUpperCase()} · {item.outputName}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleReveal(item.outputPath)}
                  className="shrink-0 rounded-lg border border-white/10 px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  Show in folder
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
