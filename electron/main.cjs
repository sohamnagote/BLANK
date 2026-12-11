const { app, BrowserWindow, Menu, session } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const PREFERRED_PORT = 3737;
const TEMP_ROOT = path.join(os.tmpdir(), "blank-workspace");

let mainWindow = null;
let serverProcess = null;
let appOrigin = "";
let isQuitting = false;

function cleanupTempWorkspace() {
  try {
    fs.rmSync(TEMP_ROOT, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

function buildDesktopEnv() {
  const extraPaths = [];
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const wingetLinks = path.join(localAppData, "Microsoft", "WinGet", "Links");
    const wingetPkgs = path.join(localAppData, "Microsoft", "WinGet", "Packages");
    const exifDir = path.join(localAppData, "Programs", "ExifTool");
    const c2paDir = path.join(localAppData, "Programs", "c2patool", "c2patool");
    const denoDir = path.join(os.homedir(), ".deno", "bin");
    extraPaths.push(wingetLinks, exifDir, c2paDir, denoDir);

    if (fs.existsSync(wingetPkgs)) {
      try {
        for (const pkg of fs.readdirSync(wingetPkgs)) {
          if (pkg.toLowerCase().includes("ffmpeg")) {
            const pkgPath = path.join(wingetPkgs, pkg);
            for (const sub of fs.readdirSync(pkgPath)) {
              const binDir = path.join(pkgPath, sub, "bin");
              if (fs.existsSync(binDir)) extraPaths.push(binDir);
            }
          }
        }
      } catch {
        // Ignore.
      }
    }
  }

  const currentPath = process.env.PATH || process.env.Path || "";
  const combinedPath = [...extraPaths, currentPath].filter(Boolean).join(path.delimiter);

  return {
    ...process.env,
    PATH: combinedPath,
    Path: combinedPath,
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_ENV: "production",
  };
}

function findAvailablePort(preferred) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.listen(0, "127.0.0.1", () => {
        const addr = fallback.address();
        const port = typeof addr === "object" && addr ? addr.port : 3738;
        fallback.close(() => resolve(port));
      });
    });
    srv.listen(preferred, "127.0.0.1", () => {
      srv.close(() => resolve(preferred));
    });
  });
}

function waitForHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  const url = `http://127.0.0.1:${port}/api/health`;

  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (Date.now() > deadline) {
        reject(new Error("Timed out waiting for Blank backend to start"));
        return;
      }
      const req = http.get(url, { timeout: 1000 }, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else {
          setTimeout(attempt, 200);
        }
      });
      req.on("error", () => setTimeout(attempt, 200));
      req.on("timeout", () => {
        req.destroy();
        setTimeout(attempt, 200);
      });
    };
    attempt();
  });
}

function resolveServerPaths() {
  if (app.isPackaged) {
    return {
      cwd: path.join(process.resourcesPath, "standalone"),
      serverJs: path.join(process.resourcesPath, "standalone", "server.js"),
      iconPath: path.join(process.resourcesPath, "standalone", "public", "blank.ico"),
    };
  }
  const projectRoot = path.resolve(__dirname, "..");
  return {
    cwd: path.join(projectRoot, ".next", "standalone"),
    serverJs: path.join(projectRoot, ".next", "standalone", "server.js"),
    iconPath: path.join(projectRoot, "public", "blank.ico"),
  };
}

function stopBackendServer() {
  if (!serverProcess) return;
  const proc = serverProcess;
  serverProcess = null;

  if (proc.pid && process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      return;
    } catch {
      // Fallback below.
    }
  }
  try {
    proc.kill("SIGTERM");
  } catch {
    // Already exited.
  }
}

async function startBackendServer() {
  cleanupTempWorkspace();
  const { cwd, serverJs, iconPath } = resolveServerPaths();

  if (!fs.existsSync(serverJs)) {
    throw new Error(`Standalone Next.js server missing at: ${serverJs}`);
  }

  const port = await findAvailablePort(PREFERRED_PORT);
  const env = {
    ...buildDesktopEnv(),
    ELECTRON_RUN_AS_NODE: "1",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
  };

  serverProcess = spawn(process.execPath, [serverJs], {
    cwd,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  serverProcess.on("exit", () => {
    serverProcess = null;
  });

  await waitForHealth(port);
  appOrigin = `http://127.0.0.1:${port}`;
  return { port, iconPath };
}

function configureDownloads() {
  session.defaultSession.on("will-download", (_event, item) => {
    const downloadsDir = app.getPath("downloads");
    const rawName = path.basename(item.getFilename() || "blank_output");
    const ext = path.extname(rawName);
    const stem = ext ? rawName.slice(0, -ext.length) : rawName;

    let candidate = path.join(downloadsDir, rawName);
    let idx = 1;
    while (fs.existsSync(candidate)) {
      candidate = path.join(downloadsDir, `${stem} (${idx})${ext}`);
      idx += 1;
    }
    item.setSavePath(candidate);
  });
}

function createMainWindow(iconPath) {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 720,
    minHeight: 560,
    title: "BLANK",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: "#08080a",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
    },
  });

  // Never open external browsers or unauthorized popups from app routes
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (!appOrigin || !targetUrl.startsWith(appOrigin)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on("will-redirect", (event, targetUrl) => {
    if (!appOrigin || !targetUrl.startsWith(appOrigin)) {
      event.preventDefault();
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(appOrigin);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    configureDownloads();
    const { iconPath } = await startBackendServer();
    createMainWindow(iconPath);
  }).catch((err) => {
    console.error("Failed to start BLANK:", err);
    stopBackendServer();
    app.quit();
  });

  app.on("before-quit", () => {
    isQuitting = true;
    stopBackendServer();
    cleanupTempWorkspace();
  });

  app.on("window-all-closed", () => {
    if (!isQuitting) {
      isQuitting = true;
    }
    stopBackendServer();
    cleanupTempWorkspace();
    app.quit();
  });
}
