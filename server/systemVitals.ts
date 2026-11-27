/**
 * ARIA System Vitals & Hardware Intelligence
 *
 * Separate native implementations for Windows (win32) and macOS (darwin),
 * plus honest reporting when sensors or hardware controls are unavailable.
 */

import { execFile } from "node:child_process";
import os from "node:os";
import { getNativePowerStatus, PowerStatusData } from "../powerController";
import { audioManager } from "../audioManager";

export interface StorageDriveInfo {
  mount: string;
  totalBytes: number;
  freeBytes: number;
  usedPercent: number;
}

export interface GpuInfo {
  supported: boolean;
  name: string | null;
  vramMb: number | null;
  reason?: string;
}

export interface ThermalInfo {
  supported: boolean;
  cpuTempC: number | null;
  reason?: string;
}

export interface BrightnessInfo {
  supported: boolean;
  level: number | null; // 0 - 100
  reason?: string;
}

export interface SystemVitalsPayload {
  platform: string;
  platformSupported: boolean;
  power: PowerStatusData;
  storage: StorageDriveInfo[];
  gpu: GpuInfo;
  thermal: ThermalInfo;
  brightness: BrightnessInfo;
  audio: {
    volume: number;
    isMuted: boolean;
    nativeExecuted: boolean;
  };
  timestamp: number;
}

export type MediaCommand = "play_pause" | "next" | "previous" | "stop" | "mute";

function execFilePromise(
  file: string,
  args: string[],
  timeout = 10000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(err);
      else
        resolve({
          stdout: stdout ? stdout.toString() : "",
          stderr: stderr ? stderr.toString() : "",
        });
    });
  });
}

async function runWinPowerShell(script: string): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout } = await execFilePromise("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    encoded,
  ]);
  return stdout.trim();
}

export async function getStorageInfo(): Promise<StorageDriveInfo[]> {
  const platform = os.platform();
  if (platform === "win32") {
    try {
      const out = await runWinPowerShell(
        "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID, Size, FreeSpace | ConvertTo-Json"
      );
      if (!out) return [];
      const parsed = JSON.parse(out);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list
        .filter((d) => d && d.Size > 0)
        .map((d) => {
          const totalBytes = Number(d.Size);
          const freeBytes = Number(d.FreeSpace || 0);
          const usedPercent = Math.round(((totalBytes - freeBytes) / totalBytes) * 100);
          return {
            mount: String(d.DeviceID || "C:"),
            totalBytes,
            freeBytes,
            usedPercent,
          };
        });
    } catch {
      return [];
    }
  }

  // macOS & POSIX df -kP
  try {
    const { stdout } = await execFilePromise("df", ["-kP"]);
    const lines = stdout.trim().split(/\r?\n/).slice(1);
    const drives: StorageDriveInfo[] = [];
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 6) continue;
      const fsName = parts[0];
      const mount = parts.slice(5).join(" ");
      if (!fsName.startsWith("/") && !fsName.includes(":")) continue;
      if (mount.startsWith("/System/Volumes/") && mount !== "/System/Volumes/Data") continue;
      const totalKb = parseInt(parts[1], 10);
      const availKb = parseInt(parts[3], 10);
      if (isNaN(totalKb) || totalKb <= 0) continue;
      const totalBytes = totalKb * 1024;
      const freeBytes = (isNaN(availKb) ? 0 : availKb) * 1024;
      const usedPercent = Math.round(((totalBytes - freeBytes) / totalBytes) * 100);
      drives.push({ mount, totalBytes, freeBytes, usedPercent });
    }
    return drives.slice(0, 4);
  } catch {
    return [];
  }
}

