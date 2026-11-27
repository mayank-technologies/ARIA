/**
 * ARIA Desktop Main Process
 * Cross-platform Electron runtime with System Tray, Secure IPC, Window State persistence, and Native OS bridging.
 */

import { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, desktopCapturer, Notification, clipboard, session } from "electron";
import path from "node:path";
import fs from "node:fs";
import { spawn, ChildProcess } from "node:child_process";
import { getDesktopController } from "./controllers";
import { ActionValidator } from "./security/ActionValidator";
import { WindowState } from "./types";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let serverProcess: ChildProcess | null = null;
let activeServerPort = 3000;
const isDev = !app.isPackaged;
const appVersion = app.getVersion() || "2.0.0";
process.env.ARIA_VERSION = appVersion;

// Ensure single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log("[Electron] Another instance of ARIA is already running. Exiting.");
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// Window state file path
function getWindowStatePath(): string {
  return path.join(app.getPath("userData"), "aria-window-state.json");
}

function loadWindowState(): WindowState {
  try {
    const file = getWindowStatePath();
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      return {
        width: typeof data.width === "number" ? data.width : 1280,
        height: typeof data.height === "number" ? data.height : 840,
        x: data.x,
        y: data.y,
        isMaximized: Boolean(data.isMaximized)
      };
    }
  } catch (e) {
    // Ignore and return defaults
  }
  return { width: 1280, height: 840, isMaximized: false };
}

function saveWindowState(win: BrowserWindow) {
  try {
    const isMaximized = win.isMaximized();
    if (!isMaximized) {
      const bounds = win.getBounds();
      const state: WindowState = {
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        isMaximized: false
      };
      fs.writeFileSync(getWindowStatePath(), JSON.stringify(state, null, 2), "utf8");
    } else {
      const state: WindowState = {
        ...loadWindowState(),
        isMaximized: true
      };
      fs.writeFileSync(getWindowStatePath(), JSON.stringify(state, null, 2), "utf8");
    }
  } catch (e) {
    // Non-fatal
  }
}

/**
 * Start Backend Server for full-stack API and WebSocket synchronization
 */
async function startBackendServer(): Promise<number> {
  console.log("[Electron] Initializing ARIA backend server...");

  const userDataDir = app.getPath("userData");
  process.env.ARIA_USER_DATA_DIR = userDataDir;
  process.env.ARIA_VERSION = appVersion;

  if (isDev) {
    try {
      serverProcess = spawn("npx", ["tsx", "server.ts"], {
        shell: true,
        stdio: "inherit",
        env: {
          ...process.env,
          NODE_ENV: "development",
          ARIA_USER_DATA_DIR: userDataDir,
          ARIA_VERSION: appVersion
        }
      });
      serverProcess.on("error", (err) => {
        console.error("[Electron] Dev backend server spawn error:", err);
      });
    } catch (e) {
      console.warn("[Electron] Could not spawn dev server:", e);
    }
    return 3000;
  } else {
    // CRITICAL FIX: Explicitly force production mode and pass packaged asset/data paths
    process.env.NODE_ENV = "production";
    process.env.ARIA_PACKAGED = "1";

    const candidateDistDirs = [
      path.join(app.getAppPath(), "dist"),
      path.join(__dirname, ".."),
      path.join(process.resourcesPath || "", "app.asar", "dist"),
      path.join(process.resourcesPath || "", "app", "dist")
    ];
    for (const d of candidateDistDirs) {
      if (d && fs.existsSync(path.join(d, "index.html"))) {
        process.env.ARIA_DIST_DIR = d;
        break;
      }
    }

    // In production, execute the server bundle directly using Electron's built-in Node runtime
    const candidatePaths = [
      path.join(__dirname, "..", "server.cjs"),
      path.join(__dirname, "server.cjs"),
      path.join(app.getAppPath(), "dist", "server.cjs"),
      path.join(app.getAppPath(), "server.cjs")
    ];

    for (const serverPath of candidatePaths) {
      if (fs.existsSync(serverPath)) {
        try {
          console.log(`[Electron] Booting native in-process server from: ${serverPath}`);
          const serverModule = require(serverPath);
          if (serverModule && typeof serverModule.startApp === "function") {
            const info = await serverModule.startApp();
            if (info && typeof info.port === "number") {
              activeServerPort = info.port;
              console.log(`[Electron] Embedded server ready on port ${activeServerPort}`);
              return activeServerPort;
            }
          }
          return activeServerPort;
        } catch (err) {
          console.error(`[Electron] Error loading server from ${serverPath}:`, err);
        }
      }
    }

    console.warn("[Electron] Warning: Could not locate compiled server.cjs in expected paths.");
    return activeServerPort;
  }
}

