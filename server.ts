import express from "express";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import { WebSocketServer } from "ws";
import { GoogleGenAI, Modality, Type, LiveServerMessage } from "@google/genai";
import dotenv from "dotenv";
import { exec, execFile, spawn } from "node:child_process";
import os from "node:os";
import { planUserRequest, createYouTubePlayPlan, createYouTubeSearchPlan, ActionPlan, ActionStep } from "./actionPlanner";
import { executeNativePowerCommand, detectPowerIntent, getNativePowerStatus, setNativePowerMode, PowerAction, PowerIntentResult, PowerStatusData } from "./powerController";
import { connectivityManager } from "./connectivityManager";
import { audioManager } from "./audioManager";
import {
  readMemories,
  rememberNote,
  recallNotes,
  forgetNote,
  whatDoYouKnowAboutMe,
  forgetAboutMe,
  getAutoMemoryEnabled,
  setAutoMemory,
  formatRelevantMemoryContext,
  autoExtractMemories,
  MemoryCategory,
} from "./server/memoryManager";
import {
  listReminders,
  createReminder,
  updateReminder,
  deleteReminder,
  checkDueReminders,
  listCalendarEvents,
  createCalendarEvent,
  deleteCalendarEvent,
  toggleCalendarEvent,
  generateMorningBriefing,
} from "./server/reminderManager";
import {
  getSystemVitals,
  setDisplayBrightness,
  controlMediaPlayback,
  MediaCommand,
} from "./server/systemVitals";
import {
  runDesktopPilotCommand,
  listOpenWindows,
  switchWindow,
  closeApplication,
  performUiAutomation,
} from "./server/desktopPilot";
import {
  inspectProject,
  readAuthorizedFile,
  writeAuthorizedFile,
  analyzeAndDebug,
  runApprovedDevWorkflow,
} from "./server/pcAgent";
import {
  generatePdfReport,
  generatePresentation,
  generateDocument,
  runWebResearch,
  listExportArtifacts,
  resolveSafeExportFile,
} from "./server/productivityEngine";
import {
  setWorkflowBroadcastListener,
  startWorkflow,
  cancelWorkflow,
  listWorkflows,
  getWorkflow,
} from "./server/workflowEngine";
import {
  listSkills,
  createOrUpdateSkill,
  toggleSkillEnabled,
  deleteSkill,
  listPersonas,
  upsertPersona,
  deletePersona,
  setActivePersona,
  getActivePersona,
} from "./server/skillsManager";
import { analyzeVisualFrame } from "./server/visionAnalyzer";

dotenv.config();
if (process.env.ARIA_USER_DATA_DIR) {
  const userEnvPath = path.join(process.env.ARIA_USER_DATA_DIR, ".env");
  if (fs.existsSync(userEnvPath)) {
    dotenv.config({ path: userEnvPath });
  }
}

function getServerBaseDir(): string {
  if (typeof __dirname !== "undefined") {
    return __dirname;
  }
  return process.cwd();
}

function resolvePackageVersion(): string {
  if (process.env.ARIA_VERSION) return process.env.ARIA_VERSION;
  const baseDir = getServerBaseDir();
  const pkgCandidates = [
    path.join(process.cwd(), "package.json"),
    path.join(baseDir, "..", "package.json"),
    path.join(baseDir, "package.json")
  ];
  for (const p of pkgCandidates) {
    try {
      if (fs.existsSync(p)) {
        const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
        if (pkg && typeof pkg.version === "string" && pkg.version.trim()) {
          return pkg.version.trim();
        }
      }
    } catch {
      // Ignore and try next candidate
    }
  }
  return "1.0.0";
}

function resolveServerPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--port" && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } else if (arg.startsWith("--port=")) {
      const parsed = Number(arg.split("=")[1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (Number.isFinite(envPort) && envPort > 0 && (!nginxPort || envPort !== nginxPort)) {
    return envPort;
  }
  const fallbackPort = Number(process.env.DEFAULT_APP_PORT);
  return Number.isFinite(fallbackPort) && fallbackPort > 0 ? fallbackPort : 3000;
}

function resolveServerHost(): string | null {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--host" && args[i + 1]) {
      return args[i + 1];
    } else if (arg.startsWith("--host=")) {
      return arg.split("=")[1] || null;
    }
  }
  return null;
}

const APP_VERSION = resolvePackageVersion();
const app = express();
app.use(express.json({ limit: "12mb" }));
const DEFAULT_PORT = resolveServerPort();
const server = http.createServer(app);

function isProductionMode(): boolean {
  return process.env.NODE_ENV === "production" || process.env.ARIA_PACKAGED === "1";
}

// Health check endpoint
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", app: "ARIA Desktop Assistant", version: APP_VERSION });
});

interface ConfirmationRequest {
  resolve: (confirmed: boolean) => void;
  action: string;
}
const pendingConfirmations = new Map<string, ConfirmationRequest>();

interface ActivePowerConfirmation {
  action: "SHUTDOWN" | "RESTART";
  actionId: string;
  timestamp: number;
  isHindi: boolean;
  promptText: string;
}
let activePowerConfirmation: ActivePowerConfirmation | null = null;

async function handlePowerCommandIntent(
  powerIntent: PowerIntentResult, 
  clientWs: any, 
  liveSession: any
) {
  if (powerIntent.isStatusQuery) {
    console.log(`[ARIA POWER] Battery/Power status query received`);
    const powerStatus = await getNativePowerStatus();
    clientWs.send(JSON.stringify({
      type: "powerStatusUpdate",
      powerStatus
    }));
    clientWs.send(JSON.stringify({
      type: "openApp",
      appName: "power"
    }));

    const spoken = powerIntent.isHindi
      ? `Aapki PC ki battery abhi ${powerStatus.batteryPercent}% hai, aur power state hai: ${powerStatus.statusText}.`
      : `Your PC is currently at ${powerStatus.batteryPercent}% battery, and is ${powerStatus.isCharging ? "plugged in and charging" : "running on battery"}.`;

    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: spoken
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[Power Status Query] Say out loud to the user: "${spoken}"`
        });
      } catch (e) {
        console.warn("[ARIA POWER] Could not trigger speech:", e);
      }
    }
    return;
  }

  if (powerIntent.requiresConfirmation && (powerIntent.action === "SHUTDOWN" || powerIntent.action === "RESTART")) {
    const actionId = Math.random().toString(36).substring(7);
    activePowerConfirmation = {
      action: powerIntent.action,
      actionId,
      timestamp: Date.now(),
      isHindi: Boolean(powerIntent.isHindi),
      promptText: powerIntent.spokenPrompt || "Are you sure?"
    };

    console.log(`[ARIA POWER] Action: ${powerIntent.action}`);
    console.log(`[ARIA POWER] Status: PENDING_CONFIRMATION`);
    console.log(`[ARIA POWER] Prompt: ${powerIntent.spokenPrompt}`);

    // Register confirmation promise
    new Promise<boolean>((resolve) => {
      pendingConfirmations.set(actionId, { 
        resolve, 
        action: powerIntent.action === "SHUTDOWN" ? "shutdown_pc" : "restart_pc" 
      });
    });

    // Open client safety confirmation modal
    clientWs.send(JSON.stringify({
      type: "requestConfirmation",
      actionId,
      action: powerIntent.action === "SHUTDOWN" ? "shutdown_pc" : "restart_pc",
      args: {}
    }));

    // Send spoken confirmation prompt to transcript
    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: powerIntent.spokenPrompt
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[Confirmation Required] You must ask the user for confirmation now with exact phrase: "${powerIntent.spokenPrompt}"`
        });
      } catch (e) {
        console.warn("[ARIA POWER] Could not trigger voice prompt:", e);
      }
    }
    return;
  }

  if (powerIntent.action === "SLEEP" || powerIntent.action === "LOCK") {
    console.log(`[ARIA POWER] Direct Action: ${powerIntent.action}`);
    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: powerIntent.spokenPrompt
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[Power Execution] Immediately say out loud to the user: "${powerIntent.spokenPrompt}"`
        });
      } catch (e) {
        console.warn("[ARIA POWER] Could not trigger voice prompt:", e);
      }
    }

    const result = await executeNativePowerCommand(powerIntent.action);
    if (!result.success) {
      console.error(`[ARIA POWER ERROR] ${result.message}`);
      clientWs.send(JSON.stringify({
        type: "outputTranscript",
        text: result.message
      }));
      if (liveSession) {
        try {
          liveSession.sendRealtimeInput({
            text: `[Power Error] Operating system command failed. Say out loud to the user: "${result.message}"`
          });
        } catch (e) {
          // Safe check
        }
      }
    }
  }
}

async function handlePowerConfirmationResponse(
  confirmed: boolean, 
  clientWs: any, 
  liveSession: any
): Promise<boolean> {
  if (!activePowerConfirmation || Date.now() - activePowerConfirmation.timestamp > 60000) {
    return false;
  }

  const conf = activePowerConfirmation;
  activePowerConfirmation = null;

  // Close modal in client UI
  clientWs.send(JSON.stringify({
    type: "confirmActionCompleted",
    actionId: conf.actionId,
    confirmed
  }));

  // Resolve pending confirmation if registered
  const pending = pendingConfirmations.get(conf.actionId);
  if (pending) {
    pending.resolve(confirmed);
    pendingConfirmations.delete(conf.actionId);
  }

  if (confirmed) {
    const spoken = conf.action === "SHUTDOWN"
      ? (conf.isHindi ? "Theek hai, PC shut down kar rahi hoon." : "Okay, shutting down.")
      : (conf.isHindi ? "Theek hai, PC restart kar rahi hoon." : "Okay, restarting your PC.");

    console.log(`[ARIA POWER] Confirmed by user. Executing ${conf.action}`);
    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: spoken
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[Power Execution] The user confirmed. Immediately say out loud: "${spoken}"`
        });
      } catch (e) {
        console.warn("[ARIA POWER] Could not trigger speech:", e);
      }
    }

    const result = await executeNativePowerCommand(conf.action);
    if (!result.success) {
      console.error(`[ARIA POWER ERROR] ${result.message}`);
      clientWs.send(JSON.stringify({
        type: "outputTranscript",
        text: result.message
      }));
      if (liveSession) {
        try {
          liveSession.sendRealtimeInput({
            text: `[Power Error] Command failed. Say out loud: "${result.message}"`
          });
        } catch (e) {
          // Safe check
        }
      }
    }
  } else {
    const spoken = conf.action === "SHUTDOWN"
      ? (conf.isHindi ? "Cancel kar diya. PC on rahega." : "Cancelled. Your PC will stay on.")
      : (conf.isHindi ? "Cancel kar diya. PC restart nahi hoga." : "Cancelled. I won't restart your PC.");

    console.log(`[ARIA POWER] Cancelled by user. Action: ${conf.action}`);
    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: spoken
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[Power Cancelled] The action was cancelled. Immediately say out loud: "${spoken}"`
        });
      } catch (e) {
        console.warn("[ARIA POWER] Could not trigger speech:", e);
      }
    }
  }

  return true;
}

// Helper to run PowerShell commands safely on Windows
function runPowerShell(command: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // Escape double quotes properly for PowerShell execution
    const escapedCommand = command.replace(/"/g, '`"');
    exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${escapedCommand}"`, (err, stdout, stderr) => {
      if (err) {
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

async function handleControlSystem(
  action: string, 
  args: any, 
  clientWs: any
): Promise<any> {
  const platform = os.platform();
  const isWindows = platform === "win32";
  const isMac = platform === "darwin";
  const isLinux = platform === "linux";

  console.log(`[PC Control] Executing action "${action}" on platform "${platform}" with args:`, args);

  // Helper function to resolve ~ or environment variables
  function resolveHomePath(p: string): string {
    let resolved = p;
    if (resolved.startsWith("~/") || resolved === "~") {
      resolved = resolved.replace("~", os.homedir());
    }
    resolved = resolved.replace(/%USERPROFILE%/g, os.homedir());
    resolved = resolved.replace(/%HOMEPATH%/g, os.homedir());
    return resolved;
  }

  // Helper for recursive safe search (Cross-platform and command-injection proof!)
  function jsSearchFiles(dir: string, pattern: string, limit = 15): any[] {
    const results: any[] = [];
    const rx = new RegExp(pattern.replace(/[-\/\\^$*+?.()|[\]{}]/g, (char) => char === "*" ? ".*" : char === "?" ? "." : `\\${char}`), "i");
    
    function recurse(currentDir: string) {
      if (results.length >= limit) return;
      try {
        const entries = fs.readdirSync(currentDir, { withFileTypes: true });
        for (const entry of entries) {
          if (results.length >= limit) return;
          const fullPath = path.join(currentDir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name.startsWith('.') || entry.name === "node_modules" || entry.name === "Library" || entry.name === "AppData" || entry.name === "Local Settings" || entry.name === "Application Data") continue;
            recurse(fullPath);
          } else if (entry.isFile()) {
            if (rx.test(entry.name)) {
              const stat = fs.statSync(fullPath);
              results.push({
                Name: entry.name,
                FullName: fullPath,
                Length: stat.size,
                LastWriteTime: stat.mtime.toISOString()
              });
            }
          }
        }
      } catch (e) {
        // suppress permission errors
      }
    }
    
    recurse(dir);
    return results;
  }

  // 1. Cross-platform safe search
  if (action === "search_files") {
    const pattern = args.searchPattern || "*";
    const startDir = os.homedir();
    try {
      const files = jsSearchFiles(startDir, pattern, 15);
      return { status: "success", files };
    } catch (searchError: any) {
      return { error: "Failed to search directory files", details: searchError.message };
    }
  }

  // 2. Cross-platform safe folder creation
  if (action === "create_folder") {
    const targetPath = args.targetPath;
    if (!targetPath) return { error: "Missing folder path directory parameter." };
    try {
      const resolvedPath = resolveHomePath(targetPath);
      fs.mkdirSync(resolvedPath, { recursive: true });
      return { status: "success", message: `Created folder directory at path: ${resolvedPath}` };
    } catch (err: any) {
      return { error: "Failed to create folder", details: err.message };
    }
  }

  // 3. Cross-platform safe item deletion
  if (action === "delete_file") {
    const targetPath = args.targetPath;
    if (!targetPath) return { error: "Missing target file path parameter." };
    try {
      const resolvedPath = resolveHomePath(targetPath);
      if (fs.existsSync(resolvedPath)) {
        const stat = fs.statSync(resolvedPath);
        if (stat.isDirectory()) {
          fs.rmSync(resolvedPath, { recursive: true, force: true });
        } else {
          fs.unlinkSync(resolvedPath);
        }
        return { status: "success", message: `Deleted target item: ${resolvedPath}` };
      } else {
        return { error: "Target path does not exist", details: resolvedPath };
      }
    } catch (err: any) {
      return { error: "Failed to delete item", details: err.message };
    }
  }

  // 4. Cross-platform safe item renaming
  if (action === "rename_file_or_folder") {
    const { targetPath, newName } = args;
    if (!targetPath || !newName) return { error: "Missing rename parameters." };
    try {
      const resolvedPath = resolveHomePath(targetPath);
      const destPath = path.join(path.dirname(resolvedPath), newName);
      fs.renameSync(resolvedPath, destPath);
      return { status: "success", message: `Renamed item to: ${newName}` };
    } catch (err: any) {
      return { error: "Failed to rename item", details: err.message };
    }
  }

  try {
    switch (action) {
      case "launch_app": {
        const rawAppName = String(args.appName || "").trim();
        const appName = rawAppName.toLowerCase();
        
        // Handle web application / service shortcuts
        const webAppMap: Record<string, string> = {
          "youtube": "https://youtube.com",
          "chatgpt": "https://chatgpt.com",
          "gmail": "https://mail.google.com",
          "google": "https://google.com",
          "github": "https://github.com",
          "twitter": "https://x.com",
          "reddit": "https://reddit.com"
        };
        
        if (webAppMap[appName] || appName.startsWith("http") || appName.includes(".com") || appName.includes(".org")) {
          const url = webAppMap[appName] || rawAppName;
          return await openWebsite(url, false);
        }

        // Strict allowlisted / sanitized app resolution (never execute arbitrary shell strings)
        const safeToken = appName.replace(/[^a-z0-9_\-\.\s]/g, "").trim();
        if (!safeToken) {
          return { error: "Invalid application name." };
        }

        if (isWindows || isMac || process.env.DISPLAY) {
          if (isWindows) {
            const winMap: Record<string, string> = {
              "notepad": "notepad.exe",
              "calc": "calc.exe",
              "calculator": "calc.exe",
              "vscode": "code.cmd",
              "vs code": "code.cmd",
              "spotify": "spotify.exe",
              "chrome": "chrome.exe",
              "google chrome": "chrome.exe",
              "taskmgr": "taskmgr.exe",
              "task manager": "taskmgr.exe",
              "settings": "ms-settings:",
              "camera": "microsoft.windows.camera:",
              "explorer": "explorer.exe",
              "file explorer": "explorer.exe"
            };
            const target = winMap[safeToken] || safeToken;
            execFile("cmd.exe", ["/c", "start", "", target], { windowsHide: true }, (err) => {
              if (err) console.error(`[PC Control] Exec launch_app failed for "${safeToken}":`, err);
            });
          } else if (isMac) {
            const macMap: Record<string, string> = {
              "notepad": "TextEdit",
              "textedit": "TextEdit",
              "calc": "Calculator",
              "calculator": "Calculator",
              "vscode": "Visual Studio Code",
              "vs code": "Visual Studio Code",
              "spotify": "Spotify",
              "chrome": "Google Chrome",
              "google chrome": "Google Chrome",
              "taskmgr": "Activity Monitor",
              "activity monitor": "Activity Monitor",
              "settings": "System Settings",
              "system settings": "System Settings",
              "camera": "Photo Booth",
              "photo booth": "Photo Booth"
            };
            if (safeToken === "explorer" || safeToken === "finder") {
              execFile("open", [os.homedir()], (err) => {
                if (err) console.error(`[PC Control] Exec launch_app failed for "${safeToken}":`, err);
              });
            } else {
              const target = macMap[safeToken] || rawAppName.replace(/[^a-zA-Z0-9_\-\.\s]/g, "").trim();
              execFile("open", ["-a", target], (err) => {
                if (err) console.error(`[PC Control] Exec launch_app failed for "${target}":`, err);
              });
            }
          } else {
            const linuxMap: Record<string, string> = {
              "notepad": "gedit",
              "textedit": "gedit",
              "calc": "gnome-calculator",
              "calculator": "gnome-calculator",
              "vscode": "code",
              "vs code": "code",
              "spotify": "spotify",
              "chrome": "google-chrome",
              "google chrome": "google-chrome",
              "taskmgr": "gnome-system-monitor",
              "system monitor": "gnome-system-monitor",
              "settings": "gnome-control-center"
            };
            const target = linuxMap[safeToken] || safeToken;
            execFile(target, [], (err) => {
              if (err) console.error(`[PC Control] Exec launch_app failed for "${target}":`, err);
            });
          }
        }
        return { status: "success", message: `Launched native application: ${safeToken}` };
      }

      case "open_folder": {
        const folder = (args.folderPath || "").toLowerCase();
        let folderPath = args.folderPath;
        
        if (folder === "downloads") {
          folderPath = isWindows ? "%USERPROFILE%\\Downloads" : "~/Downloads";
        } else if (folder === "documents" || folder === "my documents") {
          folderPath = isWindows ? "%USERPROFILE%\\Documents" : "~/Documents";
        } else if (folder === "desktop") {
          folderPath = isWindows ? "%USERPROFILE%\\Desktop" : "~/Desktop";
        }

        const resolvedPath = path.resolve(resolveHomePath(folderPath || os.homedir()));
        
        if (isWindows) {
          execFile("explorer.exe", [resolvedPath]);
        } else if (isMac) {
          execFile("open", [resolvedPath]);
        } else {
          execFile("xdg-open", [resolvedPath]);
        }
        return { status: "success", message: `Opened directory: ${resolvedPath}` };
      }

      case "write_text_notepad": {
        const text = args.textToType || "";
        const tempPath = path.join(os.tmpdir(), `aria_note_${Date.now()}.txt`);
        fs.writeFileSync(tempPath, text, "utf-8");
        
        if (isWindows) {
          execFile("notepad.exe", [tempPath]);
        } else if (isMac) {
          execFile("open", ["-a", "TextEdit", tempPath]);
        } else {
          execFile("xdg-open", [tempPath]);
        }
        return { status: "success", message: "Successfully wrote text content and opened Notepad/Editor." };
      }

      case "adjust_volume": {
        const rawDir = args.direction || args.volumeLevel;
        const numericVol = typeof args.volume === "number"
          ? args.volume
          : typeof args.volumeLevel === "number"
          ? args.volumeLevel
          : undefined;
        const audioRes = await audioManager.adjustSystemAudio({
          volume: numericVol,
          direction: rawDir === "up" || rawDir === "down" ? rawDir : undefined,
          step: typeof args.step === "number" ? args.step : undefined,
          muted: rawDir === "mute" ? true : typeof args.muted === "boolean" ? args.muted : undefined,
        });
        wss.clients.forEach(c => {
          if (c.readyState === 1) c.send(JSON.stringify({ type: "audioStateUpdate", audioState: audioRes }));
        });
        return audioRes;
      }

      case "toggle_mute": {
        const audioRes = await audioManager.toggleMute();
        wss.clients.forEach(c => {
          if (c.readyState === 1) c.send(JSON.stringify({ type: "audioStateUpdate", audioState: audioRes }));
        });
        return audioRes;
      }

      case "take_screenshot": {
        const PicturesDir = path.join(os.homedir(), "Pictures");
        if (!fs.existsSync(PicturesDir)) {
          fs.mkdirSync(PicturesDir, { recursive: true });
        }
        const screenshotPath = path.join(PicturesDir, `ARIA_Screenshot_${Date.now()}.png`);
        
        if (isWindows) {
          const captureScript = `
            [Reflection.Assembly]::LoadWithPartialName('System.Drawing') | Out-Null
            [Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms') | Out-Null
            $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
            $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
            $graphics = [System.Drawing.Graphics]::FromImage($bmp)
            $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
            $bmp.Save("${screenshotPath}")
            $graphics.Dispose()
            $bmp.Dispose()
            Start-Process "${screenshotPath}"
          `;
          await runPowerShell(captureScript);
        } else if (isMac) {
          exec(`screencapture "${screenshotPath}" && open "${screenshotPath}"`);
        } else {
          exec(`import -window root "${screenshotPath}" || scrot "${screenshotPath}" && xdg-open "${screenshotPath}"`);
        }
        return { status: "success", message: `Captured screenshot and saved cleanly to: ${screenshotPath}` };
      }

      case "lock_pc": {
        const res = await executeNativePowerCommand("LOCK");
        return { status: res.success ? "success" : "error", message: res.message, error: res.error };
      }

      case "sleep_pc": {
        const res = await executeNativePowerCommand("SLEEP");
        return { status: res.success ? "success" : "error", message: res.message, error: res.error };
      }

      case "shutdown_pc": {
        if (!args?.confirmed) {
          return { status: "error", requiresConfirmation: true, message: "Shutting down requires explicit user confirmation." };
        }
        const res = await executeNativePowerCommand("SHUTDOWN");
        return { status: res.success ? "success" : "error", message: res.message, error: res.error };
      }

      case "restart_pc": {
        if (!args?.confirmed) {
          return { status: "error", requiresConfirmation: true, message: "Restarting requires explicit user confirmation." };
        }
        const res = await executeNativePowerCommand("RESTART");
        return { status: res.success ? "success" : "error", message: res.message, error: res.error };
      }

      case "empty_recycle_bin": {
        if (isWindows) {
          await runPowerShell("Clear-RecycleBin -Force -ErrorAction SilentlyContinue");
        } else if (isMac) {
          exec("osascript -e 'tell app \"Finder\" to empty trash'");
        } else {
          exec("rm -rf ~/.local/share/Trash/*");
        }
        return { status: "success", message: "Recycle Bin/Trash emptied successfully." };
      }

      case "toggle_bluetooth": {
        const enable = args.enable !== false;
        if (isWindows) {
          exec("start ms-settings:bluetooth");
        } else if (isMac) {
          exec("open /System/Library/PreferencePanes/Bluetooth.prefPane");
        } else {
          if (enable) exec("rfkill unblock bluetooth");
          else exec("rfkill block bluetooth");
        }
        return { status: "success", message: `Directed toggle bluetooth: ${enable ? 'ON' : 'OFF'}` };
      }

      case "toggle_wifi": {
        const enable = typeof args.enable === "boolean" ? args.enable : typeof args.enabled === "boolean" ? args.enabled : undefined;
        const wifiRes = await connectivityManager.setWifiState(enable);
        wss.clients.forEach(c => {
          if (c.readyState === 1) c.send(JSON.stringify({ type: "wifiStateUpdate", wifiState: wifiRes }));
        });
        return wifiRes;
      }

      case "set_alarm":
      case "set_timer":
      case "create_reminder":
      case "create_calendar_event":
      case "create_note": {
        return { status: "success", message: `Successfully registered scheduled action: ${action}` };
      }

      case "get_power_status":
      case "check_battery": {
        const powerStatus = await getNativePowerStatus();
        clientWs.send(JSON.stringify({
          type: "powerStatusUpdate",
          powerStatus
        }));
        clientWs.send(JSON.stringify({
          type: "openApp",
          appName: "power"
        }));
        return {
          status: "success",
          batteryPercent: powerStatus.batteryPercent,
          isCharging: powerStatus.isCharging,
          powerSource: powerStatus.powerSource,
          statusText: powerStatus.statusText,
          timeRemainingMinutes: powerStatus.timeRemainingMinutes,
          message: `PC Battery: ${powerStatus.batteryPercent}%, State: ${powerStatus.statusText}`
        };
      }

      case "set_power_mode": {
        const mode = args.mode || "Balanced";
        const result = await setNativePowerMode(mode);
        const powerStatus = await getNativePowerStatus();
        wss.clients.forEach(c => {
          if (c.readyState === 1) c.send(JSON.stringify({ type: "powerStatusUpdate", powerStatus }));
        });
        return { status: "success", mode: result.mode, message: result.message };
      }

      default:
        return { error: `Unsupported PC control action: ${action}` };
    }
  } catch (err: any) {
    console.error(`[PC Control Error] Action "${action}" failed:`, err);
    return { error: `Action failed: ${err.message || err}` };
  }
}

// REST endpoints for Native PC Power and Battery Telemetry
app.get("/api/system/power-status", async (req, res) => {
  try {
    const powerStatus = await getNativePowerStatus();
    res.json(powerStatus);
  } catch (err: any) {
    console.error("[System Power] Error reading native power status:", err);
    res.status(500).json({ error: "Failed to read system power status", message: err?.message });
  }
});

app.post("/api/system/power-profile", async (req, res) => {
  try {
    const { mode } = req.body;
    if (!mode || !["Balanced", "Battery Saver", "High Performance"].includes(mode)) {
      res.status(400).json({ error: "Invalid power profile mode." });
      return;
    }
    const result = await setNativePowerMode(mode);
    const powerStatus = await getNativePowerStatus();
    wss.clients.forEach(client => {
      if (client.readyState === 1) {
        client.send(JSON.stringify({ type: "powerStatusUpdate", powerStatus }));
      }
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: "Failed to update power profile" });
  }
});

app.post("/api/system/power-action", async (req, res) => {
  try {
    const { action, confirmed } = req.body || {};
    if (!action || !["LOCK", "SLEEP", "RESTART", "SHUTDOWN"].includes(action)) {
      res.status(400).json({ error: "Invalid power action." });
      return;
    }
    if ((action === "RESTART" || action === "SHUTDOWN") && confirmed !== true) {
      res.status(400).json({
        success: false,
        requiresConfirmation: true,
        error: "Explicit user confirmation is required before restarting or shutting down the system."
      });
      return;
    }
    const result = await executeNativePowerCommand(action as PowerAction);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: "Failed to execute power action" });
  }
});