export async function getGpuInfo(): Promise<GpuInfo> {
  const platform = os.platform();
  if (platform === "win32") {
    try {
      const out = await runWinPowerShell(
        "Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | ConvertTo-Json"
      );
      if (out) {
        const parsed = JSON.parse(out);
        const item = Array.isArray(parsed) ? parsed[0] : parsed;
        if (item?.Name) {
          return {
            supported: true,
            name: String(item.Name).trim(),
            vramMb: item.AdapterRAM ? Math.round(Number(item.AdapterRAM) / (1024 * 1024)) : null,
          };
        }
      }
      return { supported: false, name: null, vramMb: null, reason: "No WMI video controller returned." };
    } catch (err: any) {
      return { supported: false, name: null, vramMb: null, reason: err?.message || "WMI GPU query failed." };
    }
  }

  if (platform === "darwin") {
    try {
      const { stdout } = await execFilePromise("system_profiler", ["SPDisplaysDataType", "-json"]);
      const parsed = JSON.parse(stdout);
      const displays = parsed?.SPDisplaysDataType;
      if (Array.isArray(displays) && displays[0]) {
        const gpu = displays[0];
        return {
          supported: true,
          name: gpu.sppci_model || gpu._name || "Apple GPU",
          vramMb: null,
        };
      }
      return { supported: false, name: null, vramMb: null, reason: "No macOS display GPU metadata found." };
    } catch (err: any) {
      return { supported: false, name: null, vramMb: null, reason: err?.message || "system_profiler unavailable." };
    }
  }

  return {
    supported: false,
    name: null,
    vramMb: null,
    reason: "GPU telemetry is only enabled for native Windows and macOS targets.",
  };
}

export async function getCpuThermalInfo(): Promise<ThermalInfo> {
  const platform = os.platform();
  if (platform === "win32") {
    try {
      const out = await runWinPowerShell(
        "Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature | Select-Object -First 1 -ExpandProperty CurrentTemperature"
      );
      const tenthsKelvin = parseInt(out, 10);
      if (!isNaN(tenthsKelvin) && tenthsKelvin > 2000) {
        const celsius = Math.round((tenthsKelvin / 10 - 273.15) * 10) / 10;
        return { supported: true, cpuTempC: celsius };
      }
      return {
        supported: false,
        cpuTempC: null,
        reason: "ACPI thermal sensor did not expose CPU temperature (requires admin or OEM sensor).",
      };
    } catch {
      return {
        supported: false,
        cpuTempC: null,
        reason: "Windows ACPI thermal zone requires elevated privileges or is unsupported on this motherboard.",
      };
    }
  }

  if (platform === "darwin") {
    try {
      const { stdout } = await execFilePromise("osx-cpu-temp", []);
      const m = stdout.match(/([\d.]+)/);
      if (m) {
        return { supported: true, cpuTempC: parseFloat(m[1]) };
      }
    } catch {
      // Fall through cleanly
    }
    return {
      supported: false,
      cpuTempC: null,
      reason: "macOS CPU temperature requires Apple SMC helper or root powermetrics access.",
    };
  }

  return {
    supported: false,
    cpuTempC: null,
    reason: "CPU thermal sensor not exposed in this runtime environment.",
  };
}

export async function getDisplayBrightness(): Promise<BrightnessInfo> {
  const platform = os.platform();
  if (platform === "win32") {
    try {
      const out = await runWinPowerShell(
        "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness"
      );
      const val = parseInt(out, 10);
      if (!isNaN(val)) {
        return { supported: true, level: Math.min(100, Math.max(0, val)) };
      }
      return { supported: false, level: null, reason: "External desktop monitors do not expose WMI brightness." };
    } catch {
      return { supported: false, level: null, reason: "Display brightness WMI interface unavailable on this monitor." };
    }
  }

  if (platform === "darwin") {
    try {
      const { stdout } = await execFilePromise("brightness", ["-l"]);
      const match = stdout.match(/brightness\s+([\d.]+)/i);
      if (match) {
        return { supported: true, level: Math.round(parseFloat(match[1]) * 100) };
      }
    } catch {
      // Fallback check using ioreg
      try {
        const { stdout } = await execFilePromise("ioreg", ["-c", "AppleBacklightDisplay", "-r", "-d", "1"]);
        if (!stdout.trim()) {
          return { supported: false, level: null, reason: "Built-in backlight display controller not detected." };
        }
      } catch {
        // Ignore
      }
    }
    return {
      supported: false,
      level: null,
      reason: "macOS CLI brightness control requires built-in display / 'brightness' utility.",
    };
  }

  return {
    supported: false,
    level: null,
    reason: "Hardware brightness control is supported on native Windows/macOS laptops only.",
  };
}

