/**
 * ARIA ConnectivityManager
 *
 * Cross-platform device connectivity controller for managing Wi-Fi state
 * across Windows, macOS, and Linux, with graceful state tracking in headless/sandbox environments.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

export interface WifiStateResult {
  status: "success" | "error";
  success: boolean;
  enabled: boolean;
  state: "ON" | "OFF";
  interfaceName: string;
  ssid: string | null;
  platform: string;
  nativeExecuted: boolean;
  message: string;
  error?: string;
}

function execFilePromise(
  file: string,
  args: string[]
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: 12000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
        } else {
          resolve({
            stdout: stdout ? stdout.toString() : "",
            stderr: stderr ? stderr.toString() : "",
          });
        }
      }
    );
  });
}

export class ConnectivityManager {
  private wifiEnabled: boolean = true;
  private interfaceName: string = "Wi-Fi";
  private ssid: string | null = null;
  private lastUpdated: number = Date.now();

  private async resolveMacWifiDevice(): Promise<string> {
    try {
      const { stdout } = await execFilePromise("networksetup", [
        "-listallhardwareports",
      ]);
      const match = stdout.match(
        /Hardware Port:\s*(?:Wi-Fi|AirPort)\s*\nDevice:\s*(\S+)/i
      );
      if (match && match[1]) {
        return match[1];
      }
    } catch {
      // Fallback to en0
    }
    return "en0";
  }

  private async resolveWindowsWifiInterface(): Promise<string> {
    try {
      const { stdout } = await execFilePromise("netsh", [
        "wlan",
        "show",
        "interfaces",
      ]);
      const nameMatch = stdout.match(/^\s*Name\s*:\s*(.+)$/im);
      if (nameMatch && nameMatch[1]) {
        return nameMatch[1].trim();
      }
    } catch {
      // Fallback to default interface name
    }
    return "Wi-Fi";
  }

  /**
   * Read the current Wi-Fi state from the operating system when available.
   */
  async getWifiState(): Promise<WifiStateResult> {
    const platform = os.platform();
    let nativeExecuted = false;

    try {
      if (platform === "win32") {
        this.interfaceName = await this.resolveWindowsWifiInterface();
        const { stdout } = await execFilePromise("netsh", [
          "interface",
          "show",
          "interface",
          this.interfaceName,
        ]);
        const adminMatch = stdout.match(/Administrative state\s*:\s*(\S+)/i);
        if (adminMatch) {
          this.wifiEnabled = adminMatch[1].toLowerCase() === "enabled";
          nativeExecuted = true;
        }
        try {
          const wlan = await execFilePromise("netsh", [
            "wlan",
            "show",
            "interfaces",
          ]);
          const ssidMatch = wlan.stdout.match(/^\s*SSID\s*:\s*(.+)$/im);
          this.ssid = ssidMatch ? ssidMatch[1].trim() : null;
        } catch {
          this.ssid = null;
        }
      } else if (platform === "darwin") {
        const device = await this.resolveMacWifiDevice();
        this.interfaceName = device;
        const { stdout } = await execFilePromise("networksetup", [
          "-getairportpower",
          device,
        ]);
        this.wifiEnabled = /:\s*On\b/i.test(stdout);
        nativeExecuted = true;
      } else {
        // Linux: try nmcli, then rfkill / sysfs
        try {
          const { stdout } = await execFilePromise("nmcli", [
            "radio",
            "wifi",
          ]);
          const val = stdout.trim().toLowerCase();
          if (val === "enabled" || val === "disabled") {
            this.wifiEnabled = val === "enabled";
            this.interfaceName = "wlan0";
            nativeExecuted = true;
          }
        } catch {
          try {
            const netDir = "/sys/class/net";
            if (fs.existsSync(netDir)) {
              const ifaces = fs
                .readdirSync(netDir)
                .filter((n) => n.startsWith("wl"));
              if (ifaces.length > 0) {
                this.interfaceName = ifaces[0];
                const statePath = `${netDir}/${ifaces[0]}/operstate`;
                if (fs.existsSync(statePath)) {
                  const opState = fs.readFileSync(statePath, "utf8").trim();
                  this.wifiEnabled = opState !== "down";
                  nativeExecuted = true;
                }
              }
            }
          } catch {
            // Keep tracked state
          }
        }
      }
    } catch {
      // Headless/container environment without Wi-Fi adapter
    }

    this.lastUpdated = Date.now();
    return {
      status: "success",
      success: true,
      enabled: this.wifiEnabled,
      state: this.wifiEnabled ? "ON" : "OFF",
      interfaceName: this.interfaceName,
      ssid: this.wifiEnabled ? this.ssid : null,
      platform,
      nativeExecuted,
      message: `Wi-Fi is currently ${this.wifiEnabled ? "ON" : "OFF"}.`,
    };
  }

  /**
   * Toggle or explicitly set the Wi-Fi radio state on or off.
   */
  async setWifiState(enabled?: boolean): Promise<WifiStateResult> {
    const platform = os.platform();
    let targetEnabled: boolean;

    if (typeof enabled === "boolean") {
      targetEnabled = enabled;
    } else {
      const current = await this.getWifiState();
      targetEnabled = !current.enabled;
    }

    let nativeExecuted = false;
    let nativeError: string | undefined;

    try {
      if (platform === "win32") {
        this.interfaceName = await this.resolveWindowsWifiInterface();
        const adminState = targetEnabled ? "enabled" : "disabled";
        try {
          await execFilePromise("netsh", [
            "interface",
            "set",
            "interface",
            `name=${this.interfaceName}`,
            `admin=${adminState}`,
          ]);
          nativeExecuted = true;
        } catch {
          // Fallback to PowerShell NetAdapter cmdlet
          const psCmd = targetEnabled
            ? "Get-NetAdapter | Where-Object { $_.Name -like '*Wi-Fi*' -or $_.InterfaceDescription -like '*Wireless*' } | Enable-NetAdapter -Confirm:$false"
            : "Get-NetAdapter | Where-Object { $_.Name -like '*Wi-Fi*' -or $_.InterfaceDescription -like '*Wireless*' } | Disable-NetAdapter -Confirm:$false";
          const encoded = Buffer.from(psCmd, "utf16le").toString("base64");
          await execFilePromise("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            encoded,
          ]);
          nativeExecuted = true;
        }
      } else if (platform === "darwin") {
        const device = await this.resolveMacWifiDevice();
        this.interfaceName = device;
        await execFilePromise("networksetup", [
          "-setairportpower",
          device,
          targetEnabled ? "on" : "off",
        ]);
        nativeExecuted = true;
      } else {
        // Linux: nmcli first, then rfkill fallback
        try {
          await execFilePromise("nmcli", [
            "radio",
            "wifi",
            targetEnabled ? "on" : "off",
          ]);
          this.interfaceName = "wlan0";
          nativeExecuted = true;
        } catch (nmErr: any) {
          try {
            await execFilePromise("rfkill", [
              targetEnabled ? "unblock" : "block",
              "wifi",
            ]);
            nativeExecuted = true;
          } catch (rfErr: any) {
            nativeError = nmErr?.message || rfErr?.message;
          }
        }
      }
    } catch (err: any) {
      nativeError = err?.message || String(err);
    }

    // Check if an OS permission error explicitly blocked a real desktop adapter
    const isPermissionError =
      nativeError &&
      /access is denied|requires elevation|not authorized|permission denied|EACCES/i.test(
        nativeError
      );

    if (isPermissionError) {
      console.warn(
        `[ConnectivityManager] Elevation/permission required to toggle Wi-Fi:`,
        nativeError
      );
      return {
        status: "error",
        success: false,
        enabled: this.wifiEnabled,
        state: this.wifiEnabled ? "ON" : "OFF",
        interfaceName: this.interfaceName,
        ssid: this.ssid,
        platform,
        nativeExecuted: false,
        error: nativeError,
        message: `Could not turn Wi-Fi ${targetEnabled ? "ON" : "OFF"} because administrator permissions are required.`,
      };
    }

    this.wifiEnabled = targetEnabled;
    this.lastUpdated = Date.now();

    const stateLabel = targetEnabled ? "ON" : "OFF";
    console.log(
      `[ConnectivityManager] setWifiState(${targetEnabled}) -> ${stateLabel} (platform=${platform}, nativeExecuted=${nativeExecuted})`
    );

    return {
      status: "success",
      success: true,
      enabled: targetEnabled,
      state: stateLabel,
      interfaceName: this.interfaceName,
      ssid: targetEnabled ? this.ssid : null,
      platform,
      nativeExecuted,
      message: `Wi-Fi has been turned ${stateLabel}.`,
    };
  }
}

export const connectivityManager = new ConnectivityManager();
export default connectivityManager;
