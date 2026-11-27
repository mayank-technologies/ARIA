/**
 * ARIA Desktop Pilot – Autonomous PC Control Engine
 *
 * Safe, allowlisted desktop automation for Windows (win32) and macOS (darwin):
 * - Open & close applications
 * - Window listing & switching
 * - OS UI automation (click, type, scroll, keyboard shortcuts) using Windows UIAutomation / macOS System Events
 * - Safe folder creation, file/folder opening, and calculator expression launching
 * - Cancellation via AbortSignal & explicit confirmation gate for destructive actions
 */

import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { ActionValidator } from "../desktop/security/ActionValidator";

export interface PilotCommandResult {
  success: boolean;
  action: string;
  platform: string;
  message: string;
  data?: any;
  requiresConfirmation?: boolean;
  permissionIssue?: string;
}

const SAFE_APP_ALIASES: Record<string, { win: string; winProc: string; mac: string }> = {
  notepad: { win: "notepad.exe", winProc: "notepad", mac: "TextEdit" },
  textedit: { win: "notepad.exe", winProc: "notepad", mac: "TextEdit" },
  calculator: { win: "calc.exe", winProc: "CalculatorApp", mac: "Calculator" },
  calc: { win: "calc.exe", winProc: "CalculatorApp", mac: "Calculator" },
  chrome: { win: "chrome.exe", winProc: "chrome", mac: "Google Chrome" },
  "google chrome": { win: "chrome.exe", winProc: "chrome", mac: "Google Chrome" },
  edge: { win: "msedge.exe", winProc: "msedge", mac: "Microsoft Edge" },
  firefox: { win: "firefox.exe", winProc: "firefox", mac: "Firefox" },
  vscode: { win: "code.cmd", winProc: "Code", mac: "Visual Studio Code" },
  "vs code": { win: "code.cmd", winProc: "Code", mac: "Visual Studio Code" },
  "visual studio code": { win: "code.cmd", winProc: "Code", mac: "Visual Studio Code" },
  spotify: { win: "spotify.exe", winProc: "Spotify", mac: "Spotify" },
  explorer: { win: "explorer.exe", winProc: "explorer", mac: "Finder" },
  finder: { win: "explorer.exe", winProc: "explorer", mac: "Finder" },
  terminal: { win: "wt.exe", winProc: "WindowsTerminal", mac: "Terminal" },
};

const SAFE_SHORTCUT_KEYS = new Set([
  "copy",
  "paste",
  "cut",
  "select_all",
  "save",
  "undo",
  "find",
  "close_tab",
  "new_tab",
  "switch_window",
  "enter",
  "escape",
]);

function execFileAbortable(
  file: string,
  args: string[],
  signal?: AbortSignal,
  timeout = 12000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Task cancelled by user."));
      return;
    }
    const child = execFile(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(err);
      else
        resolve({
          stdout: stdout ? stdout.toString() : "",
          stderr: stderr ? stderr.toString() : "",
        });
    });

    if (signal) {
      const onAbort = () => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        reject(new Error("Task cancelled by user."));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      child.on("exit", () => signal.removeEventListener("abort", onAbort));
    }
  });
}

async function runWinPs(script: string, signal?: AbortSignal): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout } = await execFileAbortable(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    signal
  );
  return stdout.trim();
}

export function resolveSafeUserFolder(target: string): string {
  const home = os.homedir();
  const normalized = (target || "").trim();
  const lower = normalized.toLowerCase();

  if (!normalized || lower === "home") return home;
  if (lower === "desktop") return path.join(home, "Desktop");
  if (lower === "downloads") return path.join(home, "Downloads");
  if (lower === "documents" || lower === "my documents") return path.join(home, "Documents");
  if (lower === "project" || lower === "my project" || lower === "my project folder" || lower === "workspace") {
    return process.cwd();
  }

  const expanded = normalized.startsWith("~/")
    ? path.join(home, normalized.slice(2))
    : path.isAbsolute(normalized)
    ? path.resolve(normalized)
    : path.resolve(path.join(home, "Desktop", normalized));

  // Block sensitive OS system paths
  const blocked = [
    "c:\\windows",
    "c:\\program files",
    "/system",
    "/library",
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
  ];
  const resolvedLower = path.resolve(expanded).toLowerCase();
  if (blocked.some((b) => resolvedLower === b || resolvedLower.startsWith(b + path.sep))) {
    throw new Error("Restricted OS system path is blocked for safety.");
  }
  return path.resolve(expanded);
}

