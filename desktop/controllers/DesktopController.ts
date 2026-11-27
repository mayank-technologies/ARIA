/**
 * ARIA Abstract Desktop Controller
 * 
 * Provides unified interface and common utilities for OS-specific desktop controllers.
 */

import {
  DesktopPlatform,
  ActionResult,
  DesktopPowerStatus,
  DesktopSystemInfo,
  DesktopScreenSource
} from "../types";
import { ActionValidator } from "../security/ActionValidator";
import os from "node:os";

export abstract class DesktopController {
  abstract readonly platform: DesktopPlatform;
  abstract readonly platformName: string;

  /**
   * Safe application launcher
   */
  abstract openApplication(appName: string): Promise<ActionResult>;

  /**
   * Safe external browser URL opener
   */
  abstract openUrl(url: string): Promise<ActionResult>;

  /**
   * Workstation lock
   */
  abstract lockComputer(): Promise<ActionResult>;

  /**
   * System sleep / standby
   */
  abstract sleepComputer(): Promise<ActionResult>;

  /**
   * System restart (strictly confirmed)
   */
  abstract restartComputer(confirmed?: boolean): Promise<ActionResult>;

  /**
   * System shutdown (strictly confirmed)
   */
  abstract shutdownComputer(confirmed?: boolean): Promise<ActionResult>;

  /**
   * Audio volume controller (0-100 or relative)
   */
  abstract setSystemVolume(volume: number | "up" | "down"): Promise<ActionResult>;
  abstract getSystemVolume(): Promise<{ volume: number; isMuted: boolean }>;
  abstract toggleMute(): Promise<{ isMuted: boolean }>;

  async setMute(muted: boolean): Promise<ActionResult> {
    const { audioManager } = await import("../../audioManager");
    const res = await audioManager.setMute(muted);
    return {
      success: res.success,
      action: "SET_MUTE",
      message: res.message,
      data: { volume: res.volume, isMuted: res.isMuted },
      error: res.error,
      platform: this.platform,
    };
  }

  /**
   * ConnectivityManager Wi-Fi radio state controller
   */
  async setWifiState(enabled?: boolean): Promise<ActionResult> {
    const { connectivityManager } = await import("../../connectivityManager");
    const res = await connectivityManager.setWifiState(enabled);
    return {
      success: res.success,
      action: "SET_WIFI_STATE",
      message: res.message,
      data: res,
      error: res.error,
      platform: this.platform,
    };
  }

  async getWifiState(): Promise<{ enabled: boolean; state: "ON" | "OFF"; ssid: string | null }> {
    const { connectivityManager } = await import("../../connectivityManager");
    const res = await connectivityManager.getWifiState();
    return {
      enabled: res.enabled,
      state: res.state,
      ssid: res.ssid,
    };
  }

  async getSystemVitals(): Promise<any> {
    const { getSystemVitals } = await import("../../server/systemVitals");
    return getSystemVitals();
  }

  async setDisplayBrightness(level: number): Promise<ActionResult> {
    const { setDisplayBrightness } = await import("../../server/systemVitals");
    const res = await setDisplayBrightness(level);
    return {
      success: res.success,
      action: "SET_DISPLAY_BRIGHTNESS",
      message: res.message,
      data: res,
      platform: this.platform,
    };
  }

  async controlMediaPlayback(command: "play_pause" | "next" | "previous" | "stop" | "mute"): Promise<ActionResult> {
    const { controlMediaPlayback } = await import("../../server/systemVitals");
    const res = await controlMediaPlayback(command);
    return {
      success: res.success,
      action: "CONTROL_MEDIA_PLAYBACK",
      message: res.message,
      data: res,
      platform: this.platform,
    };
  }

  async closeApplication(appName: string): Promise<ActionResult> {
    const { closeApplication } = await import("../../server/desktopPilot");
    const res = await closeApplication(appName);
    return {
      success: res.success,
      action: "CLOSE_APPLICATION",
      message: res.message,
      data: res.data,
      platform: this.platform,
    };
  }

  async listOpenWindows(): Promise<ActionResult> {
    const { listOpenWindows } = await import("../../server/desktopPilot");
    const res = await listOpenWindows();
    return {
      success: res.success,
      action: "LIST_OPEN_WINDOWS",
      message: res.message,
      data: res.data,
      error: res.permissionIssue,
      platform: this.platform,
    };
  }

  async switchWindow(titleOrApp: string): Promise<ActionResult> {
    const { switchWindow } = await import("../../server/desktopPilot");
    const res = await switchWindow(titleOrApp);
    return {
      success: res.success,
      action: "SWITCH_WINDOW",
      message: res.message,
      data: res.data,
      error: res.permissionIssue,
      platform: this.platform,
    };
  }

  /**
   * Hardware power & battery state
   */
  abstract getPowerStatus(): Promise<DesktopPowerStatus>;

  /**
   * System telemetry & specs
   */
  async getSystemInfo(appVersion: string = "1.0.0"): Promise<DesktopSystemInfo> {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMemPercent = Math.round(((totalMem - freeMem) / totalMem) * 100);
    const cpus = os.cpus() || [];
    const cpuModel = cpus.length > 0 ? cpus[0].model.trim() : "Host CPU";
    const cpuCores = cpus.length || 4;

    // Calculate approximate CPU load
    let totalIdle = 0;
    let totalTick = 0;
    for (const cpu of cpus) {
      for (const type in cpu.times) {
        totalTick += (cpu.times as any)[type];
      }
      totalIdle += cpu.times.idle;
    }
    const cpuLoadPercent = Math.min(100, Math.max(5, Math.round((1 - totalIdle / (totalTick || 1)) * 100)));

    return {
      platform: this.platform,
      platformName: this.platformName,
      osRelease: os.release(),
      arch: os.arch(),
      hostname: os.hostname(),
      username: os.userInfo ? os.userInfo().username : "User",
      cpuModel,
      cpuCores,
      cpuLoadPercent,
      totalMemoryBytes: totalMem,
      freeMemoryBytes: freeMem,
      usedMemoryPercent: usedMemPercent,
      uptimeSeconds: Math.floor(os.uptime()),
      appVersion,
      isElectron: Boolean(process.versions.electron)
    };
  }

  /**
   * Safe command execution wrapper (no shell interpolation for arguments)
   */
  protected executeFileSafe(file: string, args: string[] = []): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      import("node:child_process").then(({ execFile }) => {
        execFile(file, args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
          if (err) {
            reject(err);
          } else {
            resolve({ stdout: stdout ? stdout.toString() : "", stderr: stderr ? stderr.toString() : "" });
          }
        });
      }).catch(reject);
    });
  }

  /**
   * Safe command execution wrapper for fixed static OS commands
   */
  protected executeShellSafe(cmd: string): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      // Import child_process dynamically
      import("node:child_process").then(({ exec }) => {
        exec(cmd, { timeout: 15000 }, (err, stdout, stderr) => {
          if (err) {
            reject(err);
          } else {
            resolve({ stdout: stdout ? stdout.toString() : "", stderr: stderr ? stderr.toString() : "" });
          }
        });
      }).catch(reject);
    });
  }
}