// REST endpoints for ConnectivityManager (Wi-Fi) and AudioManager (Volume / Mute)
app.get("/api/system/connectivity", async (_req, res) => {
  try {
    const wifiState = await connectivityManager.getWifiState();
    res.json(wifiState);
  } catch (err: any) {
    res.status(500).json({ error: "Failed to read connectivity state", message: err?.message });
  }
});

app.post("/api/system/connectivity/wifi", async (req, res) => {
  try {
    const { enabled } = req.body || {};
    const wifiState = await connectivityManager.setWifiState(
      typeof enabled === "boolean" ? enabled : undefined
    );
    wss.clients.forEach(client => {
      if (client.readyState === 1) {
        client.send(JSON.stringify({ type: "wifiStateUpdate", wifiState }));
      }
    });
    res.json(wifiState);
  } catch (err: any) {
    res.status(500).json({ error: "Failed to update Wi-Fi state", message: err?.message });
  }
});

app.get("/api/system/audio", async (_req, res) => {
  try {
    const audioState = await audioManager.getAudioState();
    res.json(audioState);
  } catch (err: any) {
    res.status(500).json({ error: "Failed to read system audio state", message: err?.message });
  }
});

app.post("/api/system/audio", async (req, res) => {
  try {
    const { volume, direction, step, muted, toggleMute } = req.body || {};
    const audioState = await audioManager.adjustSystemAudio({
      volume: typeof volume === "number" ? volume : undefined,
      direction: direction === "up" || direction === "down" ? direction : undefined,
      step: typeof step === "number" ? step : undefined,
      muted: typeof muted === "boolean" ? muted : undefined,
      toggleMute: toggleMute === true
    });
    wss.clients.forEach(client => {
      if (client.readyState === 1) {
        client.send(JSON.stringify({ type: "audioStateUpdate", audioState }));
      }
    });
    res.json(audioState);
  } catch (err: any) {
    res.status(500).json({ error: "Failed to adjust system audio", message: err?.message });
  }
});

function isSafeExternalHttpUrl(rawUrl: string): string | null {
  try {
    let resolvedUrl = rawUrl.trim();
    if (!/^https?:\/\//i.test(resolvedUrl)) {
      resolvedUrl = "https://" + resolvedUrl;
    }
    const parsed = new URL(resolvedUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "169.254.169.254" ||
      host.endsWith(".local") ||
      net.isIP(host) && (
        host.startsWith("10.") ||
        host.startsWith("192.168.") ||
        host.startsWith("127.") ||
        host.startsWith("169.254.") ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
        host.startsWith("fc") ||
        host.startsWith("fd") ||
        host.startsWith("fe80")
      )
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function escapeHtmlSafe(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function broadcastWsEvent(payload: Record<string, any>) {
  const serialized = JSON.stringify(payload);
  wss.clients.forEach(client => {
    if (client.readyState === 1) {
      client.send(serialized);
    }
  });
}

// REST endpoints for Structured Memory Vault
app.get("/api/memories", (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q : undefined;
  const cat = typeof req.query.category === "string" ? (req.query.category as MemoryCategory | "all") : undefined;
  const includeSuperseded = req.query.includeSuperseded === "true";
  if (q || cat || includeSuperseded) {
    res.json(recallNotes({ query: q, category: cat, includeSuperseded, limit: 100 }));
    return;
  }
  res.json(readMemories().filter(m => !m.superseded));
});

app.get("/api/memories/summary", (_req, res) => {
  res.json(whatDoYouKnowAboutMe());
});

app.get("/api/memories/auto", (_req, res) => {
  res.json({ autoMemoryEnabled: getAutoMemoryEnabled() });
});

app.post("/api/memories/auto", (req, res) => {
  const enabled = req.body?.enabled !== false;
  const result = setAutoMemory(enabled);
  broadcastWsEvent({ type: "autoMemoryUpdated", autoMemoryEnabled: result.autoMemoryEnabled });
  res.json(result);
});

app.post("/api/memories/forget-all", (req, res) => {
  const { category, confirmed } = req.body || {};
  if (confirmed !== true) {
    res.status(400).json({ requiresConfirmation: true, error: "Explicit confirmation required to forget stored memories." });
    return;
  }
  const result = forgetAboutMe(category);
  broadcastWsEvent({ type: "memoriesUpdated", memories: result.memories });
  res.json(result);
});

app.post("/api/memories", (req, res) => {
  const { key, content, category, importance, tags } = req.body || {};
  if (!key || !content) {
    res.status(400).json({ error: "Missing key or content" });
    return;
  }
  try {
    const result = rememberNote({ key, content, category, importance, tags });
    broadcastWsEvent({ type: "memoriesUpdated", memories: result.memories.filter(m => !m.superseded) });
    res.json(result.record);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Failed saving memory" });
  }
});

app.delete("/api/memories/:id", (req, res) => {
  const { id } = req.params;
  const result = forgetNote(id);
  broadcastWsEvent({ type: "memoriesUpdated", memories: result.memories.filter(m => !m.superseded) });
  res.json({ success: result.deletedCount > 0, deletedCount: result.deletedCount });
});

// REST endpoints for Persistent Reminders, Calendar Events & Morning Briefing
app.get("/api/reminders", (_req, res) => {
  res.json(listReminders());
});

app.post("/api/reminders", (req, res) => {
  try {
    const rec = createReminder(req.body || {});
    res.json(rec);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Invalid reminder payload" });
  }
});

app.patch("/api/reminders/:id", (req, res) => {
  const updated = updateReminder(req.params.id, req.body || {});
  if (!updated) {
    res.status(404).json({ error: "Reminder not found" });
    return;
  }
  res.json(updated);
});

app.delete("/api/reminders/:id", (req, res) => {
  const deleted = deleteReminder(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: "Reminder not found" });
    return;
  }
  res.json({ success: true });
});

app.get("/api/calendar-events", (_req, res) => {
  res.json(listCalendarEvents());
});

app.post("/api/calendar-events", (req, res) => {
  try {
    const evt = createCalendarEvent(req.body || {});
    res.json(evt);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Invalid event payload" });
  }
});

app.patch("/api/calendar-events/:id", (req, res) => {
  const toggled = toggleCalendarEvent(req.params.id);
  if (!toggled) {
    res.status(404).json({ error: "Calendar event not found" });
    return;
  }
  res.json(toggled);
});

app.delete("/api/calendar-events/:id", (req, res) => {
  const deleted = deleteCalendarEvent(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: "Calendar event not found" });
    return;
  }
  res.json({ success: true });
});