/**
 * Configure Native Permissions (Microphone, Camera, Geolocation, Screen Capture)
 */
function configureSessionPermissions() {
  const allowedPermissions = new Set([
    "media",
    "mediaKeySystem",
    "geolocation",
    "notifications",
    "clipboard-read",
    "clipboard-sanitized-write",
    "display-capture"
  ]);

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowedPermissions.has(permission));
  });

  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return allowedPermissions.has(permission);
  });

  try {
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ["screen", "window"] });
        if (sources && sources.length > 0) {
          callback({ video: sources[0] });
        } else {
          callback({});
        }
      } catch (err) {
        console.warn("[Electron] Display media capture error:", err);
        callback({});
      }
    });
  } catch (e) {
    console.warn("[Electron] Display media handler setup warning:", e);
  }
}

/**
 * Configure Native Application Menu (macOS standard shortcuts + clean Windows UI)
 */
function configureApplicationMenu() {
  if (process.platform === "darwin") {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: app.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" }
        ]
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" }
        ]
      },
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          { type: "separator" },
          { role: "front" }
        ]
      }
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  } else {
    Menu.setApplicationMenu(null);
  }
}

/**
 * Resolve bundled icon path across dev and packaged builds
 */
function resolveAssetIconPath(): string {
  const candidates = [
    path.join(app.getAppPath(), "assets", "icon.png"),
    path.join(__dirname, "..", "..", "assets", "icon.png"),
    path.join(process.resourcesPath || "", "assets", "icon.png")
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return candidates[0];
}

/**
 * Create Cross-Platform System Tray
 */
function createSystemTray() {
  if (tray) return;

  const iconPath = resolveAssetIconPath();
  let trayIcon = nativeImage.createFromPath(iconPath);
  if (trayIcon.isEmpty()) {
    trayIcon = nativeImage.createEmpty();
  } else {
    trayIcon = trayIcon.resize({ width: 18, height: 18 });
  }

  try {
    tray = new Tray(trayIcon);
    tray.setToolTip("ARIA AI Desktop Assistant");

    const contextMenu = Menu.buildFromTemplate([
      {
        label: "Open ARIA Assistant",
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
      {
        label: "Toggle Listening (Pause/Resume)",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("tray:action", "toggle-listening");
          }
        }
      },
      {
        label: "Settings",
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.webContents.send("tray:action", "settings");
          }
        }
      },
      { type: "separator" },
      {
        label: "Quit ARIA",
        click: () => {
          app.quit();
        }
      }
    ]);

    tray.setContextMenu(contextMenu);
    tray.on("double-click", () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (e) {
    console.warn("[Electron] Could not initialize system tray:", e);
  }
}

/**
 * Create Main Desktop Window
 */