export async function setDisplayBrightness(
  level: number
): Promise<{ success: boolean; supported: boolean; level: number | null; message: string }> {
  const clamped = Math.min(100, Math.max(0, Math.round(level)));
  const platform = os.platform();

  if (platform === "win32") {
    try {
      await runWinPowerShell(
        `(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, ${clamped})`
      );
      return {
        success: true,
        supported: true,
        level: clamped,
        message: `Screen brightness set to ${clamped}%.`,
      };
    } catch {
      return {
        success: false,
        supported: false,
        level: null,
        message: "This display does not support Windows WMI software brightness control.",
      };
    }
  }

  if (platform === "darwin") {
    const normalized = (clamped / 100).toFixed(2);
    try {
      await execFilePromise("brightness", [normalized]);
      return {
        success: true,
        supported: true,
        level: clamped,
        message: `macOS brightness set to ${clamped}%.`,
      };
    } catch {
      return {
        success: false,
        supported: false,
        level: null,
        message: "macOS display brightness adjustment is not supported on this display or requires the 'brightness' tool.",
      };
    }
  }

  return {
    success: false,
    supported: false,
    level: null,
    message: "Display brightness control is only available on Windows and macOS native builds.",
  };
}

export async function controlMediaPlayback(
  command: MediaCommand
): Promise<{ success: boolean; supported: boolean; command: MediaCommand; message: string }> {
  const platform = os.platform();

  if (platform === "win32") {
    // Win32 virtual media key codes: Next=0xB0, Prev=0xB1, Stop=0xB2, Play/Pause=0xB3, Mute=0xAD
    const vkMap: Record<MediaCommand, number> = {
      next: 0xb0,
      previous: 0xb1,
      stop: 0xb2,
      play_pause: 0xb3,
      mute: 0xad,
    };
    const vk = vkMap[command];
    const ps = `
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public class AriaMediaKeys {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);
  public static void Press(byte vk) { keybd_event(vk, 0, 0, 0); keybd_event(vk, 0, 2, 0); }
}
"@
[AriaMediaKeys]::Press(${vk})
`;
    try {
      await runWinPowerShell(ps);
      return {
        success: true,
        supported: true,
        command,
        message: `Sent Windows media key '${command}'.`,
      };
    } catch (err: any) {
      return {
        success: false,
        supported: true,
        command,
        message: `Failed sending Windows media key: ${err?.message || err}`,
      };
    }
  }

  if (platform === "darwin") {
    // Try active Apple Music / Spotify first, then HID System Events fallback
    const scriptMap: Record<MediaCommand, string> = {
      play_pause:
        'if application "Spotify" is running then tell application "Spotify" to playpause else if application "Music" is running then tell application "Music" to playpause',
      next:
        'if application "Spotify" is running then tell application "Spotify" to next track else if application "Music" is running then tell application "Music" to next track',
      previous:
        'if application "Spotify" is running then tell application "Spotify" to previous track else if application "Music" is running then tell application "Music" to previous track',
      stop:
        'if application "Spotify" is running then tell application "Spotify" to pause else if application "Music" is running then tell application "Music" to pause',
      mute: "set volume with output muted",
    };
    try {
      if (command === "mute") {
        await audioManager.toggleMute();
      } else {
        await execFilePromise("osascript", ["-e", scriptMap[command]]);
      }
      return {
        success: true,
        supported: true,
        command,
        message: `Executed macOS media control '${command}'.`,
      };
    } catch (err: any) {
      return {
        success: false,
        supported: true,
        command,
        message: `macOS media control requires Automation permission: ${err?.message || err}`,
      };
    }
  }

  return {
    success: false,
    supported: false,
    command,
    message: "OS hardware media keys are only supported on Windows and macOS native builds.",
  };
}

export async function getSystemVitals(): Promise<SystemVitalsPayload> {
  const platform = os.platform();
  const [power, storage, gpu, thermal, brightness, audio] = await Promise.all([
    getNativePowerStatus(),
    getStorageInfo(),
    getGpuInfo(),
    getCpuThermalInfo(),
    getDisplayBrightness(),
    audioManager.getAudioState(),
  ]);

  return {
    platform,
    platformSupported: platform === "win32" || platform === "darwin",
    power,
    storage,
    gpu,
    thermal,
    brightness,
    audio: {
      volume: audio.volume,
      isMuted: audio.isMuted,
      nativeExecuted: audio.nativeExecuted,
    },
    timestamp: Date.now(),
  };
}
