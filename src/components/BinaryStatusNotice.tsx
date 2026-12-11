import type { BinaryCheckResult } from "@/lib/types";
import { AlertIcon } from "./Icons";

interface BinaryStatusNoticeProps {
  binaries: readonly BinaryCheckResult[];
}

export function BinaryStatusNotice({ binaries }: BinaryStatusNoticeProps) {
  const missing = binaries.filter((bin) => !bin.found);
  if (missing.length === 0) return null;

  return (
    <section
      aria-label="Missing local binaries"
      className="mb-4 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 text-left"
    >
      <div className="flex items-start gap-3">
        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm font-medium text-[var(--ink-primary)]">
            {missing.length} required local{" "}
            {missing.length === 1 ? "binary is" : "binaries are"} not on PATH
          </p>
          <ul className="space-y-1.5">
            {missing.map((bin) => (
              <li key={bin.name} className="text-xs text-[var(--ink-secondary)]">
                <span className="font-mono-meta text-[var(--ink-primary)]">
                  {bin.name}
                </span>
                <span className="mx-2 text-[var(--ink-muted)]">—</span>
                <code className="font-mono-meta rounded bg-black/40 px-1.5 py-0.5 text-[var(--ink-primary)]">
                  {bin.installHint}
                </code>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
