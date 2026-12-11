"use client";

import { motion } from "framer-motion";
import type { BlankMode } from "@/lib/types";

interface ModeSwitchProps {
  mode: BlankMode;
  onChange: (mode: BlankMode) => void;
}

const MODES: readonly { id: BlankMode; label: string }[] = [
  { id: "clean", label: "Clean" },
  { id: "video", label: "Video" },
  { id: "mp3", label: "MP3" },
];

export function ModeSwitch({ mode, onChange }: ModeSwitchProps) {
  return (
    <nav
      aria-label="Workspace mode"
      role="tablist"
      className="relative inline-flex items-center rounded-2xl border border-white/12 bg-white/[0.04] p-1 backdrop-blur-xl"
    >
      {MODES.map((m) => {
        const active = mode === m.id;
        return (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(m.id)}
            className={`relative z-10 h-8 rounded-xl px-4 text-xs font-medium transition-colors ${
              active
                ? "text-[var(--ink-primary)]"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
            }`}
          >
            {active ? (
              <motion.span
                layoutId="blank-mode-pill"
                initial={false}
                animate={{ scaleX: [1.08, 1], scaleY: [0.95, 1] }}
                transition={{
                  layout: {
                    type: "spring",
                    stiffness: 420,
                    damping: 28,
                    mass: 0.85,
                  },
                  scaleX: { duration: 0.24, ease: "easeOut" },
                  scaleY: { duration: 0.24, ease: "easeOut" },
                }}
                className="absolute inset-0 -z-10 rounded-xl border border-white/15 bg-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]"
              />
            ) : null}
            {m.label}
          </button>
        );
      })}
    </nav>
  );
}