function createMainWindow(port: number = activeServerPort) {
  const windowState = loadWindowState();

  const preloadCandidates = [
    path.join(__dirname, "preload.cjs"),
    path.join(app.getAppPath(), "dist", "desktop", "preload.cjs"),
    path.join(__dirname, "..", "desktop", "preload.cjs"),
    path.join(__dirname, "preload.js")
  ];
  const activePreload = preloadCandidates.find((p) => fs.existsSync(p)) || preloadCandidates[0];

  const iconPath = resolveAssetIconPath();

  mainWindow = new BrowserWindow({
    width: windowState.width,
    height: windowState.height,
    x: windowState.x,
    y: windowState.y,
    minWidth: 980,
    minHeight: 680,
    title: "ARIA AI Assistant",
    backgroundColor: "#07080d",
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: activePreload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  });

  if (windowState.isMaximized) {
    mainWindow.maximize();
  }

  // Diagnostic logging for renderer debugging (stdout only; never exposed in user UI)
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[Electron] Renderer failed to load: ${errorDescription} (${errorCode}) at ${validatedURL}`);
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[Electron] Renderer process gone: ${details.reason} (exitCode=${details.exitCode})`);
  });

  if (isDev || process.env.ARIA_DEBUG === "1") {
    mainWindow.webContents.on("console-message", (_event, level, message, line, sourceId) => {
      console.log(`[Renderer Console (${level})]: ${message} (${sourceId}:${line})`);
    });
  }

  // Load URL via 127.0.0.1 to avoid Windows IPv4/IPv6 localhost mismatch
  const targetUrl = `http://127.0.0.1:${port}`;
  const tryLoad = (attemptsLeft = 25) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.loadURL(targetUrl).catch((err) => {
      if (attemptsLeft > 0) {
        console.log(`[Electron] Connecting to ARIA core at ${targetUrl}... (${attemptsLeft} retries remaining)`);
        setTimeout(() => tryLoad(attemptsLeft - 1), 300);
      } else {
        console.error("[Electron] Failed to connect to server after all attempts. Falling back to local dist files:", err);
        const fallbackCandidates = [
          process.env.ARIA_DIST_DIR ? path.join(process.env.ARIA_DIST_DIR, "index.html") : "",
          path.join(app.getAppPath(), "dist", "index.html")
        ].filter(Boolean);
        for (const fallbackDistIndex of fallbackCandidates) {
          if (fs.existsSync(fallbackDistIndex)) {
            mainWindow?.loadFile(fallbackDistIndex).catch((loadErr) => {
              console.error("[Electron] Fallback local file load also failed:", loadErr);
            });
            break;
          }
        }
      }
    });
  };

  setTimeout(() => tryLoad(), 100);

  mainWindow.on("resize", () => {
    if (mainWindow) saveWindowState(mainWindow);
  });

  mainWindow.on("move", () => {
    if (mainWindow) saveWindowState(mainWindow);
  });

  mainWindow.on("close", () => {
    if (mainWindow) saveWindowState(mainWindow);
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Intercept external links to open in system default browser safely
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const sanitized = ActionValidator.sanitizeUrl(url);
    if (sanitized) {
      shell.openExternal(sanitized);
    }
    return { action: "deny" };
  });
}

/**
 * Register Secure IPC Handlers
 */