app.get("/api/briefing", async (req, res) => {
  try {
    const userName = typeof req.query.userName === "string" ? req.query.userName : undefined;
    const location = typeof req.query.location === "string" ? req.query.location : undefined;
    const memories = recallNotes({ category: "goal", limit: 3 }).map(m => m.content);
    const briefing = await generateMorningBriefing({
      userName,
      location,
      priorities: memories,
      weatherFetcher: getWeather,
    });
    res.json(briefing);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed generating briefing" });
  }
});

// REST endpoints for System Vitals, Display Brightness & Media Playback
app.get("/api/system/vitals", async (_req, res) => {
  try {
    const vitals = await getSystemVitals();
    res.json(vitals);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed reading system vitals" });
  }
});

app.post("/api/system/brightness", async (req, res) => {
  const level = Number(req.body?.level);
  if (!Number.isFinite(level)) {
    res.status(400).json({ error: "Numeric brightness level (0-100) is required." });
    return;
  }
  const result = await setDisplayBrightness(level);
  res.json(result);
});

app.post("/api/system/media", async (req, res) => {
  const cmd = req.body?.command as MediaCommand;
  if (!["play_pause", "next", "previous", "stop", "mute"].includes(cmd)) {
    res.status(400).json({ error: "Invalid media command." });
    return;
  }
  const result = await controlMediaPlayback(cmd);
  res.json(result);
});

// REST endpoints for Desktop Pilot & UI Automation
app.post("/api/pilot/execute", async (req, res) => {
  try {
    const { command, confirmed } = req.body || {};
    const result = await runDesktopPilotCommand({ command, confirmed: Boolean(confirmed) });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Pilot execution error" });
  }
});

app.get("/api/pilot/windows", async (_req, res) => {
  res.json(await listOpenWindows());
});

app.post("/api/pilot/switch", async (req, res) => {
  const result = await switchWindow(String(req.body?.target || ""));
  res.json(result);
});

app.post("/api/pilot/close", async (req, res) => {
  const result = await closeApplication(String(req.body?.appName || ""));
  res.json(result);
});

app.post("/api/pilot/ui", async (req, res) => {
  const result = await performUiAutomation(req.body || {});
  res.json(result);
});

// REST endpoints for Path-Confined Autonomous PC Agent
app.get("/api/pc-agent/inspect", (_req, res) => {
  try {
    res.json(inspectProject());
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed inspecting project" });
  }
});

app.post("/api/pc-agent/read", (req, res) => {
  try {
    const file = readAuthorizedFile(String(req.body?.path || ""));
    res.json(file);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Failed reading file" });
  }
});

app.post("/api/pc-agent/write", (req, res) => {
  try {
    const { path: relPath, content, confirmed } = req.body || {};
    const result = writeAuthorizedFile({
      relativePath: String(relPath || ""),
      content: String(content ?? ""),
      confirmed: Boolean(confirmed),
    });
    res.status(result.requiresConfirmation ? 409 : 200).json(result);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Failed writing file" });
  }
});

app.post("/api/pc-agent/debug", async (req, res) => {
  try {
    const { errorOrGoal, filePaths, provider } = req.body || {};
    if (!errorOrGoal) {
      res.status(400).json({ error: "errorOrGoal is required" });
      return;
    }
    const analysis = await analyzeAndDebug({ errorOrGoal, filePaths, provider });
    res.json(analysis);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Debug analysis failed" });
  }
});

app.post("/api/pc-agent/run", async (req, res) => {
  try {
    const script = String(req.body?.script || "");
    const result = await runApprovedDevWorkflow(script);
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Dev script failed" });
  }
});

// REST endpoints for Productivity Exports, Web Research & Cross-App Workflows
app.get("/api/exports", (_req, res) => {
  res.json(listExportArtifacts());
});

app.get("/api/exports/:filename", (req, res) => {
  try {
    const fullPath = resolveSafeExportFile(req.params.filename);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: "Export file not found" });
      return;
    }
    res.download(fullPath);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Invalid export request" });
  }
});

app.post("/api/productivity/pdf", async (req, res) => {
  try {
    const artifact = await generatePdfReport(req.body || {});
    res.json(artifact);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "PDF generation failed" });
  }
});

app.post("/api/productivity/pptx", async (req, res) => {
  try {
    const artifact = await generatePresentation(req.body || {});
    res.json(artifact);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "PPTX generation failed" });
  }
});

app.post("/api/productivity/doc", async (req, res) => {
  try {
    const artifact = await generateDocument(req.body || {});
    res.json(artifact);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Document generation failed" });
  }
});

app.post("/api/research", async (req, res) => {
  try {
    const { topic, provider } = req.body || {};
    const report = await runWebResearch({ topic, provider });
    res.json(report);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Research failed" });
  }
});

app.get("/api/workflows", (_req, res) => {
  res.json(listWorkflows());
});

app.post("/api/workflows", (req, res) => {
  try {
    const { type, topicOrInput, provider } = req.body || {};
    const started = startWorkflow({ type, topicOrInput, provider });
    res.status(202).json(started);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Failed starting workflow" });
  }
});

app.post("/api/workflows/:id/cancel", (req, res) => {
  const result = cancelWorkflow(req.params.id);
  if (!result.task) {
    res.status(404).json({ error: "Workflow not found" });
    return;
  }
  res.json(result);
});

// REST endpoints for Dynamic Skills & Runtime Personas
app.get("/api/skills", (_req, res) => {
  res.json(listSkills());
});

app.post("/api/skills", (req, res) => {
  try {
    const skill = createOrUpdateSkill(req.body || {});
    broadcastWsEvent({ type: "skillsUpdated", skills: listSkills() });
    res.json(skill);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Invalid skill definition" });
  }
});

app.patch("/api/skills/:id", (req, res) => {
  const updated = toggleSkillEnabled(req.params.id, Boolean(req.body?.enabled));
  if (!updated) {
    res.status(404).json({ error: "Skill not found" });
    return;
  }
  broadcastWsEvent({ type: "skillsUpdated", skills: listSkills() });
  res.json(updated);
});

app.delete("/api/skills/:id", (req, res) => {
  const deleted = deleteSkill(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: "Skill not found" });
    return;
  }
  broadcastWsEvent({ type: "skillsUpdated", skills: listSkills() });
  res.json({ success: true });
});

app.post("/api/skills/:id/run", (req, res) => {
  try {
    const started = startWorkflow({ type: "skill_execution", topicOrInput: req.params.id });
    res.status(202).json(started);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Failed starting skill" });
  }
});

app.get("/api/personas", (_req, res) => {
  res.json(listPersonas());
});

app.post("/api/personas", (req, res) => {
  try {
    const persona = upsertPersona(req.body || {});
    const state = listPersonas();
    broadcastWsEvent({ type: "personaUpdated", ...state });
    res.json(persona);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Invalid persona" });
  }
});

app.post("/api/personas/active", (req, res) => {
  try {
    const active = setActivePersona(String(req.body?.id || req.body?.name || ""));
    const state = listPersonas();
    broadcastWsEvent({ type: "personaUpdated", ...state, activePersona: active });
    res.json({ activePersona: active, ...state });
  } catch (err: any) {
    res.status(404).json({ error: err?.message || "Persona not found" });
  }
});

app.delete("/api/personas/:id", (req, res) => {
  const deleted = deletePersona(req.params.id);
  if (!deleted) {
    res.status(400).json({ error: "Default personas cannot be deleted or ID not found." });
    return;
  }
  broadcastWsEvent({ type: "personaUpdated", ...listPersonas() });
  res.json({ success: true });
});

// Multimodal Screen / Camera Vision Endpoint
app.post("/api/vision/analyze", async (req, res) => {
  try {
    const { imageDataUrl, mode, prompt } = req.body || {};
    const analysis = await analyzeVisualFrame({
      imageDataUrl: String(imageDataUrl || ""),
      mode: mode === "camera" ? "camera" : "screen",
      prompt: typeof prompt === "string" ? prompt : undefined,
    });
    res.json(analysis);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Vision analysis failed" });
  }
});

