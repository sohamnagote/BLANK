"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { BinaryCheckResult, BlankSettings } from "@/lib/types";
import { CloseIcon, SlidersIcon } from "./Icons";

interface SettingsPopoverProps {
  settings: BlankSettings;
  onChangeSettings: (next: BlankSettings) => void;
  binaries: readonly BinaryCheckResult[];
}

export function SettingsPopover({
  settings,
  onChangeSettings,
  binaries,
}: SettingsPopoverProps) {
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (
        target &&
        !panelRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointerdown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [open]);

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label="Settings"
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-[var(--ink-secondary)] transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-[var(--ink-primary)]"
      >
        <SlidersIcon className="h-4 w-4" />
      </button>

      {open ? (
        <div
          ref={panelRef}
          id={popoverId}
          role="dialog"
          aria-label="Blank settings"
          className="glass-popover absolute right-0 top-12 z-40 w-[304px] rounded-2xl p-4"
        >
          <div className="flex items-center justify-between pb-3">
            <span className="text-sm font-medium text-[var(--ink-primary)]">
              Settings
            </span>
            <button
              type="button"
              aria-label="Close settings"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-white/[0.06] hover:text-[var(--ink-primary)]"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="space-y-3 border-t border-white/10 pt-3">
            <ToggleRow
              label="Auto-download result"
              description="Save cleaned files automatically"
              checked={settings.autoDownload}
              onToggle={() =>
                onChangeSettings({
                  ...settings,
                  autoDownload: !settings.autoDownload,
                })
              }
            />
            <ToggleRow
              label="Zip batch downloads"
              description="Bundle multiple outputs into one archive"
              checked={settings.zipBatches}
              onToggle={() =>
                onChangeSettings({
                  ...settings,
                  zipBatches: !settings.zipBatches,
                })
              }
            />
            <ToggleRow
              label="Randomize file names"
              description="Save cleaned and downloaded files with a random name"
              checked={settings.randomFilename}
              onToggle={() =>
                onChangeSettings({
                  ...settings,
                  randomFilename: !settings.randomFilename,
                })
              }
            />
          </div>

          <div className="mt-4 border-t border-white/10 pt-3">
            <div className="mb-2 text-xs text-[var(--ink-muted)]">
              Local binaries
            </div>
            <ul className="space-y-1.5">
              {binaries.map((bin) => (
                <li
                  key={bin.name}
                  className="flex items-center justify-between text-xs"
                >
                  <span className="font-mono-meta text-[var(--ink-secondary)]">
                    {bin.name}
                  </span>
                  <span
                    className={`font-mono-meta ${
                      bin.found
                        ? "text-[var(--ink-primary)]"
                        : "text-[var(--accent)]"
                    }`}
                  >
                    {bin.found ? bin.version ?? "ready" : "missing"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface ToggleRowProps {
  label: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}

function ToggleRow({ label, description, checked, onToggle }: ToggleRowProps) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-sm text-[var(--ink-primary)]">{label}</div>
        <div className="text-xs text-[var(--ink-muted)]">{description}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onToggle}
        className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? "border-[var(--accent-border)] bg-[var(--accent)]"
            : "border-white/15 bg-white/[0.06]"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full transition-transform ${
            checked
              ? "translate-x-5 bg-[var(--accent-ink)]"
              : "translate-x-1 bg-[var(--ink-secondary)]"
          }`}
        />
      </button>
    </div>
  );
}