function registerIpcHandlers() {
  const controller = getDesktopController();

  // 1. Safe OS Operations
  ipcMain.handle("desktop:openApplication", async (_event, appName: string) => {
    return await controller.openApplication(appName);
  });

  ipcMain.handle("desktop:openUrl", async (_event, url: string) => {
    return await controller.openUrl(url);
  });

  ipcMain.handle("desktop:lockComputer", async () => {
    return await controller.lockComputer();
  });

  ipcMain.handle("desktop:sleepComputer", async () => {
    return await controller.sleepComputer();
  });

  ipcMain.handle("desktop:restartComputer", async (_event, confirmed?: boolean) => {
    return await controller.restartComputer(confirmed);
  });

  ipcMain.handle("desktop:shutdownComputer", async (_event, confirmed?: boolean) => {
    return await controller.shutdownComputer(confirmed);
  });

  // 2. Hardware & Volume
  ipcMain.handle("desktop:setSystemVolume", async (_event, vol: number | "up" | "down") => {
    return await controller.setSystemVolume(vol);
  });

  ipcMain.handle("desktop:getSystemVolume", async () => {
    return await controller.getSystemVolume();
  });

  ipcMain.handle("desktop:toggleMute", async () => {
    return await controller.toggleMute();
  });

  ipcMain.handle("desktop:setMute", async (_event, muted: boolean) => {
    return await controller.setMute(muted);
  });

  ipcMain.handle("desktop:setWifiState", async (_event, enabled?: boolean) => {
    return await controller.setWifiState(enabled);
  });

  ipcMain.handle("desktop:getWifiState", async () => {
    return await controller.getWifiState();
  });

  ipcMain.handle("desktop:getPowerStatus", async () => {
    return await controller.getPowerStatus();
  });

  ipcMain.handle("desktop:getSystemInfo", async () => {
    return await controller.getSystemInfo(appVersion);
  });

  // 3. Screen Sources & Screen Vision
  ipcMain.handle("desktop:getScreenSources", async (_event, types = ["screen", "window"]) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: types as any,
        thumbnailSize: { width: 480, height: 270 },
        fetchWindowIcons: true
      });

      return sources.map((src) => ({
        id: src.id,
        name: src.name,
        thumbnailDataUrl: src.thumbnail.toDataURL(),
        displayId: src.display_id,
        appIcon: src.appIcon ? src.appIcon.toDataURL() : undefined,
        isScreen: src.id.startsWith("screen")
      }));
    } catch (e: any) {
      console.error("[Electron] Failed to get screen sources:", e);
      return [];
    }
  });

  ipcMain.handle("desktop:takeScreenshot", async (_event, displayId?: string) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1920, height: 1080 }
      });
      const target = displayId ? sources.find(s => s.display_id === displayId) || sources[0] : sources[0];
      if (target) {
        return { success: true, dataUrl: target.thumbnail.toDataURL() };
      }
      return { success: false, error: "No screen display found", dataUrl: "" };
    } catch (e: any) {
      return { success: false, error: e.message, dataUrl: "" };
    }
  });

  // 4. Startup & System Notifications
  ipcMain.handle("desktop:setStartupOnBoot", async (_event, enabled: boolean) => {
    try {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        openAsHidden: false
      });
      return true;
    } catch (e) {
      console.warn("[Electron] Failed to set login item settings:", e);
      return false;
    }
  });

  ipcMain.handle("desktop:isStartupOnBootEnabled", async () => {
    try {
      const settings = app.getLoginItemSettings();
      return Boolean(settings.openAtLogin);
    } catch {
      return false;
    }
  });

  ipcMain.handle("desktop:showNotification", async (_event, { title, body }) => {
    if (Notification.isSupported()) {
      new Notification({
        title: title || "ARIA AI Assistant",
        body: body || ""
      }).show();
      return true;
    }
    return false;
  });

  ipcMain.handle("desktop:readClipboard", async () => {
    return clipboard.readText();
  });

  ipcMain.handle("desktop:writeClipboard", async (_event, text: string) => {
    clipboard.writeText(text);
    return true;
  });

  // 5. Window Controls
  ipcMain.on("window:minimize", () => {
    if (mainWindow) mainWindow.minimize();
  });

  ipcMain.on("window:maximize", () => {
    if (mainWindow) {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
    }
  });

  ipcMain.on("window:restore", () => {
    if (mainWindow && mainWindow.isMinimized()) mainWindow.restore();
  });

  ipcMain.on("window:close", () => {
    if (mainWindow) mainWindow.close();
  });

  ipcMain.handle("window:isMaximized", () => {
    return mainWindow ? mainWindow.isMaximized() : false;
  });
}

// App lifecycle
app.whenReady().then(async () => {
  configureSessionPermissions();
  configureApplicationMenu();
  const boundPort = await startBackendServer();
  registerIpcHandlers();
  createMainWindow(boundPort);
  createSystemTray();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow(activeServerPort);
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("will-quit", () => {
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      // Ignore
    }
  }
});