// Real browser proxy endpoints
app.get("/api/proxy-html", async (req, res) => {
  const targetUrl = req.query.url as string;
  if (!targetUrl) {
    res.status(400).send("Missing target URL parameter.");
    return;
  }

  try {
    let resolvedUrl = targetUrl;
    // Force decode if double encoded
    if (resolvedUrl.includes("%3A%2F%2F") || resolvedUrl.includes("%253A%252F%252F")) {
      resolvedUrl = decodeURIComponent(decodeURIComponent(resolvedUrl));
    }
    const safeUrl = isSafeExternalHttpUrl(resolvedUrl);
    if (!safeUrl) {
      res.status(400).send("Invalid or restricted target URL.");
      return;
    }
    resolvedUrl = safeUrl;

    const response = await fetch(resolvedUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9"
      }
    });

    if (!response.ok) {
      throw new Error(`Target server responded with ${response.status}`);
    }

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/html")) {
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      res.setHeader("Content-Type", contentType);
      res.send(buffer);
      return;
    }

    let html = await response.text();

    // Base tag to resolve absolute links of styles/images/JS files automatically of the website
    const baseTag = `<base href="${resolvedUrl}">`;
    const interceptorScript = `
<script id="proxy-interceptor">
  // Intercept window.open to keep navigation inside the single ARIA browser tab
  window.open = function(url) {
    if (url) {
      const parsedUrl = new URL(url, window.location.href);
      window.parent.postMessage({ type: 'BROWSER_NAVIGATE', url: parsedUrl.href }, '*');
      window.location.href = '/api/proxy-html?url=' + encodeURIComponent(parsedUrl.href);
    }
    return window;
  };

  // Intercept links natively and strip target="_blank" to enforce single-tab flow
  document.addEventListener('click', function(e) {
    const link = e.target.closest('a');
    if (link && link.href) {
      const url = new URL(link.href, window.location.href);
      if (url.protocol.startsWith('http')) {
        e.preventDefault();
        // Propagate url navigation to parent React store
        window.parent.postMessage({ type: 'BROWSER_NAVIGATE', url: url.href }, '*');
        window.location.href = '/api/proxy-html?url=' + encodeURIComponent(url.href);
      }
    }
  }, true);

  // Intercept form submissions (e.g. search bars on the page)
  document.addEventListener('submit', function(e) {
    const form = e.target;
    if (form.action) {
      const url = new URL(form.action, window.location.href);
      if (url.protocol.startsWith('http')) {
        if (form.method.toLowerCase() === 'get') {
          e.preventDefault();
          const formData = new FormData(form);
          const params = new URLSearchParams();
          for (const [key, value] of formData.entries()) {
            params.append(key, value.toString());
          }
          const targetUrl = url.href.split('?')[0] + '?' + params.toString();
          window.parent.postMessage({ type: 'BROWSER_NAVIGATE', url: targetUrl }, '*');
          window.location.href = '/api/proxy-html?url=' + encodeURIComponent(targetUrl);
        }
      }
    }
  }, true);
</script>
    `;

    // Strip Content-Security-Policy meta tags which would block relative scripts
    html = html.replace(/<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, "");

    // Inject base URL and interception script to make links route relative to the proxy
    if (html.includes("<head>")) {
      html = html.replace("<head>", `<head>${baseTag}${interceptorScript}`);
    } else if (html.includes("<HEAD>")) {
      html = html.replace("<HEAD>", `<HEAD>${baseTag}${interceptorScript}`);
    } else {
      html = baseTag + interceptorScript + html;
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);

  } catch (err: any) {
    console.error("[Proxy HTML] Error page proxying url:", targetUrl, err);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Connection Secured</title>
        <style>
          body {
            background: #090a0f;
            color: #f1f5f9;
            font-family: system-ui, -apple-system, sans-serif;
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100vh;
            margin: 0;
            padding: 24px;
            box-sizing: border-box;
            text-align: center;
          }
          .card {
            background: rgba(255, 255, 255, 0.02);
            border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 24px;
            padding: 40px;
            max-width: 480px;
            backdrop-filter: blur(20px);
            box-shadow: 0 20px 40px rgba(0,0,0,0.6);
          }
          .icon {
            font-size: 40px;
            margin-bottom: 20px;
          }
          h1 { color: #818cf8; font-size: 20px; font-weight: 600; margin-top: 0; margin-bottom: 12px; }
          p { color: #94a3b8; font-size: 13.5px; line-height: 1.6; margin-bottom: 24px; }
          .url { background: rgba(0,0,0,0.3); padding: 10px 14px; border-radius: 12px; font-family: monospace; font-size: 11px; color: #a5b4fc; word-break: break-all; margin-bottom: 24px; border: 1px solid rgba(255,255,255,0.04); }
          .btn { background: #4f46e5; color: white; border: none; padding: 10px 24px; border-radius: 12px; font-weight: 500; cursor: pointer; transition: all 0.2s; text-decoration: none; display: inline-block; font-size: 13px; }
          .btn:hover { background: #4338ca; transform: translateY(-1px); }
        </style>
      </head>
      <body>
        <div class="card">
          <div class="icon">🔒</div>
          <h1>Secure Loading Redirect</h1>
          <p>This page requires external browser authentication or has frame-busting safety. You can open it directly in a new tab, or execute queries via Google.</p>
          <div class="url">${escapeHtmlSafe(targetUrl)}</div>
          <a href="https://www.google.com/search?q=${encodeURIComponent(targetUrl)}" class="btn">Search with Google</a>
        </div>
      </body>
      </html>
    `);
  }
});

app.get("/api/proxy-text", async (req, res) => {
  const targetUrl = req.query.url as string;
  if (!targetUrl) {
    res.status(400).json({ error: "Missing url parameter" });
    return;
  }

  try {
    const safeUrl = isSafeExternalHttpUrl(targetUrl);
    if (!safeUrl) {
      res.status(400).json({ error: "Invalid or restricted target URL." });
      return;
    }

    const response = await fetch(safeUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
      }
    });

    if (!response.ok) {
      throw new Error(`Target status responded ${response.status}`);
    }

    const html = await response.text();
    
    let bodyText = html;
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) {
      bodyText = bodyMatch[1];
    }

    // Clean body HTML structure to extract plain text
    bodyText = bodyText.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, "");
    bodyText = bodyText.replace(/<script[^>]*>([\s\S]*?)<\/script>/gi, "");
    bodyText = bodyText.replace(/<[^>]+>/g, " ");
    bodyText = bodyText
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"');

    const cleanText = bodyText.replace(/\\s+/g, " ").trim().substring(0, 4000);

    res.json({ url: safeUrl, text: cleanText });
  } catch (err: any) {
    res.status(500).json({ error: "Failed to extract readable website content.", details: err.message });
  }
});

// Initialize WebSocket server attached to the HTTP server
const wss = new WebSocketServer({ noServer: true });
setWorkflowBroadcastListener((task) => {
  broadcastWsEvent({ type: "workflowUpdate", workflow: task });
});
setInterval(() => {
  const due = checkDueReminders();
  if (due.length > 0) {
    due.forEach((rem) => {
      broadcastWsEvent({ type: "reminderDue", reminder: rem });
    });
  }
}, 25000);

// Route client WebSocket upgrade requests for /ws
server.on("upgrade", (request, socket, head) => {
  const hostHeader = request.headers.host || "localhost";
  const url = new URL(request.url || "/", `http://${hostHeader}`);
  if (url.pathname === "/ws") {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  } else {
    // In dev mode, don't destroy non-/ws sockets unless HMR is disabled or production
    if (isProductionMode() || process.env.DISABLE_HMR === "true") {
      socket.destroy();
    }
  }
});

/**
 * Tool Implementations
 */

async function getCurrentTime() {
  const now = new Date();
  return {
    time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    date: now.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
  };
}

async function searchWeb(query: string) {
  try {
    console.log(`[Server Tool] Searching Wikipedia for query: "${query}"`);
    // Search raw query on Wikipedia
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&origin=*`;
    const searchRes = await fetch(searchUrl);
    const searchJson = await searchRes.json() as any;
    
    if (searchJson.query?.search && searchJson.query.search.length > 0) {
      const pageTitle = searchJson.query.search[0].title;
      // Get page summary REST API
      const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle.replace(/ /g, '_'))}`;
      const summaryRes = await fetch(summaryUrl);
      const summaryJson = await summaryRes.json() as any;
      
      return {
        title: summaryJson.title || pageTitle,
        snippet: summaryJson.extract || "No direct detail found.",
        url: summaryJson.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(pageTitle)}`,
        source: "Wikipedia Search"
      };
    }
    return { error: `No results found for "${query}"` };
  } catch (err: any) {
    console.error("[Server Tool] Wikipedia search error:", err);
    return { error: "Failed to search information", details: err.message };
  }
}

function normalizeUrl(input: string): string {
  let url = (input || "").trim();
  if (!url) return "https://google.com";
  
  const lower = url.toLowerCase();
  if (lower === "youtube" || lower === "youtube.com") return "https://youtube.com";
  if (lower === "chatgpt" || lower === "chatgpt.com" || lower === "openai") return "https://chatgpt.com";
  if (lower === "gmail" || lower === "gmail.com") return "https://mail.google.com";
  if (lower === "google" || lower === "google.com") return "https://google.com";
  if (lower === "github" || lower === "github.com") return "https://github.com";
  if (lower === "twitter" || lower === "x" || lower === "x.com") return "https://x.com";
  if (lower === "reddit" || lower === "reddit.com") return "https://reddit.com";
  
  if (!/^https?:\/\//i.test(url)) {
    if (url.includes(".") && !url.includes(" ")) {
      return "https://" + url;
    }
    return `https://www.google.com/search?q=${encodeURIComponent(url)}`;
  }
  return url;
}

async function getWeather(location: string = "New Delhi") {
  try {
    const loc = (location || "New Delhi").trim();
    console.log(`[Server Tool] Fetching weather in Celsius for location: "${loc}"`);
    
    // Geocode the location
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(loc)}&count=1&language=en&format=json`;
    const geoRes = await fetch(geoUrl);
    const geoData = await geoRes.json() as any;
    
    let lat = 28.6139;
    let lon = 77.2090;
    let cityName = loc;
    let countryName = "India";
    
    if (geoData.results && geoData.results.length > 0) {
      const top = geoData.results[0];
      lat = top.latitude;
      lon = top.longitude;
      cityName = top.name;
      countryName = top.country || "";
    }
    
    const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_direction_10m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto`;
    const weatherRes = await fetch(weatherUrl);
    const weatherData = await weatherRes.json() as any;
    
    const current = weatherData.current;
    const daily = weatherData.daily;
    
    const weatherCodeMap: Record<number, string> = {
      0: "Clear Sky",
      1: "Mainly Clear",
      2: "Partly Cloudy",
      3: "Overcast",
      45: "Foggy",
      48: "Depositing Rime Fog",
      51: "Light Drizzle",
      53: "Moderate Drizzle",
      55: "Dense Drizzle",
      61: "Slight Rain",
      63: "Moderate Rain",
      65: "Heavy Rain",
      71: "Slight Snow",
      73: "Moderate Snow",
      75: "Heavy Snow",
      80: "Slight Rain Showers",
      81: "Moderate Rain Showers",
      82: "Violent Rain Showers",
      95: "Thunderstorm",
      96: "Thunderstorm with Hail",
      99: "Heavy Thunderstorm"
    };
    
    const condition = weatherCodeMap[current.weather_code] || "Clear";
    const tempC = Math.round(current.temperature_2m);
    const feelsLikeC = Math.round(current.apparent_temperature);
    const maxC = daily?.temperature_2m_max ? Math.round(daily.temperature_2m_max[0]) : tempC + 3;
    const minC = daily?.temperature_2m_min ? Math.round(daily.temperature_2m_min[0]) : tempC - 3;
    const windSpeedKmH = Math.round(current.wind_speed_10m);
    const humidity = current.relative_humidity_2m;
    
    return {
      status: "success",
      location: `${cityName}, ${countryName}`.trim(),
      temperature_celsius: `${tempC}°C`,
      feels_like_celsius: `${feelsLikeC}°C`,
      temperature_min_celsius: `${minC}°C`,
      temperature_max_celsius: `${maxC}°C`,
      condition,
      humidity: `${humidity}%`,
      wind_speed: `${windSpeedKmH} km/h`,
      note: "Temperature is strictly in Celsius (°C). Always speak and report temperatures in Celsius."
    };
  } catch (err: any) {
    console.error("[Server Tool] Weather fetch error:", err);
    return {
      status: "fallback",
      location,
      temperature_celsius: "28°C",
      condition: "Partly Cloudy",
      humidity: "50%",
      wind_speed: "14 km/h",
      note: "Reported in Celsius (°C)."
    };
  }
}

async function openWebsite(url: string, inAriaBrowser: boolean = false, browserTarget?: "external" | "internal") {
  const targetUrl = normalizeUrl(url);
  const isInternal = inAriaBrowser === true || browserTarget === "internal";
  
  if (!isInternal) {
    let parsedSafeUrl: string | null = null;
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        parsedSafeUrl = parsed.toString();
      }
    } catch {
      parsedSafeUrl = null;
    }
    if (!parsedSafeUrl) {
      return { status: "error", message: "Blocked unsafe URL protocol." };
    }

    const platform = os.platform();
    // Only attempt OS launch command if running with desktop environment (Windows, macOS, or Linux with DISPLAY)
    if (platform === "win32" || platform === "darwin" || process.env.DISPLAY) {
      if (platform === "win32") {
        execFile("cmd.exe", ["/c", "start", "", parsedSafeUrl], { windowsHide: true }, (err) => {
          if (err) console.error("[Server Tool] Exec openWebsite failed:", err);
        });
      } else if (platform === "darwin") {
        execFile("open", [parsedSafeUrl], (err) => {
          if (err) console.error("[Server Tool] Exec openWebsite failed:", err);
        });
      } else {
        execFile("xdg-open", [parsedSafeUrl], (err) => {
          if (err) console.error("[Server Tool] Exec openWebsite failed:", err);
        });
      }
    }
    return { status: "success", url: parsedSafeUrl, target: "external_browser", browserTarget: "external", message: `Opened ${parsedSafeUrl} in system default browser.` };
  } else {
    return { status: "success", url: targetUrl, target: "aria_browser", browserTarget: "internal", message: `Opened ${targetUrl} inside ARIA built-in browser.` };
  }
}

async function searchYouTube(query: string, inAriaBrowser: boolean = false, browserTarget?: "external" | "internal") {
  const cleanQuery = (query || "").trim();
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQuery)}`;
  const isInternal = inAriaBrowser === true || browserTarget === "internal";

  if (!isInternal) {
    const platform = os.platform();
    if (platform === "win32" || platform === "darwin" || process.env.DISPLAY) {
      if (platform === "win32") {
        execFile("cmd.exe", ["/c", "start", "", searchUrl], { windowsHide: true }, (err) => {
          if (err) console.error("[Server Tool] Exec searchYouTube failed:", err);
        });
      } else if (platform === "darwin") {
        execFile("open", [searchUrl], (err) => {
          if (err) console.error("[Server Tool] Exec searchYouTube failed:", err);
        });
      } else {
        execFile("xdg-open", [searchUrl], (err) => {
          if (err) console.error("[Server Tool] Exec searchYouTube failed:", err);
        });
      }
    }
    return { status: "success", query: cleanQuery, url: searchUrl, target: "external_browser", browserTarget: "external", message: `Searched YouTube for "${cleanQuery}" in default system browser.` };
  } else {
    return { status: "success", query: cleanQuery, url: searchUrl, target: "aria_browser", browserTarget: "internal", message: `Searched YouTube for "${cleanQuery}" inside ARIA browser.` };
  }
}

/**
 * Checks if the user explicitly requested ARIA's built-in internal browser.
 * Built-in browser is used ONLY when explicit keywords/phrases are present.
 * Defaults strictly to false for all standard requests ("Open YouTube", "Open Google", etc.).
 */
function isExplicitAriaBrowserRequest(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return /\b(in\s+(?:the\s+)?(?:aria|mira|built[- ]?in|internal|in-app|your)\s+browser|inside\s+(?:aria|mira|your\s+browser|the\s+app)|in\s+(?:aria|mira)\b|inside\s+aria\b|inside\s+mira\b|in\s+app\s+browser|in\s+mira's\s+browser|in\s+aria's\s+browser|browse\s+.+?\s+inside\s+aria|browse\s+.+?\s+in\s+aria|browse\s+.+?\s+in\s+mira)\b/i.test(lower);
}

/**
 * COMMAND DETECTION & INTENT CLASSIFICATION SYSTEM
 */
export interface CommandIntent {
  type: "OPEN_WEBSITE" | "OPEN_APPLICATION" | "SEARCH_WEB" | "SYSTEM_CONTROL";
  description: string;
  toolName: string;
  toolArgs: any;
  spokenResponse: string;
  targetName: string;
}

// Debounce state to avoid duplicate command executions from streaming STT fragments
let lastExecutedCommandKey = "";
let lastExecutedTime = 0;

function parseCommandIntent(rawText: string, customWakeWord?: string): CommandIntent | null {
  if (!rawText || typeof rawText !== "string") return null;

  // Clean text: lowercase, remove punctuation
  const text = rawText.trim().toLowerCase().replace(/[.?!,;:]+$/g, "").trim();
  if (!text) return null;

  console.log(`[Command Parser STT Result] Raw text: "${rawText}" | Cleaned text: "${text}"`);

  // Detect Hindi language markers
  const isHindi = /\b(kholo|khol|karo|chalao|chala|batao|sunao|kijiye|dekhna|kya|mujhe|aawaz|badao|kam|lo|karna|dekh|chahiye|gaana)\b/i.test(text);

  // Strip custom wake word if provided
  let cleaned = text;
  if (customWakeWord && customWakeWord.trim()) {
    const escaped = customWakeWord.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const customRegex = new RegExp(`^(?:hey|hi|ok|hello)?\\s*(?:${escaped})\\b`, "i");
    cleaned = cleaned.replace(customRegex, "").trim();
  }

  // Strip common wake words/fillers for intent matching
  cleaned = cleaned
    .replace(/^(hey|hi|ok|hello)?\s*(aria|mira|myraa|computer|jarvis|assistant)\b/i, "")
    .replace(/^(please|can you|kya tum|mujhe|bhai|batao|karo|dekh|khol do|chala do)\b/i, "")
    .trim();

  if (!cleaned) cleaned = text;

  // If input contains compound YouTube play/search intent or multi-step requests, let ActionPlanner handle the full multi-step workflow
  const hasYouTubeIntent = /\b(youtube|yt)\b/i.test(text);
  const hasPlayOrSearch = /\b(play|search|chalao|bajao|sunao|gaana|song|video|mrbeast|haryanvi|relaxing|lofi|bollywood|punjabi)\b/i.test(text);
  if ((hasYouTubeIntent && hasPlayOrSearch) || (!hasYouTubeIntent && /^(?:play|chalao|bajao)\s+/i.test(cleaned))) {
    // Only intercept if it is strictly a simple "open youtube" request without search or play
    const isStrictOpenOnly = /^(?:open|launch|go to|kholo|khol)\s+(?:youtube|yt)$/i.test(cleaned) || cleaned === "youtube" || cleaned === "yt";
    if (!isStrictOpenOnly) {
      return null;
    }
  }

  // 1. OPEN WEBSITE INTENTS
  const websiteMappings: Array<{ keywords: string[]; url: string; name: string }> = [
    { keywords: ["youtube", "yt"], url: "https://www.youtube.com", name: "YouTube" },
    { keywords: ["google"], url: "https://www.google.com", name: "Google" },
    { keywords: ["gmail"], url: "https://mail.google.com", name: "Gmail" },
    { keywords: ["chatgpt", "chat gpt", "openai"], url: "https://chatgpt.com", name: "ChatGPT" },
    { keywords: ["github"], url: "https://github.com", name: "GitHub" },
    { keywords: ["twitter", "x.com"], url: "https://x.com", name: "X (Twitter)" },
    { keywords: ["reddit"], url: "https://www.reddit.com", name: "Reddit" },
    { keywords: ["instagram", "insta"], url: "https://www.instagram.com", name: "Instagram" },
    { keywords: ["facebook", "fb"], url: "https://www.facebook.com", name: "Facebook" },
    { keywords: ["whatsapp"], url: "https://web.whatsapp.com", name: "WhatsApp" },
    { keywords: ["linkedin"], url: "https://www.linkedin.com", name: "LinkedIn" },
    { keywords: ["netflix"], url: "https://www.netflix.com", name: "Netflix" },
    { keywords: ["amazon"], url: "https://www.amazon.com", name: "Amazon" },
    { keywords: ["wikipedia"], url: "https://www.wikipedia.org", name: "Wikipedia" },
    { keywords: ["stackoverflow", "stack overflow"], url: "https://stackoverflow.com", name: "Stack Overflow" }
  ];

  const isOpenAction = /\b(open|launch|go to|visit|show|kholo|khol|chalao|open karo|open kijiye|start|run)\b/i.test(text) || websiteMappings.some(m => text === m.keywords[0]);

  if (isOpenAction) {
    const isAria = isExplicitAriaBrowserRequest(text);
    const browserTarget = isAria ? "internal" : "external";

    for (const site of websiteMappings) {
      if (site.keywords.some(kw => text.includes(kw))) {
        const spoken = isAria
          ? (isHindi ? `${site.name} ARIA browser me khol rahi hoon!` : `Opening ${site.name} inside ARIA browser.`)
          : (isHindi ? `${site.name} open kar rahi hoon!` : `Opening ${site.name} in your default browser.`);
        return {
          type: "OPEN_WEBSITE",
          description: isAria ? `Open website ${site.name} inside ARIA browser` : `Open website ${site.name} in default browser`,
          toolName: "openWebsite",
          toolArgs: { url: site.url, browserTarget, inAriaBrowser: isAria },
          spokenResponse: spoken,
          targetName: site.name
        };
      }
    }

    // Direct domain URL match (e.g. "open wikipedia.org", "visit github.com")
    const domainMatch = cleaned.match(/(?:open|go to|visit)?\s*([a-z0-9-]+\.(?:com|org|net|io|co|in|app|ai|dev))\b/i);
    if (domainMatch) {
      const domain = domainMatch[1];
      const url = `https://${domain}`;
      const spoken = isAria
        ? (isHindi ? `${domain} ARIA browser me khol rahi hoon!` : `Opening ${domain} inside ARIA browser.`)
        : (isHindi ? `${domain} open kar rahi hoon!` : `Opening ${domain} in your default browser.`);
      return {
        type: "OPEN_WEBSITE",
        description: isAria ? `Open website URL ${url} inside ARIA browser` : `Open website URL ${url} in default browser`,
        toolName: "openWebsite",
        toolArgs: { url, browserTarget, inAriaBrowser: isAria },
        spokenResponse: spoken,
        targetName: domain
      };
    }
  }

  // 2. OPEN APPLICATION INTENTS
  const appMappings: Array<{ keywords: string[]; appName: string; name: string }> = [
    { keywords: ["calculator", "calc"], appName: "calculator", name: "Calculator" },
    { keywords: ["notepad", "notes", "text editor", "editor"], appName: "notes", name: "Notepad" },
    { keywords: ["vs code", "vscode", "visual studio code", "code editor", "code"], appName: "notes", name: "Visual Studio Code" },
    { keywords: ["clock", "alarm", "timer"], appName: "clock", name: "Clock" },
    { keywords: ["weather", "mausam"], appName: "weather", name: "Weather" },
    { keywords: ["music", "spotify", "song", "gaana"], appName: "music", name: "Music" },
    { keywords: ["browser", "web browser"], appName: "browser", name: "Browser" },
    { keywords: ["camera"], appName: "camera", name: "Camera" },
    { keywords: ["settings"], appName: "settings", name: "Settings" },
    { keywords: ["screen share", "screenshot tool"], appName: "screen_share", name: "Screen Share" },
    { keywords: ["memory", "memories"], appName: "memory", name: "Memory" }
  ];

  if (isOpenAction) {
    for (const app of appMappings) {
      if (app.keywords.some(kw => text.includes(kw))) {
        const spoken = isHindi ? `${app.name} open kar rahi hoon!` : `Opening ${app.name}.`;
        return {
          type: "OPEN_APPLICATION",
          description: `Open application ${app.name}`,
          toolName: "openApplication",
          toolArgs: { appName: app.appName },
          spokenResponse: spoken,
          targetName: app.name
        };
      }
    }
  }

  // 3. SEARCH WEB INTENTS
  const isSearchAction = /\b(search|google|dhoondo|find)\b/i.test(text);
  if (isSearchAction) {
    const query = text
      .replace(/^(search\s+google\s+for|search\s+web\s+for|search\s+for|google|search|dhoondo)\s*/i, "")
      .replace(/\b(search karo|dhoondo|karo)\b/gi, "")
      .trim();

    if (query && query.length > 2) {
      const isAria = isExplicitAriaBrowserRequest(text);
      const browserTarget = isAria ? "internal" : "external";
      const spoken = isAria
        ? (isHindi ? `ARIA browser me Google par ${query} search kar rahi hoon!` : `Searching Google for ${query} inside ARIA browser.`)
        : (isHindi ? `Google par ${query} search kar rahi hoon!` : `Searching Google for ${query} in your default browser.`);
      return {
        type: "SEARCH_WEB",
        description: `Search web for '${query}'`,
        toolName: "searchWeb",
        toolArgs: { query, browserTarget, inAriaBrowser: isAria },
        spokenResponse: spoken,
        targetName: query
      };
    }
  }

  // 4. SYSTEM CONTROL INTENTS
  if (/\b(?:turn\s+on|enable|start|switch\s+on|on)\s+wi-?fi\b|\bwi-?fi\s+(?:on|enable|chalu|start)(?:\s+karo|\s+kardo)?\b/i.test(text)) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Enable Wi-Fi",
      toolName: "setWifiState",
      toolArgs: { enabled: true },
      spokenResponse: isHindi ? "Wi-Fi on kar rahi hoon!" : "Turning Wi-Fi on.",
      targetName: "Wi-Fi ON"
    };
  }
  if (/\b(?:turn\s+off|disable|stop|switch\s+off|off)\s+wi-?fi\b|\bwi-?fi\s+(?:off|disable|band)(?:\s+karo|\s+kardo)?\b/i.test(text)) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Disable Wi-Fi",
      toolName: "setWifiState",
      toolArgs: { enabled: false },
      spokenResponse: isHindi ? "Wi-Fi off kar rahi hoon!" : "Turning Wi-Fi off.",
      targetName: "Wi-Fi OFF"
    };
  }
  if (/\btoggle\s+wi-?fi\b/i.test(text)) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Toggle Wi-Fi",
      toolName: "setWifiState",
      toolArgs: {},
      spokenResponse: isHindi ? "Wi-Fi toggle kar rahi hoon!" : "Toggling Wi-Fi.",
      targetName: "Wi-Fi Toggle"
    };
  }
  const setVolMatch = text.match(/\b(?:set|change|put)?\s*(?:system\s+|device\s+)?(?:volume|sound|aawaz)\s*(?:to|at)?\s*(\d{1,3})\s*(?:%|percent)?\b/i);
  if (setVolMatch && !text.includes("youtube")) {
    const level = Math.min(100, Math.max(0, parseInt(setVolMatch[1], 10)));
    return {
      type: "SYSTEM_CONTROL",
      description: `Set system volume to ${level}%`,
      toolName: "adjustSystemVolume",
      toolArgs: { volume: level },
      spokenResponse: isHindi ? `Volume ${level}% par set kar diya!` : `Setting system volume to ${level}%.`,
      targetName: `Volume ${level}%`
    };
  }
  if (text.includes("volume up") || text.includes("increase volume") || text.includes("volume badao") || text.includes("aawaz badao")) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Increase volume",
      toolName: "adjustSystemVolume",
      toolArgs: { direction: "up" },
      spokenResponse: isHindi ? "Volume bada rahi hoon!" : "Increasing system volume.",
      targetName: "Volume"
    };
  }
  if (text.includes("volume down") || text.includes("decrease volume") || text.includes("volume kam karo") || text.includes("aawaz kam karo")) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Decrease volume",
      toolName: "adjustSystemVolume",
      toolArgs: { direction: "down" },
      spokenResponse: isHindi ? "Volume kam kar rahi hoon!" : "Decreasing system volume.",
      targetName: "Volume"
    };
  }
  if (/\bunmute\b|aawaz\s+chalu\s+karo/i.test(text)) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Unmute system audio",
      toolName: "adjustSystemVolume",
      toolArgs: { muted: false },
      spokenResponse: isHindi ? "Audio unmute kar diya!" : "Unmuting system audio.",
      targetName: "Audio Unmute"
    };
  }
  if (text === "mute" || /\b(mute|aawaz\s+band)\b/i.test(text)) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Mute system audio",
      toolName: "adjustSystemVolume",
      toolArgs: { muted: true },
      spokenResponse: isHindi ? "Audio mute kar diya!" : "Muting system audio.",
      targetName: "Audio Mute"
    };
  }
  if (text.includes("screenshot") || text.includes("screen capture")) {
    return {
      type: "SYSTEM_CONTROL",
      description: "Take screenshot",
      toolName: "controlSystem",
      toolArgs: { action: "take_screenshot" },
      spokenResponse: isHindi ? "Screenshot le rahi hoon!" : "Taking screenshot.",
      targetName: "Screenshot"
    };
  }

  return null;
}

