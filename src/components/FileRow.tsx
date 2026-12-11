"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useState } from "react";
import { formatBytes } from "@/lib/formats";
import type { BlankFileItem } from "@/lib/types";
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  DownloadIcon,
  MediaKindIcon,
  ShieldIcon,
} from "./Icons";

interface FileRowProps {
  item: BlankFileItem;
  onRemove: (id: string) => void;
  onCancel: (id: string) => void;
  onDownload: (id: string) => void;
}

const ROW_SPRING = {
  type: "spring" as const,
  stiffness: 360,
  damping: 32,
  mass: 0.85,
};

export function FileRow({
  item,
  onRemove,
  onCancel,
  onDownload,
}: FileRowProps) {
  const [showDiff, setShowDiff] = useState(false);

  const isScanning = item.status === "scanning";
  const isProtected = item.status === "protected";
  const isCleaning = item.status === "cleaning" || item.status === "queued";
  const isCleaned = item.status === "cleaned";
  const isError = item.status === "error" || item.status === "cancelled";

  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 8, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.985 }}
      transition={ROW_SPRING}
      className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[var(--glass-row)] p-4 transition-colors hover:bg-[var(--glass-row-hover)]"
    >
      {/* Scan: single light sweep across the file row */}
      <AnimatePresence>
        {isScanning ? (
          <motion.div
            key="scan-sweep"
            aria-hidden="true"
            initial={{ x: "-100%", opacity: 0 }}
            animate={{ x: "100%", opacity: [0, 0.9, 0] }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none absolute inset-y-0 left-0 w-1/2"
            style={{
              background:
                "linear-gradient(90deg, transparent 0%, rgba(224,145,50,0.18) 50%, transparent 100%)",
            }}
          />
        ) : null}
      </AnimatePresence>

      <div className="relative z-10 flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] text-[var(--ink-secondary)]">
            {isCleaned ? (
              <motion.span
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: "spring", stiffness: 420, damping: 24 }}
                className="text-[var(--accent)]"
              >
                <CheckIcon className="h-4 w-4" />
              </motion.span>
            ) : (
              <MediaKindIcon kind={item.kind} className="h-4 w-4" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="truncate text-sm font-medium text-[var(--ink-primary)]">
                {item.name}
              </span>
              <span className="font-mono-meta text-xs text-[var(--ink-muted)]">
                {formatBytes(item.sizeBytes)}
              </span>
              {!isProtected && !isError ? (
                <span className="font-mono-meta text-xs text-[var(--ink-muted)]">
                  → {item.outputName}
                </span>
              ) : null}
            </div>

            {isScanning ? (
              <div className="mt-2 font-mono-meta text-xs text-[var(--ink-secondary)]">
                Inspecting metadata...
              </div>
            ) : null}

            {isCleaning ? (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[var(--ink-secondary)]">
                    {item.status === "queued" ? "Queued" : "Stripping metadata"}
                  </span>
                  <span className="font-mono-meta text-[var(--ink-primary)]">
                    {item.progress}%
                  </span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full w-full origin-left rounded-full bg-[var(--accent)] transition-transform duration-200 ease-out"
                    style={{
                      transform: `scaleX(${Math.max(0.04, item.progress / 100)})`,
                    }}
                  />
                </div>
              </div>
            ) : null}

            {isProtected ? (
              <div className="mt-2 flex items-start gap-2 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2">
                <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <div className="min-w-0 text-xs">
                  <div className="font-medium text-[var(--ink-primary)]">
                    Provenance protected
                  </div>
                  <p className="mt-0.5 text-[var(--ink-secondary)]">
                    {item.provenance.reason ??
                      "Contains verifiable provenance credentials. Left untouched."}
                  </p>
                </div>
              </div>
            ) : null}

            {isError && item.error ? (
              <div className="mt-2 flex items-start gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-xs text-[var(--ink-secondary)]">
                <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <span>{item.error}</span>
              </div>
            ) : null}

            {/* Leaked fields: dissolve one by one when cleaning/cleaned */}
            <AnimatePresence mode="popLayout">
              {!isProtected &&
              !isScanning &&
              !isError &&
              !isCleaned &&
              item.leaks.length > 0 ? (
                <motion.div
                  key="leaks-grid"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, transition: { duration: 0.22 } }}
                  className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2"
                >
                  {item.leaks.map((leak, idx) => (
                    <motion.div
                      key={leak.id}
                      animate={
                        item.status === "cleaning"
                          ? { opacity: 0.18, scale: 0.97 }
                          : { opacity: 1, scale: 1 }
                      }
                      transition={{
                        duration: 0.22,
                        delay: item.status === "cleaning" ? idx * 0.04 : 0,
                      }}
                      className="flex items-baseline justify-between gap-2 rounded-lg border border-white/[0.07] bg-black/30 px-2.5 py-1.5 text-xs"
                    >
                      <span className="text-[var(--ink-secondary)]">
                        {leak.label}
                      </span>
                      <span className="font-mono-meta truncate text-right text-[var(--ink-primary)]">
                        {leak.value}
                      </span>
                    </motion.div>
                  ))}
                </motion.div>
              ) : null}
            </AnimatePresence>

            {!isProtected &&
            !isScanning &&
            !isCleaning &&
            !isError &&
            !isCleaned &&
            item.leaks.length === 0 ? (
              <div className="mt-2 font-mono-meta text-xs text-[var(--ink-muted)]">
                No private metadata tags detected
              </div>
            ) : null}

            {/* Post-clean verified diff proof */}
            {isCleaned ? (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={ROW_SPRING}
                className="mt-2 space-y-2"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span className="font-medium text-[var(--ink-primary)]">
                    Verified clean
                  </span>
                  <span className="font-mono-meta text-[var(--ink-secondary)]">
                    {item.leaks.length} removed · {item.afterLeaks.length} remaining
                  </span>
                  {item.preserved?.iccProfile ? (
                    <span className="font-mono-meta text-[var(--ink-muted)]">
                      ICC: {item.preserved.iccProfile}
                    </span>
                  ) : null}
                  {item.preserved?.orientation ? (
                    <span className="font-mono-meta text-[var(--ink-muted)]">
                      Orientation: {item.preserved.orientation}
                    </span>
                  ) : null}
                  {item.preserved?.rotation ? (
                    <span className="font-mono-meta text-[var(--ink-muted)]">
                      Rotation: {item.preserved.rotation}
                    </span>
                  ) : null}
                  {typeof item.preserved?.audioTracks === "number" ? (
                    <span className="font-mono-meta text-[var(--ink-muted)]">
                      Audio: {item.preserved.audioTracks}
                    </span>
                  ) : null}
                  {typeof item.preserved?.subtitleTracks === "number" &&
                  item.preserved.subtitleTracks > 0 ? (
                    <span className="font-mono-meta text-[var(--ink-muted)]">
                      Subtitles: {item.preserved.subtitleTracks}
                    </span>
                  ) : null}
                  {item.leaks.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setShowDiff((prev) => !prev)}
                      className="font-mono-meta text-xs text-[var(--accent)] hover:underline"
                    >
                      {showDiff ? "Hide diff" : "Before / after"}
                    </button>
                  ) : null}
                </div>

                {showDiff ? (
                  <div className="grid grid-cols-1 gap-1.5 rounded-xl border border-white/[0.07] bg-black/30 p-3 text-xs sm:grid-cols-2">
                    <div>
                      <div className="mb-1.5 font-mono-meta text-[11px] text-[var(--ink-muted)]">
                        Before ({item.leaks.length})
                      </div>
                      <ul className="space-y-1">
                        {item.leaks.map((leak) => (
                          <li
                            key={leak.id}
                            className="flex justify-between gap-2 text-[var(--ink-secondary)]"
                          >
                            <span>{leak.label}</span>
                            <span className="font-mono-meta truncate">
                              {leak.value}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="mb-1.5 font-mono-meta text-[11px] text-[var(--ink-muted)]">
                        After ({item.afterLeaks.length})
                      </div>
                      {item.afterLeaks.length === 0 ? (
                        <div className="font-mono-meta text-[var(--ink-primary)]">
                          0 private fields remaining
                        </div>
                      ) : (
                        <ul className="space-y-1">
                          {item.afterLeaks.map((leak) => (
                            <li
                              key={leak.id}
                              className="flex justify-between gap-2 text-[var(--ink-secondary)]"
                            >
                              <span>{leak.label}</span>
                              <span className="font-mono-meta truncate">
                                {leak.value}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                ) : null}
              </motion.div>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isCleaning ? (
            <button
              type="button"
              onClick={() => onCancel(item.id)}
              className="h-8 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-white/20 hover:text-[var(--ink-primary)]"
            >
              Cancel
            </button>
          ) : null}

          {isCleaned && !item.downloaded && item.jobId ? (
            <button
              type="button"
              aria-label={`Download ${item.outputName}`}
              onClick={() => onDownload(item.id)}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-[var(--ink-primary)] transition-colors hover:border-white/20 hover:bg-white/[0.08]"
            >
              <DownloadIcon className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {isCleaned && item.downloaded ? (
            <span className="font-mono-meta px-2 text-[11px] text-[var(--ink-muted)]">
              Saved
            </span>
          ) : null}

          {!isCleaning ? (
            <button
              type="button"
              aria-label={`Remove ${item.name}`}
              onClick={() => onRemove(item.id)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--ink-primary)]"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>
    </motion.li>
  );
}