export async function closeApplication(
  appName: string,
  signal?: AbortSignal
): Promise<PilotCommandResult> {
  const platform = os.platform();
  const clean = appName.toLowerCase().replace(/[^a-z0-9_\-\s]/g, "").trim();
  const alias = SAFE_APP_ALIASES[clean];
  if (!clean) {
    return { success: false, action: "close_app", platform, message: "Application name is required." };
  }

  if (platform === "win32") {
    const proc = alias ? alias.winProc : clean;
    try {
      await execFileAbortable("taskkill", ["/IM", `${proc}.exe`], signal);
      return { success: true, action: "close_app", platform, message: `Closed ${appName}.` };
    } catch (err: any) {
      return { success: false, action: "close_app", platform, message: `Could not close ${appName}: ${err?.message || err}` };
    }
  }

  if (platform === "darwin") {
    const macApp = alias ? alias.mac : appName.replace(/[^a-zA-Z0-9_\-\s]/g, "").trim();
    try {
      await execFileAbortable("osascript", ["-e", `tell application "${macApp}" to quit`], signal);
      return { success: true, action: "close_app", platform, message: `Quit ${macApp}.` };
    } catch (err: any) {
      return { success: false, action: "close_app", platform, message: `Could not quit ${macApp}: ${err?.message || err}` };
    }
  }

  return {
    success: false,
    action: "close_app",
    platform,
    message: "Closing desktop applications natively is supported on Windows and macOS targets.",
  };
}

export async function listOpenWindows(signal?: AbortSignal): Promise<PilotCommandResult> {
  const platform = os.platform();
  if (platform === "win32") {
    try {
      const out = await runWinPs(
        "Get-Process | Where-Object {$_.MainWindowTitle -ne ''} | Select-Object ProcessName, MainWindowTitle | ConvertTo-Json",
        signal
      );
      const parsed = out ? JSON.parse(out) : [];
      const windows = (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean);
      return {
        success: true,
        action: "list_windows",
        platform,
        message: `Found ${windows.length} active desktop windows.`,
        data: { windows },
      };
    } catch (err: any) {
      return { success: false, action: "list_windows", platform, message: err?.message || "Failed listing windows." };
    }
  }

  if (platform === "darwin") {
    try {
      const { stdout } = await execFileAbortable(
        "osascript",
        ["-e", 'tell application "System Events" to get name of every application process whose background only is false'],
        signal
      );
      const windows = stdout
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ ProcessName: name, MainWindowTitle: name }));
      return {
        success: true,
        action: "list_windows",
        platform,
        message: `Found ${windows.length} active macOS applications.`,
        data: { windows },
      };
    } catch (err: any) {
      const msg = String(err?.message || err);
      const perm = msg.includes("not allowed assistive") || msg.includes("1719")
        ? "Grant Accessibility access in System Settings -> Privacy & Security -> Accessibility."
        : undefined;
      return { success: false, action: "list_windows", platform, message: msg, permissionIssue: perm };
    }
  }

  return {
    success: false,
    action: "list_windows",
    platform,
    message: "Native window enumeration is available on Windows and macOS desktop targets.",
  };
}

