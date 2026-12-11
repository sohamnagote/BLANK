import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const tempRoot = path.join(os.tmpdir(), "blank-workspace");
try {
  rmSync(tempRoot, { recursive: true, force: true });
} catch {
  // Ignore cleanup errors on startup.
}

const BINARIES = [
  {
    name: "ffmpeg",
    args: ["-version"],
    install: {
      win32: "winget install Gyan.FFmpeg",
      darwin: "brew install ffmpeg",
      linux: "sudo apt install ffmpeg  # or your distro package manager",
    },
  },
  {
    name: "ffprobe",
    args: ["-version"],
    install: {
      win32: "winget install Gyan.FFmpeg  (includes ffprobe)",
      darwin: "brew install ffmpeg  (includes ffprobe)",
      linux: "sudo apt install ffmpeg  (includes ffprobe)",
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
      win32: "cargo install c2patool  # or download from github.com/contentauth/c2patool/releases",
      darwin: "brew install c2patool  # or cargo install c2patool",
      linux: "cargo install c2patool  # or download from github.com/contentauth/c2patool/releases",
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

function checkBinary(bin) {
  const res = spawnSync(bin.name, bin.args, {
    encoding: "utf8",
    windowsHide: true,
  });
  if (res.error || res.status !== 0) {
    return { found: false, version: null };
  }
  const firstLine = (res.stdout || res.stderr || "").split(/\r?\n/)[0]?.trim() || "ok";
  return { found: true, version: firstLine };
}

function getInstallStep(bin) {
  const platform = process.platform;
  if (platform === "win32" || platform === "darwin" || platform === "linux") {
    return bin.install[platform];
  }
  return bin.install.linux;
}

console.log("\nBlank — local metadata cleaner (127.0.0.1:3737)\n");

let missingCount = 0;
for (const bin of BINARIES) {
  const status = checkBinary(bin);
  if (status.found) {
    console.log(`  [ok]      ${bin.name.padEnd(10)} ${status.version}`);
  } else {
    missingCount += 1;
    console.log(`  [missing] ${bin.name.padEnd(10)} install: ${getInstallStep(bin)}`);
  }
}

if (missingCount > 0) {
  console.log(
    `\nNote: ${missingCount} binary(s) missing. The UI will start and show exact install steps.`
  );
}

const nextBin = path.join(
  process.cwd(),
  "node_modules",
  "next",
  "dist",
  "bin",
  "next"
);

if (!existsSync(nextBin)) {
  console.error("\nError: Next.js is not installed. Run `npm install` first.");
  process.exit(1);
}

const hasProdBuild = existsSync(path.join(process.cwd(), ".next", "BUILD_ID"));
const mode = process.argv.includes("--prod") || (hasProdBuild && !process.argv.includes("--dev"))
  ? "start"
  : "dev";

console.log(`\nStarting Next.js (${mode}) on http://127.0.0.1:3737 ...\n`);

const child = spawn(
  process.execPath,
  [nextBin, mode, "-H", "127.0.0.1", "-p", "3737"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  }
);

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
