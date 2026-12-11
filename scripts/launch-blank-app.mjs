import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_URL = "http://127.0.0.1:3737";
const HEALTH_URL = `${APP_URL}/api/health`;
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function isServerReady() {
  return new Promise((resolve) => {
    const req = http.get(HEALTH_URL, { timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureServerRunning() {
  if (await isServerReady()) return;

  const startScript = path.join(rootDir, "scripts", "start-blank.mjs");
  const child = spawn(process.execPath, [startScript], {
    cwd: rootDir,
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  });
  child.unref();

  for (let i = 0; i < 40; i++) {
    if (await isServerReady()) return;
    await new Promise((r) => setTimeout(r, 350));
  }
}

function findBrowser() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

await ensureServerRunning();

const browser = findBrowser();
if (browser) {
  const profileDir = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "BlankAppProfile"
  );
  const child = spawn(
    browser,
    [
      `--app=${APP_URL}`,
      `--user-data-dir=${profileDir}`,
      "--class=BlankApp",
      "--new-window",
    ],
    {
      detached: true,
      windowsHide: false,
      stdio: "ignore",
    }
  );
  child.unref();
} else {
  const child = spawn("cmd.exe", ["/c", "start", "", APP_URL], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  });
  child.unref();
}
