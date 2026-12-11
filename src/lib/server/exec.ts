import { spawn, type ChildProcess } from "node:child_process";

export interface ExecOptions {
  signal?: AbortSignal;
  jobId?: string;
  onStdoutLine?: (line: string) => void;
  timeoutMs?: number;
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  cancelled: boolean;
  spawnError?: NodeJS.ErrnoException;
}

const activeProcesses = new Map<string, Set<ChildProcess>>();

function registerProcess(jobId: string, child: ChildProcess) {
  let set = activeProcesses.get(jobId);
  if (!set) {
    set = new Set();
    activeProcesses.set(jobId, set);
  }
  set.add(child);
}

function unregisterProcess(jobId: string, child: ChildProcess) {
  const set = activeProcesses.get(jobId);
  if (!set) return;
  set.delete(child);
  if (set.size === 0) {
    activeProcesses.delete(jobId);
  }
}

export function cancelActiveJobProcesses(jobId: string): boolean {
  const set = activeProcesses.get(jobId);
  if (!set || set.size === 0) return false;
  for (const child of set) {
    try {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Process already exited.
          }
        }
      }, 1000).unref();
    } catch {
      // Ignore kill errors on already-exited processes.
    }
  }
  return true;
}

/**
 * Spawn an external binary strictly using argument arrays (`shell: false`).
 * Never constructs shell command strings.
 */
export function spawnArgs(
  command: string,
  args: readonly string[],
  options: ExecOptions = {}
): Promise<ExecResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ code: null, stdout: "", stderr: "", cancelled: true });
      return;
    }

    let settled = false;
    let cancelled = false;
    let stdout = "";
    let stderr = "";
    let lineBuf = "";
    const MAX_CAPTURE = 2 * 1024 * 1024;

    const child = spawn(command, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    if (options.jobId) {
      registerProcess(options.jobId, child);
    }

    const terminateChild = () => {
      cancelled = true;
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (!child.killed) {
            try {
              child.kill("SIGKILL");
            } catch {
              // Ignore.
            }
          }
        }, 1000).unref();
      } catch {
        // Ignore.
      }
    };

    const onAbort = () => terminateChild();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    let timer: NodeJS.Timeout | undefined;
    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        terminateChild();
      }, options.timeoutMs);
      timer.unref();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stdout.length < MAX_CAPTURE) {
        stdout += text.slice(0, MAX_CAPTURE - stdout.length);
      }
      if (options.onStdoutLine) {
        lineBuf += text;
        let idx = lineBuf.indexOf("\n");
        while (idx !== -1) {
          const line = lineBuf.slice(0, idx).replace(/\r$/, "");
          lineBuf = lineBuf.slice(idx + 1);
          options.onStdoutLine(line);
          idx = lineBuf.indexOf("\n");
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stderr.length < MAX_CAPTURE) {
        stderr += text.slice(0, MAX_CAPTURE - stderr.length);
      }
    });

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (options.jobId) unregisterProcess(options.jobId, child);
    };

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        code: null,
        stdout,
        stderr,
        cancelled,
        spawnError: err,
      });
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (options.onStdoutLine && lineBuf.length > 0) {
        options.onStdoutLine(lineBuf.replace(/\r$/, ""));
      }
      cleanup();
      resolve({
        code,
        stdout,
        stderr,
        cancelled,
      });
    });
  });
}