export async function switchWindow(
  titleOrApp: string,
  signal?: AbortSignal
): Promise<PilotCommandResult> {
  const platform = os.platform();
  const safeTarget = titleOrApp.replace(/[^a-zA-Z0-9_\-\.\s]/g, "").trim();
  if (!safeTarget) {
    return { success: false, action: "switch_window", platform, message: "Target window name is required." };
  }

  if (platform === "win32") {
    const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
"@
$p = Get-Process | Where-Object { $_.MainWindowTitle -like "*${safeTarget}*" -or $_.ProcessName -like "*${safeTarget}*" } | Select-Object -First 1
if ($p -and $p.MainWindowHandle -ne 0) {
  [WinFocus]::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null
  [WinFocus]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  Write-Output $p.MainWindowTitle
} else {
  throw "Window not found"
}
`;
    try {
      const winTitle = await runWinPs(ps, signal);
      return { success: true, action: "switch_window", platform, message: `Focused window: ${winTitle}` };
    } catch {
      return { success: false, action: "switch_window", platform, message: `No window matching "${safeTarget}" was found.` };
    }
  }

  if (platform === "darwin") {
    try {
      await execFileAbortable("osascript", ["-e", `tell application "${safeTarget}" to activate`], signal);
      return { success: true, action: "switch_window", platform, message: `Activated ${safeTarget}.` };
    } catch (err: any) {
      return { success: false, action: "switch_window", platform, message: `Could not focus ${safeTarget}: ${err?.message || err}` };
    }
  }

  return {
    success: false,
    action: "switch_window",
    platform,
    message: "Window switching is supported on Windows and macOS native builds.",
  };
}

export async function performUiAutomation(
  params: {
    operation: "click" | "type" | "scroll" | "shortcut";
    x?: number;
    y?: number;
    text?: string;
    deltaY?: number;
    shortcut?: string;
  },
  signal?: AbortSignal
): Promise<PilotCommandResult> {
  const platform = os.platform();
  const { operation } = params;

  if (platform === "win32") {
    try {
      if (operation === "click" && typeof params.x === "number" && typeof params.y === "number") {
        const x = Math.round(params.x);
        const y = Math.round(params.y);
        const ps = `
Add-Type @"
using System.Runtime.InteropServices;
public class WinClick {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);
  public static void ClickAt(int x, int y) { SetCursorPos(x, y); mouse_event(0x02, 0, 0, 0, 0); mouse_event(0x04, 0, 0, 0, 0); }
}
"@
[WinClick]::ClickAt(${x}, ${y})
`;
        await runWinPs(ps, signal);
        return { success: true, action: "ui_click", platform, message: `Clicked screen position (${x}, ${y}).` };
      }

      if (operation === "scroll") {
        const delta = Math.round(params.deltaY ?? -240);
        const ps = `
Add-Type @"
using System.Runtime.InteropServices;
public class WinScroll {
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, int dwExtraInfo);
  public static void Scroll(int d) { mouse_event(0x0800, 0, 0, d, 0); }
}
"@
[WinScroll]::Scroll(${delta})
`;
        await runWinPs(ps, signal);
        return { success: true, action: "ui_scroll", platform, message: `Scrolled viewport (${delta}).` };
      }

      if (operation === "type" && typeof params.text === "string") {
        const b64 = Buffer.from(params.text, "utf8").toString("base64");
        const ps = `