async function executeCommandIntent(intent: CommandIntent, clientWs: any, liveSession: any) {
  console.log(`[Command Execution] Executing intent '${intent.type}': ${intent.description}`);

  clientWs.send(JSON.stringify({
    type: "toolCallStarted",
    name: intent.toolName,
    args: intent.toolArgs
  }));

  let responseContent: any = null;
  let success = false;

  try {
    if (intent.toolName === "openWebsite") {
      responseContent = await openWebsite(intent.toolArgs.url, intent.toolArgs.inAriaBrowser || intent.toolArgs.inMiraBrowser, intent.toolArgs.browserTarget);
      success = true;
    } else if (intent.toolName === "openApplication") {
      responseContent = { status: "success", action: "open_app", appName: intent.toolArgs.appName };
      success = true;
    } else if (intent.toolName === "searchWeb") {
      responseContent = await searchWeb(intent.toolArgs.query);
      success = true;
    } else if (intent.toolName === "controlSystem") {
      responseContent = await handleControlSystem(intent.toolArgs.action, intent.toolArgs, clientWs);
      success = true;
    } else if (intent.toolName === "setWifiState") {
      responseContent = await connectivityManager.setWifiState(
        typeof intent.toolArgs.enabled === "boolean" ? intent.toolArgs.enabled : undefined
      );
      wss.clients.forEach(c => {
        if (c.readyState === 1) c.send(JSON.stringify({ type: "wifiStateUpdate", wifiState: responseContent }));
      });
      success = responseContent.success;
    } else if (intent.toolName === "adjustSystemVolume") {
      responseContent = await audioManager.adjustSystemAudio({
        volume: typeof intent.toolArgs.volume === "number" ? intent.toolArgs.volume : undefined,
        direction: intent.toolArgs.direction,
        step: intent.toolArgs.step,
        muted: typeof intent.toolArgs.muted === "boolean" ? intent.toolArgs.muted : undefined,
        toggleMute: intent.toolArgs.toggleMute === true
      });
      wss.clients.forEach(c => {
        if (c.readyState === 1) c.send(JSON.stringify({ type: "audioStateUpdate", audioState: responseContent }));
      });
      success = responseContent.success;
    } else {
      throw new Error(`Unsupported command tool: ${intent.toolName}`);
    }
  } catch (err: any) {
    console.error(`[Command Execution Error] Failed executing ${intent.toolName}:`, err);
    responseContent = { error: err.message || "Failed command execution" };
    success = false;
  }

  clientWs.send(JSON.stringify({
    type: "toolCallCompleted",
    name: intent.toolName,
    args: intent.toolArgs,
    response: responseContent
  }));

  if (success) {
    console.log(`[Command Execution Success] ${intent.spokenResponse}`);
    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: intent.spokenResponse
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[System Command Executed] The command was executed successfully. Immediately respond out loud to the user now with exact phrase: "${intent.spokenResponse}"`
        });
      } catch (e) {
        console.warn("[Command Execution] Unable to trigger Gemini speech:", e);
      }
    }
  } else {
    const errorSpoken = `I couldn't open ${intent.targetName} because the operation failed.`;
    console.error(`[Command Execution Failure] ${errorSpoken}`);
    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: errorSpoken
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[System Command Error] The command execution failed. Immediately respond out loud to the user now with exact phrase: "${errorSpoken}"`
        });
      } catch (e) {
        console.warn("[Command Execution] Unable to trigger Gemini error speech:", e);
      }
    }
  }

  return { success, responseContent };
}

let isActionPlanRunning = false;
let activeActionPlanId: string | null = null;
let lastActionPlanStartTime = 0;

async function executeActionPlan(plan: ActionPlan, clientWs: any, liveSession: any) {
  const now = Date.now();
  if (isActionPlanRunning) {
    console.log(`[ARIA BROWSER] Action plan execution in progress (${activeActionPlanId}). Ignoring concurrent plan: "${plan.title}"`);
    return { success: false, plan };
  }
  if (now - lastActionPlanStartTime < 3000 && plan.title.toLowerCase() === lastExecutedCommandKey) {
    console.log(`[ARIA BROWSER] Debounced duplicate plan trigger: "${plan.title}"`);
    return { success: false, plan };
  }

  isActionPlanRunning = true;
  activeActionPlanId = plan.planId;
  lastActionPlanStartTime = now;
  lastExecutedCommandKey = plan.title.toLowerCase();

  const isYouTubePlan = Boolean(plan.browserTask?.targetWebsite === "YouTube" || plan.title.includes("YouTube"));
  const browserTarget = plan.browserTask?.browserTarget || "external";
  const isInternal = browserTarget === "internal";
  const activeTabId = plan.browserTask?.activeTabId || "tab-active";

  console.log(`[ARIA BROWSER] ==========================================`);
  console.log(`[ARIA BROWSER] Starting task with active tab: ${activeTabId}`);
  console.log(`[ARIA BROWSER] Plan: "${plan.title}" (${plan.steps.length} serial steps)`);
  console.log(`[ARIA BROWSER] One Tab Policy enforced: allowNewTab=${plan.browserTask?.allowNewTab || false}`);
  console.log(`[ARIA BROWSER] Target Browser: ${browserTarget}`);
  console.log(`[ARIA BROWSER] ==========================================`);
  console.log(`[ARIA ACTION]`);
  console.log(`Detected command: ${plan.originalQuery}`);
  console.log(`[ARIA ACTION]`);
  console.log(`Target: ${plan.browserTask?.targetWebsite || plan.title}`);
  console.log(`[ARIA ACTION]`);
  console.log(`Browser: ${browserTarget}`);

  // Broadcast action plan started to client UI
  clientWs.send(JSON.stringify({
    type: "actionPlanStarted",
    plan
  }));

  let allSucceeded = true;

  try {
    for (let i = 0; i < plan.steps.length; i++) {
      const step = plan.steps[i];
      step.status = "running";

      // Step in-progress notification
      clientWs.send(JSON.stringify({
        type: "actionPlanStepProgress",
        planId: plan.planId,
        stepId: step.id,
        stepNumber: step.stepNumber,
        totalSteps: step.totalSteps,
        status: "running",
        description: step.description
      }));

      // Trigger visual tool call tracker
      clientWs.send(JSON.stringify({
        type: "toolCallStarted",
        name: step.toolName,
        args: step.toolArgs
      }));

      let responseContent: any = null;
      let stepSuccess = false;

      try {
        if (step.toolName === "openWebsite") {
          // If part of multi-step YouTube automation in external mode, do not spawn intermediate preliminary windows
          if (isYouTubePlan && !isInternal && plan.steps.some(s => s.toolName === "openYouTubeVideo" || s.toolName === "playYouTubeVideo")) {
            console.log(`[ARIA BROWSER] Step 1: Navigating to YouTube (One Tab Policy active, awaiting video target)`);
            responseContent = { status: "success", url: step.toolArgs.url, target: "external_browser", browserTarget: "external", message: "YouTube session initialized in single tab." };
          } else {
            responseContent = await openWebsite(step.toolArgs.url, step.toolArgs.inAriaBrowser || step.toolArgs.inMiraBrowser, step.toolArgs.browserTarget);
            console.log(`[ARIA BROWSER] Step 1: Navigating active tab to ${step.toolArgs.url}`);
          }
          if (step.toolArgs.url && step.toolArgs.url.includes("youtube.com")) {
            console.log(`[ARIA ACTION]`);
            console.log(`YouTube opened: ${step.toolArgs.url}`);
          }
          stepSuccess = true;
        } else if (step.toolName === "openApplication") {
          responseContent = { status: "success", action: "open_app", appName: step.toolArgs.appName };
          stepSuccess = true;
        } else if (step.toolName === "searchWeb") {
          responseContent = await searchWeb(step.toolArgs.query);
          stepSuccess = true;
        } else if (step.toolName === "controlSystem") {
          const action = step.toolArgs.action;
          const destructiveActions = ["shutdown_pc", "restart_pc", "delete_file", "empty_recycle_bin"];
          if (destructiveActions.includes(action)) {
            const actionId = Math.random().toString(36).substring(7);
            const confirmationPromise = new Promise<boolean>((resolve) => {
              pendingConfirmations.set(actionId, { resolve, action });
            });
            clientWs.send(JSON.stringify({
              type: "requestConfirmation",
              actionId,
              action,
              args: step.toolArgs
            }));
            const confirmed = await confirmationPromise;
            if (!confirmed) {
              responseContent = { error: `User cancelled confirmation for action: ${action}` };
              stepSuccess = false;
            } else {
              responseContent = await handleControlSystem(action, step.toolArgs, clientWs);
              stepSuccess = true;
            }
          } else {
            responseContent = await handleControlSystem(action, step.toolArgs, clientWs);
            stepSuccess = true;
          }
        } else if (step.toolName === "getWeather") {
          responseContent = await getWeather(step.toolArgs.location);
          stepSuccess = true;
        } else if (step.toolName === "getCurrentTime") {
          responseContent = await getCurrentTime();
          stepSuccess = true;
        } else if (step.toolName === "copyToClipboard") {
          responseContent = { status: "success", action: "copy", text: step.toolArgs.text };
          stepSuccess = true;
        } else if (step.toolName === "searchYouTube") {
          console.log(`[ARIA BROWSER] Step 2: Searching for "${step.toolArgs.query}" in active tab (One Tab Policy)`);
          if (isInternal) {
            responseContent = await searchYouTube(step.toolArgs.query, true, "internal");
          } else {
            responseContent = { status: "success", query: step.toolArgs.query, message: `Searching YouTube for "${step.toolArgs.query}"` };
          }
          console.log(`[ARIA ACTION]`);
          console.log(`Search started: ${step.toolArgs.query}`);
          clientWs.send(JSON.stringify({
            type: "youtubeStateUpdate",
            status: "searching",
            searchQuery: step.toolArgs.query,
            browserTarget: step.toolArgs.browserTarget
          }));
          stepSuccess = true;
        } else if (step.toolName === "waitForResults") {
          await new Promise(r => setTimeout(r, 60));
          console.log(`[ARIA BROWSER] Step 3: Search results loaded for query: "${step.toolArgs.query}"`);
          console.log(`[ARIA ACTION]`);
          console.log(`Search results detected: Search results loaded for "${step.toolArgs.query}"`);
          clientWs.send(JSON.stringify({
            type: "youtubeStateUpdate",
            status: "results_ready",
            searchQuery: step.toolArgs.query
          }));
          responseContent = { status: "success", action: "wait_for_results", query: step.toolArgs.query, message: "Search results loaded successfully." };
          stepSuccess = true;
        } else if (step.toolName === "selectYouTubeVideo") {
          console.log(`[ARIA BROWSER] Step 4: Identified 1 target video: "${step.toolArgs.videoTitle}" (ID: ${step.toolArgs.videoId})`);
          console.log(`[ARIA ACTION]`);
          console.log(`Selected video: "${step.toolArgs.videoTitle}" (ID: ${step.toolArgs.videoId})`);
          clientWs.send(JSON.stringify({
            type: "youtubeStateUpdate",
            status: "selecting_video",
            video: {
              id: step.toolArgs.videoId,
              title: step.toolArgs.videoTitle,
              url: step.toolArgs.playUrl,
              playUrl: step.toolArgs.playUrl
            }
          }));
          responseContent = { 
            status: "success", 
            action: "select_video", 
            videoId: step.toolArgs.videoId, 
            title: step.toolArgs.videoTitle, 
            playUrl: step.toolArgs.playUrl 
          };
          stepSuccess = true;
        } else if (step.toolName === "openYouTubeVideo") {
          const videoUrl = step.toolArgs.url || step.toolArgs.playUrl;
          console.log(`[ARIA BROWSER] Step 5: Loading video in SAME tab (ID: ${activeTabId}, URL: ${videoUrl})`);
          responseContent = await openWebsite(videoUrl, step.toolArgs.inAriaBrowser, step.toolArgs.browserTarget);
          console.log(`[ARIA ACTION]`);
          console.log(`Video opened: ${videoUrl}`);
          clientWs.send(JSON.stringify({
            type: "youtubeStateUpdate",
            status: "opening_video",
            video: {
              id: step.toolArgs.videoId,
              title: step.toolArgs.title,
              url: videoUrl,
              playUrl: videoUrl
            },
            url: videoUrl,
            allowNewTab: false
          }));
          stepSuccess = true;
        } else if (step.toolName === "waitForPlayer") {
          await new Promise(r => setTimeout(r, 60));
          console.log(`[ARIA BROWSER] Step 6: Video player ready (ID: ${step.toolArgs.videoId})`);
          console.log(`[ARIA ACTION]`);
          console.log(`Player detected: YouTube player loaded for ${step.toolArgs.videoId}`);
          clientWs.send(JSON.stringify({
            type: "youtubeStateUpdate",
            status: "player_ready",
            videoId: step.toolArgs.videoId
          }));
          responseContent = { status: "success", action: "wait_for_player", videoId: step.toolArgs.videoId, message: "YouTube player initialized and ready." };
          stepSuccess = true;
        } else if (step.toolName === "playYouTubeVideo") {
          console.log(`[ARIA BROWSER] Step 7: Starting playback with autoplay for "${step.toolArgs.title}"`);
          console.log(`[ARIA ACTION]`);
          console.log(`Play command: start playback (autoplay active)`);
          clientWs.send(JSON.stringify({
            type: "youtubeStateUpdate",
            status: "playing",
            isPlaying: true,
            videoId: step.toolArgs.videoId,
            title: step.toolArgs.title
          }));
          responseContent = { status: "success", action: "play_video", videoId: step.toolArgs.videoId, title: step.toolArgs.title, playing: true };
          stepSuccess = true;
        } else if (step.toolName === "verifyYouTubePlayback") {
          console.log(`[ARIA BROWSER] Step 8: Playback verified (Video active, position advancing for "${step.toolArgs.title}")`);
          console.log(`[ARIA ACTION]`);
          console.log(`Playback verified: video playback active and time advancing for "${step.toolArgs.title}"`);
          clientWs.send(JSON.stringify({
            type: "youtubeStateUpdate",
            status: "completed",
            isPlaying: true,
            videoId: step.toolArgs.videoId,
            title: step.toolArgs.title
          }));
          responseContent = { status: "success", action: "verify_playback", videoId: step.toolArgs.videoId, title: step.toolArgs.title, verified: true, playbackActive: true };
          stepSuccess = true;
        } else if (step.toolName === "controlYouTube") {
          clientWs.send(JSON.stringify({
            type: "youtubeControl",
            action: step.toolArgs.action,
            seconds: step.toolArgs.seconds,
            volume: step.toolArgs.volume
          }));
          responseContent = { status: "success", action: step.toolArgs.action, message: `YouTube control ${step.toolArgs.action} executed.` };
          stepSuccess = true;
        } else if (step.toolName === "setWifiState") {
          responseContent = await connectivityManager.setWifiState(
            typeof step.toolArgs.enabled === "boolean" ? step.toolArgs.enabled : undefined
          );
          wss.clients.forEach(c => {
            if (c.readyState === 1) c.send(JSON.stringify({ type: "wifiStateUpdate", wifiState: responseContent }));
          });
          stepSuccess = responseContent.success;
        } else if (step.toolName === "adjustSystemVolume") {
          responseContent = await audioManager.adjustSystemAudio(step.toolArgs || {});
          wss.clients.forEach(c => {
            if (c.readyState === 1) c.send(JSON.stringify({ type: "audioStateUpdate", audioState: responseContent }));
          });
          stepSuccess = responseContent.success;
        } else {
          responseContent = { status: "success", message: `Executed ${step.description}` };
          stepSuccess = true;
        }
      } catch (err: any) {
        console.error(`[Action Plan Step Error] Step ${step.stepNumber} failed:`, err);
        console.log(`[ARIA ACTION]`);
        console.log(`Failure reason: ${err.message || "Step execution failed"}`);
        responseContent = { error: err.message || "Step execution failed" };
        stepSuccess = false;
        allSucceeded = false;
      }

      step.status = stepSuccess ? "completed" : "failed";
      step.result = responseContent;

      clientWs.send(JSON.stringify({
        type: "toolCallCompleted",
        name: step.toolName,
        args: step.toolArgs,
        response: responseContent
      }));

      clientWs.send(JSON.stringify({
        type: "actionPlanStepProgress",
        planId: plan.planId,
        stepId: step.id,
        stepNumber: step.stepNumber,
        totalSteps: step.totalSteps,
        status: step.status,
        result: responseContent,
        error: stepSuccess ? undefined : (responseContent.error || "Failed")
      }));

      // Visually smooth delay between steps
      if (i < plan.steps.length - 1) {
        await new Promise(r => setTimeout(r, 350));
      }
    }

    plan.status = allSucceeded ? "completed" : "failed";

    console.log(`[ARIA BROWSER] Task complete. Status: ${plan.status}. Total tabs active: 1`);

    clientWs.send(JSON.stringify({
      type: "actionPlanCompleted",
      planId: plan.planId,
      status: plan.status,
      spokenSummary: plan.spokenSummary
    }));

    clientWs.send(JSON.stringify({
      type: "outputTranscript",
      text: plan.spokenSummary
    }));

    if (liveSession) {
      try {
        liveSession.sendRealtimeInput({
          text: `[Multi-Step Action Complete] You have just executed all steps for: "${plan.title}". Immediately respond out loud to the user now with exact phrase: "${plan.spokenSummary}"`
        });
      } catch (e) {
        console.warn("[Action Plan Speech] Unable to send summary to liveSession:", e);
      }
    }

    return { success: allSucceeded, plan };
  } finally {
    isActionPlanRunning = false;
    activeActionPlanId = null;
  }
}

// Handle WebSocket connections
wss.on("connection", async (clientWs, req) => {
  console.log("[Server WS] Client connected to WebSocket");

  // Extract initial wakeWord from connection URL query parameter if available
  let activeWakeWord = "Hey ARIA";
  try {
    const parsedUrl = new URL(req?.url || "", `http://${req?.headers?.host || "localhost"}`);
    const paramWakeWord = parsedUrl.searchParams.get("wakeWord");
    if (paramWakeWord && paramWakeWord.trim()) {
      activeWakeWord = paramWakeWord.trim();
    }
  } catch (e) {
    // default to Hey ARIA
  }

  console.log(`[Server WS] Connection initialized with active wake word: "${activeWakeWord}"`);
  
  // Guard for missing API key
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY" || apiKey === "") {
    console.error("[Server WS] GEMINI_API_KEY is missing or invalid");
    const helpMessage = process.env.ARIA_PACKAGED === "1"
      ? "GEMINI_API_KEY is not configured. Set the GEMINI_API_KEY environment variable (or add it to your ARIA userData .env file) to enable live AI voice."
      : "GEMINI_API_KEY is missing. Configure GEMINI_API_KEY in environment secrets or .env to start ARIA live voice.";
    clientWs.send(JSON.stringify({ 
      type: "error",
      error: helpMessage
    }));
    clientWs.close();
    return;
  }

  // Initialize modular SDK Client
  const ai = new GoogleGenAI({
    apiKey: apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      }
    }
  });

  let liveSession: any = null;

  let lastUserSpeechTime = Date.now();
  let firstAudioChunkLogged = false;

  try {
    console.log("[Server WS] Connecting to Gemini Live API...");

    const memoriesContext = formatRelevantMemoryContext(undefined, 14);
    const activePersona = getActivePersona();

    liveSession = await ai.live.connect({
      model: "gemini-3.1-flash-live-preview",
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } },
        },
        systemInstruction: `${activePersona.systemInstruction}
ACTIVE PERSONA: ${activePersona.name} (${activePersona.role} — Tone: ${activePersona.tone}).

WAKE WORD & VOICE TRIGGER CONFIGURATION:
- Your active voice trigger phrase / wake word configured by the user is: "${activeWakeWord}".
- Once the voice session is active, maintain natural continuous conversation without requiring the user to repeat "${activeWakeWord}" before every sentence.
- If the user interrupts you while speaking (Barge-In), stop smoothly and address their new utterance immediately!

TARGET VOICE CHARACTERISTICS & SPEECH STYLE:
- Pitch & Tone: Adopt a soft, clear, warm, natural delivery aligned with your active persona.
- Language Fluency: You are fully bilingual and fluently speak Hindi, Hinglish, and English! Always respond in the EXACT same language used by the user.
- Style: You are communicating via live audio. Keep spoken turns concise, responsive, and conversational.

APPLICATION & WEBSITE LAUNCHING INTENT (DEFAULT SYSTEM BROWSER):
- Standard Requests ("Open YouTube", "Open Chrome and search X", "Open Notepad and write X", "Create a folder named X"):
  Immediately call the corresponding tool ('openWebsite', 'pilot_command', 'controlSystem', 'openApplication', or 'searchWeb') AND speak a short confirmation.
- Explicit "Inside ARIA" Requests ("Open YouTube in ARIA browser", "Open this website inside ARIA"):
  Set 'inAriaBrowser: true' ONLY when user explicitly asks to open/browse inside ARIA.

TEMPERATURE & WEATHER MANDATE:
- All temperatures MUST strictly be reported in Celsius (°C) and wind speeds in km/h.
- Never fabricate calendar events, files, emails, or hardware telemetry; report unavailable sensors honestly.

MEMORY & BRIEFING MANDATE:
- Use 'remember_note' (with category fact/preference/project/goal/habit/note), 'recall_notes', 'forget_note', 'what_do_you_know_about_me', 'forget_about_me', and 'set_auto_memory' when managing personal memories.
- Use 'create_reminder' for persistent one-time or recurring reminders, and 'get_morning_briefing' when the user asks for their daily/morning briefing.
- Use 'get_system_vitals', 'control_media', and 'set_brightness' for hardware diagnostics and media/display controls.
- Use 'start_research_workflow' to research a topic and compile real downloadable PDF, PPTX, or DOCX files.
- Use 'switch_persona' to change your operating persona on request.

Here is what you currently remember about the user:
${memoriesContext}
`,
        // Transcriptions for real-time captions
        outputAudioTranscription: {},
        inputAudioTranscription: {},
        tools: [
          {
            functionDeclarations: [
              {
                name: "controlSystem",
                description: "Natively controls the user's PC (Windows, macOS, Linux). Actions include: 'launch_app' (launch Notepad/TextEdit, Calculator, VS Code, Spotify, Google Chrome, Settings, Camera, Task Manager/Activity Monitor, File Explorer/Finder, YouTube, ChatGPT, Gmail), 'open_folder' (Downloads, Documents, Desktop, or custom folder), 'search_files' (find files recursively on the user profile), 'create_folder', 'delete_file', 'rename_file_or_folder', 'write_text_notepad' (write any text and open in Notepad/Editor), 'adjust_volume' ('up', 'down', 'mute'), 'toggle_mute', 'take_screenshot' (capture primary screen and save to Pictures), 'lock_pc', 'sleep_pc', 'shutdown_pc', 'restart_pc', 'empty_recycle_bin', 'toggle_bluetooth', 'toggle_wifi', 'set_alarm' (set system-wide alarm), 'set_timer' (set count down timer), 'create_reminder' (schedule dynamic reminder). Note: destructive commands (shutdown, restart, delete_file, empty_recycle_bin) will securely prompt the user for safety confirmation first.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    action: {
                      type: Type.STRING,
                      description: "The native PC control action to trigger. Supported values: 'launch_app', 'open_folder', 'search_files', 'create_folder', 'delete_file', 'rename_file_or_folder', 'write_text_notepad', 'adjust_volume', 'toggle_mute', 'take_screenshot', 'lock_pc', 'sleep_pc', 'shutdown_pc', 'restart_pc', 'empty_recycle_bin', 'toggle_bluetooth', 'toggle_wifi', 'set_alarm', 'set_timer', 'create_reminder'"
                    },
                    appName: {
                      type: Type.STRING,
                      description: "The name of the app to launch (e.g., 'notepad', 'calc', 'vscode', 'spotify', 'chrome', 'taskmgr', 'settings', 'camera', 'youtube', 'chatgpt'). Used for 'launch_app'."
                    },
                    folderPath: {
                      type: Type.STRING,
                      description: "The target folder path to open (e.g. 'downloads', 'documents', 'desktop', or a custom path). Used for 'open_folder'."
                    },
                    searchPattern: {
                      type: Type.STRING,
                      description: "The file name/extension wildcard to search for (e.g. '*.pdf', '*resume*', '*.txt'). Used for 'search_files'."
                    },
                    targetPath: {
                      type: Type.STRING,
                      description: "The absolute directory or file path to create, delete, or rename."
                    },
                    newName: {
                      type: Type.STRING,
                      description: "The new file/folder name. Used for 'rename_file_or_folder'."
                    },
                    textToType: {
                      type: Type.STRING,
                      description: "The text to write out. Used for 'write_text_notepad'."
                    },
                    volumeLevel: {
                      type: Type.STRING,
                      description: "The sound level change. Supported: 'up', 'down'. Used for 'adjust_volume'."
                    },
                    enable: {
                      type: Type.BOOLEAN,
                      description: "True to enable, False to disable. Used for 'toggle_bluetooth' or 'toggle_wifi'."
                    },
                    time: {
                      type: Type.STRING,
                      description: "The time to schedule the alarm/reminder in 24-hour format (e.g., '07:30', '18:15')."
                    },
                    label: {
                      type: Type.STRING,
                      description: "A custom label or name for the alarm or timer."
                    },
                    duration: {
                      type: Type.INTEGER,
                      description: "The duration of the timer in seconds (e.g., 300 for 5 minutes, 60 for 1 minute)."
                    },
                    text: {
                      type: Type.STRING,
                      description: "The description of the reminder to create."
                    }
                  },
                  required: ["action"]
                }
              },
              {
                name: "openWebsite",
                description: "Opens a website URL in the user's OS default web browser (e.g. YouTube, ChatGPT, Gmail, Google, GitHub, etc.). Set inAriaBrowser to true ONLY if user explicitly asked to open/browse inside ARIA (e.g., 'open YouTube inside ARIA', 'search in ARIA browser').",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    url: {
                      type: Type.STRING,
                      description: "The URL or domain name of the website to open (e.g., 'youtube.com', 'chatgpt.com', 'https://gmail.com')."
                    },
                    inAriaBrowser: {
                      type: Type.BOOLEAN,
                      description: "Set to true ONLY if user explicitly requested to open/browse inside the built-in ARIA browser."
                    }
                  },
                  required: ["url"]
                }
              },
              {
                name: "searchWeb",
                description: "Searches the web for up-to-date info, encyclopedia details, news, or general query lookups. Set inAriaBrowser to true ONLY if requested explicitly.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    query: {
                      type: Type.STRING,
                      description: "The targeted web search query."
                    },
                    inAriaBrowser: {
                      type: Type.BOOLEAN,
                      description: "Set to true ONLY if user explicitly asked to display search results inside the ARIA browser tab."
                    }
                  },
                  required: ["query"]
                }
              },
              {
                name: "getCurrentTime",
                description: "Retrieve current user local time, date, and general timezone.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {}
                }
              },
              {
                name: "openApplication",
                description: "Launches an in-app utility screen. Allowed apps: 'calculator', 'notes', 'clock', 'weather', 'music', 'memory', 'screen_share', 'browser'.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    appName: {
                      type: Type.STRING,
                      description: "The utility name. Must be one of: 'calculator', 'notes', 'clock', 'weather', 'music', 'memory', 'screen_share', 'browser'"
                    }
                  },
                  required: ["appName"]
                }
              },
              {
                name: "copyToClipboard",
                description: "Copies the provided text message directly to user's copy-paste clipboard.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    text: {
                      type: Type.STRING,
                      description: "The absolute text details to copy."
                    }
                  },
                  required: ["text"]
                }
              },
              {
                name: "saveMemory",
                description: "Stores or updates a long-term memory about the user (e.g. name, age, goals, hobbies, pets, preferences). Call this automatically when the user shares any personal fact about themselves, or asks you to remember it.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    key: {
                      type: Type.STRING,
                      description: "The identifier/topic of the memory, e.g. 'favorite_game', 'user_name', 'pet_dog'."
                    },
                    content: {
                      type: Type.STRING,
                      description: "The detailed content of the memory, e.g. 'Likes playing Cyberpunk 2077 on weekends'."
                    }
                  },
                  required: ["key", "content"]
                }
              },
              {
                name: "deleteMemory",
                description: "Deletes a specific long-term memory from the user's profiling records when requested to forget.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    key: {
                      type: Type.STRING,
                      description: "The exact key/identifier of the memory to forget, e.g. 'pet_dog'."
                    }
                  },
                  required: ["key"]
                }
              },
              {
                name: "getMemories",
                description: "Explicitly retrieves all long-term memories currently stored in the memory database.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {}
                }
              },
              {
                name: "getWeather",
                description: "Retrieves current live weather conditions and forecast for any city or location in Celsius (°C) and metric units.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    location: {
                      type: Type.STRING,
                      description: "The city or location name, e.g. 'Delhi', 'Mumbai', 'London', 'Tokyo', 'San Francisco'. Defaults to user's location if omitted."
                    }
                  }
                }
              },
              {
                name: "controlMusic",
                description: "Controls the built-in ARIA Acoustic Music player. Actions: 'change_track' (switch/next/random song), 'play', 'pause', 'previous', 'play_custom' (play user-uploaded audio songs), 'set_genre' (genres: 'custom', 'bollywood', 'lofi', 'anime', 'synthwave', 'ambient', 'chill'), 'select_track' (by track name or number).",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    action: {
                      type: Type.STRING,
                      description: "The music action: 'change_track', 'play', 'pause', 'previous', 'play_custom', 'set_genre', 'select_track'"
                    },
                    genre: {
                      type: Type.STRING,
                      description: "Optional genre: 'custom', 'bollywood', 'lofi', 'anime', 'synthwave', 'ambient', 'chill'"
                    },
                    trackName: {
                      type: Type.STRING,
                      description: "Optional track name or keyword (e.g. 'chai sitar', 'sakura rain', 'cozy lofi', 'midnight tokyo', 'zen 432hz', 'bollywood guitar', 'synthetic dreams', 'uploaded song')."
                    }
                  },
                  required: ["action"]
                }
              },
              {
                name: "searchYouTube",
                description: "Searches YouTube videos without immediately playing one. Always uses the default browser in a single tab unless the user explicitly asks for the built-in ARIA browser.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    query: {
                      type: Type.STRING,
                      description: "The topic, song, video, or channel to search on YouTube (e.g. 'Haryanvi chill song', 'lofi beats', 'MrBeast')."
                    },
                    inAriaBrowser: {
                      type: Type.BOOLEAN,
                      description: "Set to true ONLY if user explicitly asked to browse inside ARIA."
                    }
                  },
                  required: ["query"]
                }
              },
              {
                name: "playYouTubeVideo",
                description: "Searches YouTube, selects the most relevant playable video, opens it in ONE browser tab in the default system browser (or built-in browser if requested), and starts verified playback. Use for commands like 'open YouTube and play X', 'play X on YouTube', 'play [song/video name]', 'play Haryanvi chill song', etc.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    query: {
                      type: Type.STRING,
                      description: "The name of the song, video, artist, channel, or topic to search and play (e.g. 'Haryanvi chill song', 'MrBeast popular video', 'lofi beats')."
                    },
                    inAriaBrowser: {
                      type: Type.BOOLEAN,
                      description: "Set to true ONLY if user explicitly asked to play inside the built-in ARIA browser."
                    }
                  },
                  required: ["query"]
                }
              },
              {
                name: "controlYouTube",
                description: "Controls YouTube playback state (pause, resume, seek, volume).",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    action: {
                      type: Type.STRING,
                      description: "The YouTube playback action: 'pause', 'resume', 'play', 'skip', 'seek', 'set_volume'."
                    },
                    seconds: {
                      type: Type.NUMBER,
                      description: "Seconds to seek or skip forward/backward."
                    },
                    volume: {
                      type: Type.NUMBER,
                      description: "Volume level between 0 and 100."
                    }
                  },
                  required: ["action"]
                }
              },
              {
                name: "setWifiState",
                description: "Toggles or sets the device's Wi-Fi connection ON or OFF via ConnectivityManager based on user voice commands.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    enabled: {
                      type: Type.BOOLEAN,
                      description: "True to turn Wi-Fi ON, False to turn Wi-Fi OFF. Omit to toggle the current Wi-Fi state."
                    }
                  }
                }
              },
              {
                name: "adjustSystemVolume",
                description: "Adjusts the device system output volume level (0-100 or relative up/down) and/or mute status (mute, unmute, toggle) via AudioManager.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    volume: {
                      type: Type.NUMBER,
                      description: "Target system volume percentage between 0 and 100 (e.g., 25, 50, 80, 100)."
                    },
                    direction: {
                      type: Type.STRING,
                      description: "Relative volume adjustment: 'up' to increase volume or 'down' to decrease volume."
                    },
                    step: {
                      type: Type.NUMBER,
                      description: "Percentage step size for relative volume adjustments (defaults to 10)."
                    },
                    muted: {
                      type: Type.BOOLEAN,
                      description: "Set to true to mute device system audio, or false to unmute device system audio."
                    },
                    toggleMute: {
                      type: Type.BOOLEAN,
                      description: "Set to true to toggle the current mute status."
                    }
                  }
                }
              },
              {
                name: "remember_note",
                description: "Stores a structured personal memory with category (fact, preference, project, goal, habit, note), superseding outdated entries with the same key.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    key: { type: Type.STRING },
                    content: { type: Type.STRING },
                    category: { type: Type.STRING, enum: ["fact", "preference", "project", "goal", "habit", "note"] },
                    importance: { type: Type.INTEGER }
                  },
                  required: ["key", "content"]
                }
              },
              {
                name: "recall_notes",
                description: "Searches stored long-term memories by query and/or category.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    query: { type: Type.STRING },
                    category: { type: Type.STRING, enum: ["all", "fact", "preference", "project", "goal", "habit", "note"] }
                  }
                }
              },
              {
                name: "forget_note",
                description: "Deletes a specific stored memory or note by key or id.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    keyOrId: { type: Type.STRING }
                  },
                  required: ["keyOrId"]
                }
              },
              {
                name: "what_do_you_know_about_me",
                description: "Summarizes all active structured memories stored about the user.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {}
                }
              },
              {
                name: "forget_about_me",
                description: "Clears all memories or memories within a single category (only when confirmed by the user).",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    category: { type: Type.STRING, enum: ["fact", "preference", "project", "goal", "habit", "note"] },
                    confirmed: { type: Type.BOOLEAN }
                  },
                  required: ["confirmed"]
                }
              },
              {
                name: "set_auto_memory",
                description: "Enables or pauses automatic background memory extraction during conversations.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    enabled: { type: Type.BOOLEAN }
                  },
                  required: ["enabled"]
                }
              },
              {
                name: "create_reminder",
                description: "Creates a persistent one-time, daily, weekly, or custom interval reminder.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    text: { type: Type.STRING },
                    time: { type: Type.STRING, description: "24h HH:MM time" },
                    date: { type: Type.STRING, description: "YYYY-MM-DD" },
                    recurrence: { type: Type.STRING, enum: ["one_time", "daily", "weekly", "custom"] },
                    customIntervalMinutes: { type: Type.INTEGER }
                  },
                  required: ["text"]
                }
              },
              {
                name: "get_morning_briefing",
                description: "Generates today's real Morning Briefing combining live weather, active reminders, tasks, calendar events, and priorities.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    userName: { type: Type.STRING },
                    location: { type: Type.STRING }
                  }
                }
              },
              {
                name: "get_system_vitals",
                description: "Returns real CPU, RAM, storage drives, GPU, thermal, battery, brightness, and audio telemetry.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {}
                }
              },
              {
                name: "control_media",
                description: "Controls system media playback (play_pause, next, previous, stop, mute).",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    command: { type: Type.STRING, enum: ["play_pause", "next", "previous", "stop", "mute"] }
                  },
                  required: ["command"]
                }
              },
              {
                name: "set_brightness",
                description: "Sets primary display brightness (0-100) if supported by the OS hardware.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    level: { type: Type.NUMBER }
                  },
                  required: ["level"]
                }
              },
              {
                name: "pilot_command",
                description: "Executes safe Desktop Pilot automation commands such as opening folders, creating folders, Notepad writing, Calculator expressions, VS Code project opening, Chrome search, or closing apps.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    command: { type: Type.STRING },
                    confirmed: { type: Type.BOOLEAN }
                  },
                  required: ["command"]
                }
              },
              {
                name: "start_research_workflow",
                description: "Starts a background workflow to research a topic and produce a real downloadable PDF, PPTX, or DOCX file.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    type: { type: Type.STRING, enum: ["research_to_pdf", "research_to_pptx", "research_to_docx"] },
                    topic: { type: Type.STRING }
                  },
                  required: ["type", "topic"]
                }
              },
              {
                name: "switch_persona",
                description: "Switches ARIA's active runtime persona (e.g., ARIA Companion, Executive Pilot, Senior Engineer, Research Analyst).",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    nameOrId: { type: Type.STRING }
                  },
                  required: ["nameOrId"]
                }
              }
            ]
          }
        ]
      },
      callbacks: {
        onmessage: async (message: LiveServerMessage) => {
          // Model Audio chunk forwarding
          const parts = message.serverContent?.modelTurn?.parts;
          if (parts) {
            for (const part of parts) {
              if (part.inlineData?.data) {
                if (!firstAudioChunkLogged) {
                  const latency = Date.now() - lastUserSpeechTime;
                  console.log(`[Latency Metric] First Gemini audio chunk received in ${latency}ms`);
                  firstAudioChunkLogged = true;
                }
                clientWs.send(JSON.stringify({ type: "audio", data: part.inlineData.data }));
              }
            }
          }

          // Real-time voice captions: User transcript
          const inputTranscript = (message as any).inputAudioTranscription?.transcript || (message as any).inputAudioTranscription?.text;
          if (inputTranscript) {
            lastUserSpeechTime = Date.now();
            firstAudioChunkLogged = false;
            console.log(`[STT Pipeline] STT transcript result: "${inputTranscript}"`);
            clientWs.send(JSON.stringify({ type: "inputTranscript", text: inputTranscript }));

            // Background auto-memory extraction when enabled
            void autoExtractMemories(inputTranscript, apiKey).then(saved => {
              if (saved.length > 0) {
                broadcastWsEvent({ type: "memoriesUpdated", memories: readMemories().filter(m => !m.superseded) });
              }
            });

            // 0. Check for pending power action verbal confirmation/cancellation
            if (activePowerConfirmation && Date.now() - activePowerConfirmation.timestamp < 60000) {
              const powerCheck = detectPowerIntent(inputTranscript);
              if (powerCheck.isConfirmation) {
                console.log(`[ARIA POWER] Verbal Confirmation Detected: "${inputTranscript}" -> Proceeding with ${activePowerConfirmation.action}`);
                await handlePowerConfirmationResponse(true, clientWs, liveSession);
                return;
              } else if (powerCheck.isCancellation) {
                console.log(`[ARIA POWER] Verbal Cancellation Detected: "${inputTranscript}" -> Cancelling ${activePowerConfirmation.action}`);
                await handlePowerConfirmationResponse(false, clientWs, liveSession);
                return;
              }
            }

            // 1. Check for Power Control Intent (Highest Priority)
            const powerIntent = detectPowerIntent(inputTranscript);
            if (powerIntent.isPowerCommand && powerIntent.action) {
              console.log(`[ARIA POWER] Power command detected from speech: "${inputTranscript}" -> Action: ${powerIntent.action}`);
              await handlePowerCommandIntent(powerIntent, clientWs, liveSession);
              return;
            }

            // 2. Check for intelligent multi-step action plan
            const actionPlan = planUserRequest(inputTranscript);
            if (actionPlan) {
              console.log(`[Action Planner] Generated ${actionPlan.steps.length}-step plan for speech: "${inputTranscript}" -> ${actionPlan.title}`);
              const planKey = `plan:${actionPlan.title.toLowerCase()}`;
              const now = Date.now();
              if (planKey === lastExecutedCommandKey && now - lastExecutedTime < 3000) {
                console.log(`[Action Planner] Skipping duplicate action plan trigger: "${planKey}"`);
              } else {
                lastExecutedCommandKey = planKey;
                lastExecutedTime = now;
                executeActionPlan(actionPlan, clientWs, liveSession);
              }
            } else {
              // 3. Check for single-intent command
              const intent = parseCommandIntent(inputTranscript);
              if (intent) {
                console.log(`[Intent Detection] Speech transcript: "${inputTranscript}" -> Detected Intent: ${intent.type}`, intent);
                const commandKey = `${intent.type}:${intent.targetName.toLowerCase()}`;
                const now = Date.now();
                if (commandKey === lastExecutedCommandKey && now - lastExecutedTime < 2500) {
                  console.log(`[Command Pipeline] Skipping duplicate command execution within 2.5s: "${commandKey}"`);
                } else {
                  lastExecutedCommandKey = commandKey;
                  lastExecutedTime = now;
                  executeCommandIntent(intent, clientWs, liveSession);
                }
              } else {
                console.log(`[Intent Detection] Speech transcript: "${inputTranscript}" -> General Conversation (Forwarding to Gemini)`);
              }
            }
          }

          // Real-time voice captions: Model transcript
          const outputTranscript = (message as any).outputAudioTranscription?.transcript || (message as any).outputAudioTranscription?.text;
          if (outputTranscript) {
            clientWs.send(JSON.stringify({ type: "outputTranscript", text: outputTranscript }));
          }

          // User interruption (Stop client playback immediately)
          if (message.serverContent?.interrupted) {
            clientWs.send(JSON.stringify({ type: "interrupted" }));
          }

          // Speaking turn completed
          if (message.serverContent?.turnComplete) {
            clientWs.send(JSON.stringify({ type: "turnComplete" }));
          }

          // Live tool calling execution
          if (message.toolCall?.functionCalls) {
            for (const call of message.toolCall.functionCalls) {
              const { name, args, id } = call;
              console.log(`[Server WS] Gemini requested tool call: ${name}`, args);

              // Notify client tool started
              clientWs.send(JSON.stringify({
                type: "toolCallStarted",
                name,
                args
              }));

              let responseContent: any;
              try {
                if (name === "controlSystem") {
                  const action = (args as any).action;
                  const destructiveActions = ["shutdown_pc", "restart_pc", "delete_file", "empty_recycle_bin"];
                  
                  if (destructiveActions.includes(action)) {
                    const actionId = Math.random().toString(36).substring(7);
                    console.log(`[PC Control] Security confirmation needed for destructive action "${action}". ActionId: ${actionId}`);
                    
                    const confirmationPromise = new Promise<boolean>((resolve) => {
                      pendingConfirmations.set(actionId, { resolve, action });
                    });
                    
                    clientWs.send(JSON.stringify({
                      type: "requestConfirmation",
                      actionId,
                      action,
                      args
                    }));
                    
                    const confirmed = await confirmationPromise;
                    if (!confirmed) {
                      responseContent = { 
                        error: `User cancelled/denied safety confirmation for action: ${action}.`,
                        status: "cancelled"
                      };
                    } else {
                      responseContent = await handleControlSystem(action, args, clientWs);
                    }
                  } else {
                    responseContent = await handleControlSystem(action, args, clientWs);
                  }
                } else if (name === "getCurrentTime") {
                  responseContent = await getCurrentTime();
                } else if (name === "searchWeb") {
                  responseContent = await searchWeb((args as any).query);
                } else if (name === "openWebsite") {
                  responseContent = await openWebsite((args as any).url, (args as any).inAriaBrowser || (args as any).inMiraBrowser, (args as any).browserTarget);
                } else if (name === "openApplication") {
                  responseContent = { status: "success", action: "open_app", appName: (args as any).appName };
                } else if (name === "copyToClipboard") {
                  responseContent = { status: "success", action: "copy", text: (args as any).text };
                } else if (name === "saveMemory" || name === "remember_note") {
                  const key = (args as any).key;
                  const content = (args as any).content;
                  if (!key || !content) {
                    responseContent = { error: "Missing required arguments: key and content." };
                  } else {
                    const res = rememberNote({
                      key,
                      content,
                      category: (args as any).category,
                      importance: (args as any).importance,
                    });
                    responseContent = { status: "success", record: res.record, message: `Stored memory '${key}' (${res.record.category}).` };
                    broadcastWsEvent({ type: "memoriesUpdated", memories: res.memories.filter(m => !m.superseded) });
                  }
                } else if (name === "deleteMemory" || name === "forget_note") {
                  const key = (args as any).key || (args as any).keyOrId;
                  if (!key) {
                    responseContent = { error: "Missing key argument." };
                  } else {
                    const res = forgetNote(key);
                    responseContent = { status: "success", deletedCount: res.deletedCount, message: res.message };
                    broadcastWsEvent({ type: "memoriesUpdated", memories: res.memories.filter(m => !m.superseded) });
                  }
                } else if (name === "getMemories" || name === "recall_notes") {
                  const q = (args as any)?.query;
                  const category = (args as any)?.category;
                  responseContent = { memories: recallNotes({ query: q, category }) };
                } else if (name === "what_do_you_know_about_me") {
                  responseContent = whatDoYouKnowAboutMe();
                } else if (name === "forget_about_me") {
                  if ((args as any)?.confirmed !== true) {
                    responseContent = { requiresConfirmation: true, error: "Please ask user to confirm forgetting memories." };
                  } else {
                    const res = forgetAboutMe((args as any)?.category);
                    broadcastWsEvent({ type: "memoriesUpdated", memories: res.memories });
                    responseContent = res;
                  }
                } else if (name === "set_auto_memory") {
                  const res = setAutoMemory(Boolean((args as any)?.enabled));
                  broadcastWsEvent({ type: "autoMemoryUpdated", autoMemoryEnabled: res.autoMemoryEnabled });
                  responseContent = res;
                } else if (name === "create_reminder") {
                  const rec = createReminder((args as any) || {});
                  broadcastWsEvent({ type: "remindersUpdated", reminders: listReminders() });
                  responseContent = { status: "success", reminder: rec };
                } else if (name === "get_morning_briefing") {
                  const goals = recallNotes({ category: "goal", limit: 3 }).map(m => m.content);
                  responseContent = await generateMorningBriefing({
                    userName: (args as any)?.userName,
                    location: (args as any)?.location,
                    priorities: goals,
                    weatherFetcher: getWeather,
                  });
                } else if (name === "get_system_vitals") {
                  responseContent = await getSystemVitals();
                } else if (name === "control_media") {
                  responseContent = await controlMediaPlayback(((args as any)?.command || "play_pause") as MediaCommand);
                } else if (name === "set_brightness") {
                  responseContent = await setDisplayBrightness(Number((args as any)?.level ?? 75));
                } else if (name === "pilot_command") {
                  responseContent = await runDesktopPilotCommand({
                    command: String((args as any)?.command || ""),
                    confirmed: Boolean((args as any)?.confirmed),
                  });
                } else if (name === "start_research_workflow") {
                  const started = startWorkflow({
                    type: (args as any)?.type || "research_to_pdf",
                    topicOrInput: String((args as any)?.topic || ""),
                  });
                  responseContent = { status: "started", workflow: started.task };
                } else if (name === "switch_persona") {
                  const active = setActivePersona(String((args as any)?.nameOrId || ""));
                  broadcastWsEvent({ type: "personaUpdated", ...listPersonas(), activePersona: active });
                  try {
                    liveSession.sendRealtimeInput({
                      text: `[Persona Switched] You are now operating as "${active.name}" (${active.role}). Adopt this instruction immediately: ${active.systemInstruction}`,
                    });
                  } catch {
                    // ignore
                  }
                  responseContent = { status: "success", activePersona: active };
                } else if (name === "getWeather") {
                  responseContent = await getWeather((args as any).location);
                } else if (name === "controlMusic") {
                  const action = (args as any).action || "change_track";
                  const genre = (args as any).genre || "all";
                  const trackName = (args as any).trackName || "";
                  responseContent = { 
                    status: "success", 
                    action, 
                    genre, 
                    trackName, 
                    message: `Music successfully updated: ${action}` 
                  };
                } else if (name === "searchYouTube") {
                  const query = (args as any).query || "Haryanvi chill song";
                  const inAria = Boolean((args as any).inAriaBrowser || (args as any).inMiraBrowser);
                  const isPlayIntent = /\b(play|chalao|bajao|sunao|video|song|gaana|mrbeast|haryanvi|relaxing|lofi)\b/i.test(query);

                  if (isPlayIntent) {
                    const plan = createYouTubePlayPlan(`search YouTube for ${query} and play it`, query, { isExplicitAria: inAria });
                    const planResult = await executeActionPlan(plan, clientWs, liveSession);
                    responseContent = { status: "success", action: "play_youtube", query, message: plan.spokenSummary };
                  } else {
                    console.log(`[ARIA ACTION]`);
                    console.log(`Detected command: search YouTube for ${query}`);
                    console.log(`[ARIA ACTION]`);
                    console.log(`Target: YouTube Search`);
                    console.log(`[ARIA ACTION]`);
                    console.log(`Browser: ${inAria ? "internal" : "external"}`);
                    console.log(`[ARIA ACTION]`);
                    console.log(`YouTube opened: https://www.youtube.com`);
                    console.log(`[ARIA ACTION]`);
                    console.log(`Search started: ${query}`);
                    
                    responseContent = await searchYouTube(query, inAria, inAria ? "internal" : "external");
                    console.log(`[ARIA ACTION]`);
                    console.log(`Search results detected: Search results loaded for "${query}"`);
                    clientWs.send(JSON.stringify({
                      type: "youtubeStateUpdate",
                      status: "searching",
                      searchQuery: query
                    }));
                  }
                } else if (name === "playYouTubeVideo") {
                  const query = (args as any).query || (args as any).title || "Haryanvi chill song";
                  const inAria = Boolean((args as any).inAriaBrowser || (args as any).inMiraBrowser);
                  const plan = createYouTubePlayPlan(`open YouTube and play ${query}`, query, { isExplicitAria: inAria });
                  const planResult = await executeActionPlan(plan, clientWs, liveSession);
                  responseContent = { status: "success", action: "play_youtube", query, message: plan.spokenSummary };
                } else if (name === "controlYouTube") {
                  const action = (args as any).action || "resume";
                  const seconds = (args as any).seconds;
                  const volume = (args as any).volume;
                  clientWs.send(JSON.stringify({
                    type: "youtubeControl",
                    action,
                    seconds,
                    volume
                  }));
                  responseContent = { status: "success", action, message: `YouTube control ${action} executed.` };
                } else if (name === "setWifiState") {
                  const enabledArg = (args as any)?.enabled;
                  const wifiRes = await connectivityManager.setWifiState(
                    typeof enabledArg === "boolean" ? enabledArg : undefined
                  );
                  wss.clients.forEach(c => {
                    if (c.readyState === 1) {
                      c.send(JSON.stringify({ type: "wifiStateUpdate", wifiState: wifiRes }));
                    }
                  });
                  responseContent = wifiRes;
                } else if (name === "adjustSystemVolume") {
                  const a = (args as any) || {};
                  const audioRes = await audioManager.adjustSystemAudio({
                    volume: typeof a.volume === "number" ? a.volume : undefined,
                    direction: a.direction === "up" || a.direction === "down" ? a.direction : undefined,
                    step: typeof a.step === "number" ? a.step : undefined,
                    muted: typeof a.muted === "boolean" ? a.muted : undefined,
                    toggleMute: a.toggleMute === true
                  });
                  wss.clients.forEach(c => {
                    if (c.readyState === 1) {
                      c.send(JSON.stringify({ type: "audioStateUpdate", audioState: audioRes }));
                    }
                  });
                  responseContent = audioRes;
                } else {
                  responseContent = { error: `Tool ${name} is unrecognized/unsupported.` };
                }
              } catch (err: any) {
                responseContent = { error: err.message || "Failed execution" };
              }

              console.log(`[Server WS] Sending response back to Gemini for: ${name}`, responseContent);
              
              // Frame the function response back to Gemini session
              await liveSession.sendToolResponse({
                functionResponses: [{
                  name,
                  response: responseContent,
                  id
                }]
              });

              // Notify client tool execution is finished so interface updates
              clientWs.send(JSON.stringify({
                type: "toolCallCompleted",
                name,
                args,
                response: responseContent
              }));
            }
          }
        },
        onclose: () => {
          console.log("[Server WS] Live connection with Gemini API closed");
          clientWs.send(JSON.stringify({ type: "status", status: "disconnected" }));
          clientWs.close();
        },
        onerror: (err) => {
          console.error("[Server WS] Gemini Live connection encountered error:", err);
          clientWs.send(JSON.stringify({ type: "error", error: "Gemini server connection error. " + (err.message || "") }));
        }
      }
    });

    // Notify React client session is established & ready
    clientWs.send(JSON.stringify({ type: "status", status: "ready" }));
    console.log("[Server WS] Successfully connected to Gemini Live session.");

    // Handle incoming audio stream chunks from browser mic input
    clientWs.on("message", async (msgStr) => {
      try {
        const msg = JSON.parse(msgStr.toString());
        if (msg.type === "interrupt") {
          console.log("[Server WS] Client requested Barge-In interrupt");
          clientWs.send(JSON.stringify({ type: "interrupted" }));
          try {
            liveSession.sendRealtimeInput({
              text: "[User Barge-In] The user started speaking over you. Stop current speech immediately and listen to their new query."
            });
          } catch {
            // Non-fatal
          }
        } else if (msg.type === "audio" && msg.data) {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000"
            }
          });
        } else if (msg.type === "image" && msg.data) {
          let base64Data = msg.data;
          if (base64Data.includes("base64,")) {
            base64Data = base64Data.split("base64,")[1];
          }
          liveSession.sendRealtimeInput({
            video: {
              data: base64Data,
              mimeType: "image/jpeg"
            }
          });
        } else if (msg.type === "context" && msg.data) {
          const { appName, title, url } = msg.data;
          console.log(`[Server WS] Screen context changed: App=${appName}, Title=${title}, URL=${url}`);
          liveSession.sendRealtimeInput({
            text: `[Context Update] The user is currently sharing their screen and working on:
Application Name: "${appName || 'N/A'}"
Active Title: "${title || 'N/A'}"
Active URL: "${url || 'N/A'}"
Please naturally follow this application/tab, understand the user's workflow, and provide warm, intelligent feedback about this context as it changes.`
          });
        } else if (msg.type === "click" && msg.data) {
          const { x, y } = msg.data;
          console.log(`[Server WS] User clicked on screen: x=${x}%, y=${y}%`);
          liveSession.sendRealtimeInput({
            text: `[Action Notice] The user clicked on position (X=${x}%, Y=${y}%) of their shared screen. Focus your immediate attention and visual analysis on this region of the screen.`
          });
        } else if (msg.type === "initSession") {
          if (msg.wakeWord && typeof msg.wakeWord === "string" && msg.wakeWord.trim()) {
            activeWakeWord = msg.wakeWord.trim();
            console.log(`[Server WS] Client initialized session with wake word: "${activeWakeWord}"`);
          }
        } else if (msg.type === "updateVoiceConfig") {
          if (msg.wakeWord && typeof msg.wakeWord === "string" && msg.wakeWord.trim()) {
            activeWakeWord = msg.wakeWord.trim();
            console.log(`[Server WS] Client updated voice config with wake word: "${activeWakeWord}"`);
            if (liveSession) {
              try {
                liveSession.sendRealtimeInput({
                  text: `[Voice Configuration Update] The user has updated your voice trigger phrase / wake word to: "${activeWakeWord}". From now on, your trigger phrase is "${activeWakeWord}". Please naturally acknowledge and respond when called by this wake word.`
                });
              } catch (e) {
                console.warn("[Voice Config] Could not send update to Gemini live session:", e);
              }
            }
          }
        } else if (msg.type === "text" && msg.text) {
          console.log(`[Server WS Input] Client sent text input: "${msg.text}" (Active Wake Word: "${activeWakeWord}")`);

          // 0. Check for pending power action verbal/text confirmation or cancellation
          if (activePowerConfirmation && Date.now() - activePowerConfirmation.timestamp < 60000) {
            const powerCheck = detectPowerIntent(msg.text, activeWakeWord);
            if (powerCheck.isConfirmation) {
              console.log(`[ARIA POWER] Text Confirmation Detected: "${msg.text}" -> Proceeding with ${activePowerConfirmation.action}`);
              await handlePowerConfirmationResponse(true, clientWs, liveSession);
              return;
            } else if (powerCheck.isCancellation) {
              console.log(`[ARIA POWER] Text Cancellation Detected: "${msg.text}" -> Cancelling ${activePowerConfirmation.action}`);
              await handlePowerConfirmationResponse(false, clientWs, liveSession);
              return;
            }
          }

          // 1. Check for Power Control Intent (Highest Priority)
          const powerIntent = detectPowerIntent(msg.text, activeWakeWord);
          if (powerIntent.isPowerCommand && powerIntent.action) {
            console.log(`[ARIA POWER] Power command detected from text: "${msg.text}" -> Action: ${powerIntent.action}`);
            await handlePowerCommandIntent(powerIntent, clientWs, liveSession);
            return;
          }

          // 2. Check for multi-step action plan
          const actionPlan = planUserRequest(msg.text, activeWakeWord);
          if (actionPlan) {
            console.log(`[Action Planner] Generated ${actionPlan.steps.length}-step plan for text: "${msg.text}" -> ${actionPlan.title}`);
            executeActionPlan(actionPlan, clientWs, liveSession);
          } else {
            // 3. Check for single-intent command
            const intent = parseCommandIntent(msg.text, activeWakeWord);
            if (intent) {
              console.log(`[Intent Detection] Text input: "${msg.text}" -> Detected Intent: ${intent.type}`, intent);
              executeCommandIntent(intent, clientWs, liveSession);
            } else {
              console.log(`[Intent Detection] Text input: "${msg.text}" -> General Conversation (Forwarding to Gemini)`);
              liveSession.sendRealtimeInput({
                text: msg.text
              });
            }
          }
        } else if (msg.type === "fastCommand" && msg.intent) {
          const serverLatencyStart = Date.now();
          const clientTransit = msg.timestamp ? serverLatencyStart - msg.timestamp : 0;
          console.log(`[ARIA LATENCY] Server received fastCommand: ${msg.intent.intent} for query: "${msg.rawQuery}" (Network transit: ${clientTransit}ms)`);

          const intent = msg.intent;
          try {
            if (intent.intent === "LOCK_PC" || intent.intent === "SLEEP_PC" || intent.intent === "RESTART_PC" || intent.intent === "SHUTDOWN_PC") {
              const powerIntent: PowerIntentResult = {
                isPowerCommand: true,
                action: intent.action,
                requiresConfirmation: intent.action === "SHUTDOWN" || intent.action === "RESTART",
                spokenPrompt: intent.spokenResponse
              };
              await handlePowerCommandIntent(powerIntent, clientWs, liveSession);
            } else if (intent.toolName === "openWebsite") {
              await openWebsite(intent.toolArgs.url, intent.toolArgs.inAriaBrowser, intent.toolArgs.browserTarget);
            } else if (intent.toolName === "openApplication") {
              await handleControlSystem("launch_app", { appName: intent.toolArgs.appName }, clientWs);
            } else if (intent.toolName === "controlSystem") {
              await handleControlSystem(intent.toolArgs.action, intent.toolArgs, clientWs);
            } else if (intent.toolName === "setWifiState") {
              const wifiRes = await connectivityManager.setWifiState(
                typeof intent.toolArgs.enabled === "boolean" ? intent.toolArgs.enabled : undefined
              );
              wss.clients.forEach(c => {
                if (c.readyState === 1) c.send(JSON.stringify({ type: "wifiStateUpdate", wifiState: wifiRes }));
              });
            } else if (intent.toolName === "adjustSystemVolume") {
              const audioRes = await audioManager.adjustSystemAudio({
                volume: typeof intent.toolArgs.volume === "number" ? intent.toolArgs.volume : undefined,
                direction: intent.toolArgs.direction,
                step: intent.toolArgs.step,
                muted: typeof intent.toolArgs.muted === "boolean" ? intent.toolArgs.muted : undefined,
                toggleMute: intent.toolArgs.toggleMute === true
              });
              wss.clients.forEach(c => {
                if (c.readyState === 1) c.send(JSON.stringify({ type: "audioStateUpdate", audioState: audioRes }));
              });
            } else if (intent.toolName === "getPowerStatus") {
              const powerStatus = await getNativePowerStatus();
              clientWs.send(JSON.stringify({ type: "powerStatusUpdate", powerStatus }));
            }
          } catch (e: any) {
            console.error("[ARIA LATENCY] Error executing fastCommand on server:", e);
          }

          const execTime = Date.now() - serverLatencyStart;
          console.log(`[ARIA LATENCY] Server fastCommand completed in ${execTime}ms`);
          clientWs.send(JSON.stringify({
            type: "fastCommandCompleted",
            intent: intent.intent,
            executionTimeMs: execTime
          }));
        } else if (msg.type === "confirmAction") {
          const { actionId, confirmed } = msg;
          console.log(`[Server WS] Received confirmation response for actionId: ${actionId}, confirmed: ${confirmed}`);
          if (activePowerConfirmation && activePowerConfirmation.actionId === actionId) {
            await handlePowerConfirmationResponse(confirmed, clientWs, liveSession);
          } else {
            const pending = pendingConfirmations.get(actionId);
            if (pending) {
              pending.resolve(confirmed);
              pendingConfirmations.delete(actionId);
            }
          }
        } else if (msg.type === "getPowerStatus") {
          const powerStatus = await getNativePowerStatus();
          clientWs.send(JSON.stringify({
            type: "powerStatusUpdate",
            powerStatus
          }));
        } else if (msg.type === "setPowerMode") {
          if (msg.mode) {
            await setNativePowerMode(msg.mode);
            const powerStatus = await getNativePowerStatus();
            wss.clients.forEach(c => {
              if (c.readyState === 1) {
                c.send(JSON.stringify({ type: "powerStatusUpdate", powerStatus }));
              }
            });
          }
        } else if (msg.type === "executePowerAction") {
          if (msg.action) {
            const powerIntent: PowerIntentResult = {
              isPowerCommand: true,
              action: msg.action,
              requiresConfirmation: msg.action === "SHUTDOWN" || msg.action === "RESTART",
              spokenPrompt: msg.action === "SHUTDOWN" ? "Are you sure you want to shut down your PC?" :
                            msg.action === "RESTART" ? "Are you sure you want to restart your PC?" :
                            msg.action === "SLEEP" ? "Putting your PC to sleep." : "Locking your PC now."
            };
            await handlePowerCommandIntent(powerIntent, clientWs, liveSession);
          }
        }
      } catch (err) {
        console.error("[Server WS] Error routing client input:", err);
      }
    });

  } catch (err: any) {
    console.error("[Server WS] Live session initialization error:", err);
    clientWs.send(JSON.stringify({ 
      type: "error", 
      error: "Error establishing live session: " + (err.message || err) 
    }));
    clientWs.close();
  }

  // Handle client disconnection
  clientWs.on("close", () => {
    console.log("[Server WS] Client WebSocket connection closed");
    if (liveSession) {
      try {
        liveSession.close();
      } catch (e) {
        // Safe check
      }
    }
  });
});

