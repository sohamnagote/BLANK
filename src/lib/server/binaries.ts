import type { BinaryCheckResult } from "@/lib/types";
import { spawnArgs } from "./exec";

interface BinarySpec {
  name: BinaryCheckResult["name"];
  args: readonly string[];
  install: {
    win32: string;
    darwin: string;
    linux: string;
  };
}

const BINARY_SPECS: readonly BinarySpec[] = [
  {
    name: "ffmpeg",
    args: ["-version"],
    install: {
      win32: "winget install Gyan.FFmpeg",
      darwin: "brew install ffmpeg",
      linux: "sudo apt install ffmpeg",
    },
  },
  {
    name: "ffprobe",
    args: ["-version"],
    install: {
      win32: "winget install Gyan.FFmpeg",
      darwin: "brew install ffmpeg",
      linux: "sudo apt install ffmpeg",
    },
  },
  {
    name: "exiftool",
    args: ["-ver"],
    install: {
      win32: "winget install OliverBetz.ExifTool",
      darwin: "brew install exiftool",
      linux: "sudo apt install libimage-exiftool-perl",
    },
  },
  {
    name: "c2patool",
    args: ["--version"],
    install: {
      win32: "cargo install c2patool",
      darwin: "brew install c2patool",
      linux: "cargo install c2patool",
    },
  },
  {
    name: "yt-dlp",
    args: ["--version"],
    install: {
      win32: "winget install yt-dlp.yt-dlp",
      darwin: "brew install yt-dlp",
      linux: "pip install -U yt-dlp",
    },
  },
  {
    name: "deno",
    args: ["--version"],
    install: {
      win32: "winget install DenoLand.Deno",
      darwin: "brew install deno",
      linux: "curl -fsSL https://deno.land/install.sh | sh",
    },
  },
];

function getInstallHint(spec: BinarySpec): string {
  const platform = process.platform;
  if (platform === "win32" || platform === "darwin" || platform === "linux") {
    return spec.install[platform];
  }
  return spec.install.linux;
}

function parseVersionLine(raw: string): string {
  const line = raw.split(/\r?\n/)[0]?.trim() ?? "";
  if (!line) return "ready";
  const match = line.match(/\b\d{4}\.\d{2}\.\d{2}\b|\b\d+\.\d+(?:\.\d+)?\b/);
  return match ? match[0] : line.slice(0, 28);
}

export async function checkAllBinaries(): Promise<BinaryCheckResult[]> {
  return Promise.all(
    BINARY_SPECS.map(async (spec) => {
      const res = await spawnArgs(spec.name, spec.args, { timeoutMs: 15000 });
      const found = !res.spawnError && res.code === 0;
      return {
        name: spec.name,
        found,
        version: found ? parseVersionLine(res.stdout || res.stderr) : null,
        path: null,
        installHint: getInstallHint(spec),
      };
    })
  );
}

export async function isBinaryAvailable(
  name: BinaryCheckResult["name"]
): Promise<boolean> {
  const spec = BINARY_SPECS.find((b) => b.name === name);
  if (!spec) return false;
  const res = await spawnArgs(spec.name, spec.args, { timeoutMs: 15000 });
  return !res.spawnError && res.code === 0;
}