Add-Type -AssemblyName System.Windows.Forms
$txt = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String("${b64}"))
[System.Windows.Forms.SendKeys]::SendWait($txt -replace '([+^%~(){}\\[\\]])', '{$1}')
`;
        await runWinPs(ps, signal);
        return { success: true, action: "ui_type", platform, message: "Typed text into active window." };
      }

      if (operation === "shortcut" && params.shortcut && SAFE_SHORTCUT_KEYS.has(params.shortcut)) {
        const map: Record<string, string> = {
          copy: "^c",
          paste: "^v",
          cut: "^x",
          select_all: "^a",
          save: "^s",
          undo: "^z",
          find: "^f",
          close_tab: "^w",
          new_tab: "^t",
          switch_window: "%{TAB}",
          enter: "{ENTER}",
          escape: "{ESC}",
        };
        const ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait("${map[params.shortcut]}")`;
        await runWinPs(ps, signal);
        return { success: true, action: "ui_shortcut", platform, message: `Triggered shortcut ${params.shortcut}.` };
      }

      return { success: false, action: "ui_automation", platform, message: "Unsupported UI automation parameters." };
    } catch (err: any) {
      return { success: false, action: "ui_automation", platform, message: err?.message || "Windows UI automation error." };
    }
  }

  if (platform === "darwin") {
    try {
      if (operation === "type" && typeof params.text === "string") {
        const escaped = params.text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        await execFileAbortable(
          "osascript",
          ["-e", `tell application "System Events" to keystroke "${escaped}"`],
          signal
        );
        return { success: true, action: "ui_type", platform, message: "Typed text via macOS System Events." };
      }

      if (operation === "shortcut" && params.shortcut && SAFE_SHORTCUT_KEYS.has(params.shortcut)) {
        const map: Record<string, string> = {
          copy: 'keystroke "c" using command down',
          paste: 'keystroke "v" using command down',
          cut: 'keystroke "x" using command down',
          select_all: 'keystroke "a" using command down',
          save: 'keystroke "s" using command down',
          undo: 'keystroke "z" using command down',
          find: 'keystroke "f" using command down',
          close_tab: 'keystroke "w" using command down',
          new_tab: 'keystroke "t" using command down',
          switch_window: 'key code 48 using command down',
          enter: "key code 36",
          escape: "key code 53",
        };
        await execFileAbortable(
          "osascript",
          ["-e", `tell application "System Events" to ${map[params.shortcut]}`],
          signal
        );
        return { success: true, action: "ui_shortcut", platform, message: `Triggered macOS shortcut ${params.shortcut}.` };
      }

      if (operation === "scroll") {
        const key = (params.deltaY ?? -1) < 0 ? "key code 125" : "key code 126";
        await execFileAbortable("osascript", ["-e", `tell application "System Events" to ${key}`], signal);
        return { success: true, action: "ui_scroll", platform, message: "Scrolled via macOS System Events." };
      }

      if (operation === "click" && typeof params.x === "number" && typeof params.y === "number") {
        const x = Math.round(params.x);
        const y = Math.round(params.y);
        const jxa = `ObjC.import('CoreGraphics'); var e1 = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, {x:${x}, y:${y}}, $.kCGMouseButtonLeft); var e2 = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, {x:${x}, y:${y}}, $.kCGMouseButtonLeft); $.CGEventPost($.kCGHIDEventTap, e1); $.CGEventPost($.kCGHIDEventTap, e2);`;
        await execFileAbortable("osascript", ["-l", "JavaScript", "-e", jxa], signal);
        return { success: true, action: "ui_click", platform, message: `Clicked screen position (${x}, ${y}).` };
      }

      return { success: false, action: "ui_automation", platform, message: "Unsupported macOS UI parameters." };
    } catch (err: any) {
      const msg = String(err?.message || err);
      const permissionIssue =
        msg.includes("1719") || msg.includes("assistive") || msg.includes("not allowed")
          ? "macOS Accessibility permission required: System Settings -> Privacy & Security -> Accessibility -> allow ARIA / Terminal."
          : undefined;
      return { success: false, action: "ui_automation", platform, message: msg, permissionIssue };
    }
  }

  return {
    success: false,
    action: "ui_automation",
    platform,
    message: "OS-level desktop UI automation is only active on native Windows and macOS builds.",
  };
}