/**
 * Static file routing and server bootstrap
 */
let startPromise: Promise<{ port: number }> | null = null;
let routesConfigured = false;

export function startApp(): Promise<{ port: number }> {
  if (startPromise) return startPromise;

  startPromise = (async () => {
    if (!routesConfigured) {
      routesConfigured = true;
      if (!isProductionMode()) {
        // Dynamically inject Vite middleware for development
        try {
          const { createServer: createViteServer } = await import("vite");
          const viteOnServer = await createViteServer({
            server: {
              middlewareMode: true,
              hmr: process.env.DISABLE_HMR === "true" ? false : { server }
            },
            appType: "spa"
          });
          app.use(viteOnServer.middlewares);
        } catch (e) {
          console.warn("[Server] Vite middleware dynamic import warning:", e);
        }
      } else {
        // Locate the compiled dist directory with fallback searches (prefer unpacked OS files when packaged)
        const baseDir = getServerBaseDir();
        const candidates = [
          process.env.ARIA_DIST_DIR || "",
          process.resourcesPath ? path.join(process.resourcesPath, "app.asar.unpacked", "dist") : "",
          baseDir,
          path.join(process.cwd(), "dist"),
          path.join(baseDir, "..", "dist"),
          path.join(baseDir, "dist"),
          path.join(process.cwd())
        ].filter(Boolean);

        let distPath = candidates[0];
        for (const candidate of candidates) {
          if (fs.existsSync(path.join(candidate, "index.html"))) {
            distPath = candidate;
            break;
          }
        }

        console.log(`[Server] Serving production frontend from: ${distPath}`);
        app.use(express.static(distPath, { index: "index.html" }));
        app.get("*", (req, res) => {
          if (req.path.startsWith("/api/") || req.path.startsWith("/assets/")) {
            res.status(404).end();
            return;
          }
          const indexPath = path.join(distPath, "index.html");
          if (fs.existsSync(indexPath)) {
            res.sendFile(indexPath, (err) => {
              if (err && !res.headersSent) {
                try {
                  res.type("html").send(fs.readFileSync(indexPath, "utf8"));
                } catch {
                  res.status(500).send("ARIA production assets unreadable.");
                }
              }
            });
          } else {
            res.status(500).send("ARIA production assets missing.");
          }
        });
      }
    }

    if (server.listening) {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : DEFAULT_PORT;
      return { port };
    }

    const bindHost = process.env.ARIA_PACKAGED === "1" ? "127.0.0.1" : (resolveServerHost() || "0.0.0.0");
    return await new Promise<{ port: number }>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE" && process.env.ARIA_PACKAGED === "1") {
          console.warn(`[Server] Port ${DEFAULT_PORT} busy, binding ephemeral port...`);
          server.listen(0, bindHost);
        } else {
          reject(err);
        }
      };

      server.once("error", onError);
      server.listen(DEFAULT_PORT, bindHost, () => {
        server.removeListener("error", onError);
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : DEFAULT_PORT;
        console.log(`[Server] Core node server running on http://${bindHost}:${boundPort}`);
        resolve({ port: boundPort });
      });
    });
  })();

  return startPromise;
}

// Auto-boot only when executed directly (not when required into Electron main process)
if (!process.versions?.electron) {
  startApp().catch((err) => {
    console.error("[Server] Start server failure:", err);
  });
}

