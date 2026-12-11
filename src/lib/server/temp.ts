import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isValidJobId, sanitizeFilename } from "./security";

export const TEMP_ROOT = path.join(os.tmpdir(), "blank-workspace");

export interface JobPaths {
  jobId: string;
  jobDir: string;
  inputPath: string;
  outputDir: string;
  outputPath: string;
  metaPath: string;
}

export interface StoredJobMeta {
  jobId: string;
  originalName: string;
  outputName: string;
  ext: string;
  kind: "image" | "video" | "audio";
  inputPath: string;
  outputPath: string;
  createdAt: number;
  protected: boolean;
}

let startupSweepDone = false;

export async function ensureTempRootAndSweep(): Promise<void> {
  if (!startupSweepDone) {
    startupSweepDone = true;
    await fs.rm(TEMP_ROOT, { recursive: true, force: true }).catch(() => {});
  }
  await fs.mkdir(TEMP_ROOT, { recursive: true });
}

export async function purgeStaleJobs(maxAgeMs = 30 * 60 * 1000): Promise<void> {
  await fs.mkdir(TEMP_ROOT, { recursive: true });
  const entries = await fs.readdir(TEMP_ROOT, { withFileTypes: true }).catch(() => []);
  const now = Date.now();
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory()) return;
      const dir = path.join(TEMP_ROOT, entry.name);
      const stat = await fs.stat(dir).catch(() => null);
      if (stat && now - stat.mtimeMs > maxAgeMs) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    })
  );
}

export async function allocateJobPaths(
  originalName: string,
  outputName: string,
  ext: string
): Promise<JobPaths> {
  await ensureTempRootAndSweep();
  const jobId = randomUUID();
  const jobDir = path.join(TEMP_ROOT, jobId);
  const outputDir = path.join(jobDir, "out");
  await fs.mkdir(outputDir, { recursive: true });

  const safeOut = sanitizeFilename(outputName);
  return {
    jobId,
    jobDir,
    inputPath: path.join(jobDir, `input.${ext}`),
    outputDir,
    outputPath: path.join(outputDir, safeOut),
    metaPath: path.join(jobDir, "job.json"),
  };
}

export function getJobDir(jobId: string): string | null {
  if (!isValidJobId(jobId)) return null;
  return path.join(TEMP_ROOT, jobId);
}

export async function writeJobMeta(meta: StoredJobMeta): Promise<void> {
  const dir = getJobDir(meta.jobId);
  if (!dir) throw new Error("Invalid job ID");
  await fs.writeFile(path.join(dir, "job.json"), JSON.stringify(meta), "utf8");
}

export async function readJobMeta(jobId: string): Promise<StoredJobMeta | null> {
  const dir = getJobDir(jobId);
  if (!dir) return null;
  try {
    const raw = await fs.readFile(path.join(dir, "job.json"), "utf8");
    return JSON.parse(raw) as StoredJobMeta;
  } catch {
    return null;
  }
}

export async function deleteJobTemp(jobId: string): Promise<void> {
  const dir = getJobDir(jobId);
  if (!dir) return;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}