export async function runDesktopPilotCommand(
  input: {
    command: string;
    confirmed?: boolean;
  },
  signal?: AbortSignal
): Promise<PilotCommandResult> {
  const platform = os.platform();
  const cmd = String(input.command || "").trim();
  const lower = cmd.toLowerCase();

  if (!cmd) {
    return { success: false, action: "noop", platform, message: "Command cannot be empty." };
  }

  // Confirmation gate for destructive / system-altering requests
  if (
    /\b(delete|remove\s+file|erase|overwrite|install\s+|uninstall|shut\s*down|restart|reboot|format)\b/i.test(lower) &&
    !input.confirmed
  ) {
    return {
      success: false,
      action: "confirmation_required",
      platform,
      requiresConfirmation: true,
      message: `Confirmation required before running potentially destructive command: "${cmd}"`,
    };
  }

  // 1. Open VS Code and inspect project
  if (/\b(?:open\s+vs\s*code|vscode)\b/i.test(lower) && /\b(project|inspect|workspace|folder)\b/i.test(lower)) {
    const projDir = process.cwd();
    if (platform === "win32" || platform === "darwin") {
      try {
        if (platform === "win32") {
          await execFileAbortable("cmd.exe", ["/c", "code", projDir], signal);
        } else {
          await execFileAbortable("open", ["-a", "Visual Studio Code", projDir], signal);
        }
        return {
          success: true,
          action: "open_vscode_project",
          platform,
          message: `Opened VS Code for workspace ${projDir}.`,
          data: { projectPath: projDir },
        };
      } catch (err: any) {
        return {
          success: false,
          action: "open_vscode_project",
          platform,
          message: `Could not launch VS Code automatically: ${err?.message || err}`,
        };
      }
    }
    return {
      success: true,
      action: "inspect_project_hint",
      platform,
      message: `Workspace ready for inspection at ${projDir}. Use PC Agent to inspect files cleanly.`,
      data: { projectPath: projDir },
    };
  }

  // 2. Create folder named X (e.g. "Create a folder named ARIA Projects")
  const folderMatch = cmd.match(/create\s+(?:a\s+)?folder\s+(?:named|called)\s+["']?([a-zA-Z0-9_\-\s]{1,64})["']?/i);
  if (folderMatch) {
    const folderName = folderMatch[1].trim();
    const baseDir =
      fs.existsSync(path.join(os.homedir(), "Desktop"))
        ? path.join(os.homedir(), "Desktop")
        : process.env.ARIA_USER_DATA_DIR || os.tmpdir();
    const targetPath = path.join(baseDir, folderName);
    fs.mkdirSync(targetPath, { recursive: true });
    return {
      success: true,
      action: "create_folder",
      platform,
      message: `Created folder "${folderName}" at ${targetPath}.`,
      data: { path: targetPath, folderName },
    };
  }

  // 3. Open folder (e.g. "Open my project folder", "Open Downloads")
  const openFolderMatch = lower.match(/open\s+(?:my\s+)?(project\s+folder|downloads|documents|desktop|workspace)/i);
  if (openFolderMatch) {
    const resolved = resolveSafeUserFolder(openFolderMatch[1]);
    if (platform === "win32") {
      await execFileAbortable("explorer.exe", [resolved], signal);
    } else if (platform === "darwin") {
      await execFileAbortable("open", [resolved], signal);
    }
    return {
      success: true,
      action: "open_folder",
      platform,
      message: `Resolved folder: ${resolved}`,
      data: { path: resolved },
    };
  }

  // 4. Open Chrome and search for X
  const searchMatch = cmd.match(/(?:open\s+(?:chrome|browser|edge)\s+and\s+)?search\s+(?:for\s+)?(.+)/i);
  if (searchMatch && /\b(chrome|browser|google|edge)\b/i.test(lower)) {
    const q = searchMatch[1].trim();
    const url = ActionValidator.sanitizeUrl(`https://www.google.com/search?q=${encodeURIComponent(q)}`);
    if (!url) {
      return { success: false, action: "open_url", platform, message: "Invalid search URL." };
    }
    if (platform === "win32") {
      await execFileAbortable("cmd.exe", ["/c", "start", "", url], signal);
    } else if (platform === "darwin") {
      await execFileAbortable("open", ["-a", "Google Chrome", url], signal).catch(() =>
        execFileAbortable("open", [url], signal)
      );
    }
    return {
      success: true,
      action: "browser_search",
      platform,
      message: `Searched Chrome for "${q}".`,
      data: { url, query: q },
    };
  }

  // 5. Open Notepad and write X
  const notepadMatch = cmd.match(/open\s+(?:notepad|textedit)\s+and\s+(?:write|type)\s+(.+)/i);
  if (notepadMatch) {
    const content = notepadMatch[1].trim();
    const outDir = path.join(process.env.ARIA_USER_DATA_DIR || os.tmpdir(), "notes");
    fs.mkdirSync(outDir, { recursive: true });
    const filePath = path.join(outDir, `aria_draft_${Date.now()}.txt`);
    fs.writeFileSync(filePath, content, "utf8");
    if (platform === "win32") {
      await execFileAbortable("notepad.exe", [filePath], signal);
    } else if (platform === "darwin") {
      await execFileAbortable("open", ["-a", "TextEdit", filePath], signal);
    }
    return {
      success: true,
      action: "write_notepad",
      platform,
      message: `Created draft text and opened editor (${filePath}).`,
      data: { filePath, preview: content.slice(0, 120) },
    };
  }

  // 6. Open Calculator and calculate expression
  const calcMatch = cmd.match(/(?:open\s+calculator\s+and\s+)?\b(?:calculate|compute|evaluate)\b\s+(.+)/i)
    || cmd.match(/\bwhat\s+is\s+([\d.(].+)/i);
  if (calcMatch) {
    const rawExpr = calcMatch[1]
      .replace(/,/g, "")
      .replace(/\bmultiplied\s+by\b/gi, " * ")
      .replace(/\btimes\b/gi, " * ")
      .replace(/(\d)\s*[xX×]\s*(\d)/g, "$1 * $2")
      .replace(/×/g, " * ")
      .replace(/\bdivided\s+by\b/gi, " / ")
      .replace(/(\d)\s*\bover\b\s*(\d)/gi, "$1 / $2")
      .replace(/÷/g, " / ")
      .replace(/\b(?:plus|added\s+to)\b/gi, " + ")
      .replace(/\b(?:minus|subtracted\s+by)\b/gi, " - ")
      .replace(/\b(?:modulo|mod)\b/gi, " % ")
      .replace(/[^0-9+\-*/().%\s]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    let resultValue: number | null = null;
    if (/\d/.test(rawExpr) && /^[0-9+\-*/().%\s]{1,128}$/.test(rawExpr)) {
      try {
        const evaluated = Function(`"use strict"; return (${rawExpr})`)();
        if (typeof evaluated === "number" && Number.isFinite(evaluated)) {
          resultValue = evaluated;
        }
      } catch {
        resultValue = null;
      }
    }
    if (platform === "win32") {
      execFileAbortable("cmd.exe", ["/c", "start", "", "calc.exe"], signal).catch(() => {});
    } else if (platform === "darwin") {
      execFileAbortable("open", ["-a", "Calculator"], signal).catch(() => {});
    }
    return {
      success: resultValue !== null,
      action: "calculate",
      platform,
      message:
        resultValue !== null
          ? `Calculated ${rawExpr} = ${resultValue}${platform === "win32" || platform === "darwin" ? " (Calculator launched)" : ""}.`
          : "Could not safely parse arithmetic expression.",
      data: { expression: rawExpr, result: resultValue },
    };
  }

  // 7. Close application
  const closeMatch = lower.match(/^(?:close|quit|exit)\s+([a-z0-9\s._-]{2,40})$/i);
  if (closeMatch) {
    return closeApplication(closeMatch[1].trim(), signal);
  }

  // 8. Switch window
  const switchMatch = lower.match(/^(?:switch\s+to|focus|bring\s+up)\s+([a-z0-9\s._-]{2,40})$/i);
  if (switchMatch) {
    return switchWindow(switchMatch[1].trim(), signal);
  }

  // 9. Open website / application fallback
  if (/\byoutube\b/i.test(lower)) {
    const url = "https://www.youtube.com";
    if (platform === "win32") await execFileAbortable("cmd.exe", ["/c", "start", "", url], signal);
    else if (platform === "darwin") await execFileAbortable("open", [url], signal);
    return { success: true, action: "open_url", platform, message: "Opened YouTube.", data: { url } };
  }

  const openMatch = lower.match(/^(?:open|launch|start)\s+([a-z0-9\s._-]{2,40})$/i);
  if (openMatch) {
    const target = openMatch[1].trim();
    const alias = SAFE_APP_ALIASES[target];
    if (platform === "win32") {
      await execFileAbortable("cmd.exe", ["/c", "start", "", alias ? alias.win : target], signal);
      return { success: true, action: "open_app", platform, message: `Launched ${target} on Windows.` };
    }
    if (platform === "darwin") {
      await execFileAbortable("open", ["-a", alias ? alias.mac : target], signal);
      return { success: true, action: "open_app", platform, message: `Opened ${target} on macOS.` };
    }
    return {
      success: true,
      action: "open_in_app_ui",
      platform,
      message: `Native desktop launch is active on Windows/macOS. Mapped '${target}' inside ARIA workspace.`,
      data: { appName: target },
    };
  }

  return {
    success: false,
    action: "unmatched",
    platform,
    message: `Command "${cmd}" did not match a deterministic desktop pilot action. Route through AI planner for multi-step breakdown.`,
  };
}
