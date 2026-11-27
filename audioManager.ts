/**
 * ARIA AudioManager
 *
 * Cross-platform device system volume and mute controller for Windows, macOS, and Linux,
 * with consistent state synchronization for web and Electron runtime environments.
 */

import { execFile } from "node:child_process";
import os from "node:os";

export interface AudioStateResult {
  status: "success" | "error";
  success: boolean;
  volume: number; // 0 - 100
  isMuted: boolean;
  platform: string;
  nativeExecuted: boolean;
  message: string;
  error?: string;
}

export interface AdjustSystemAudioParams {
  volume?: number;
  direction?: "up" | "down";
  step?: number;
  muted?: boolean;
  toggleMute?: boolean;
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

function clampVolume(vol: number): number {
  if (isNaN(vol)) return 75;
  return Math.min(100, Math.max(0, Math.round(vol)));
}

// PowerShell CoreAudio endpoint bridge (Windows 10/11)
const WIN_CORE_AUDIO_CS = `
using System;
using System.Runtime.InteropServices;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid id, int clsCtx, IntPtr activationParams, out IAudioEndpointVolume aev);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int f();
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumeratorComObject {}

public class AriaAudioBridge {
  private static IAudioEndpointVolume GetVol() {
    var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev;
    enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    IAudioEndpointVolume vol;
    dev.Activate(ref iid, 23, IntPtr.Zero, out vol);
    return vol;
  }
  public static int GetVolume() {
    float level = 0;
    GetVol().GetMasterVolumeLevelScalar(out level);
    return (int)Math.Round(level * 100);
  }
  public static void SetVolume(int pct) {
    float level = Math.Max(0f, Math.Min(1f, pct / 100f));
    GetVol().SetMasterVolumeLevelScalar(level, Guid.Empty);
  }
  public static bool GetMute() {
    bool mute = false;
    GetVol().GetMute(out mute);
    return mute;
  }
  public static void SetMute(bool mute) {
    GetVol().SetMute(mute, Guid.Empty);
  }
}
`;

export class AudioManager {
  private currentVolume: number = 75;
  private isMuted: boolean = false;
  private lastUpdated: number = Date.now();

  private async runWindowsPowerShell(psScript: string): Promise<string> {
    const encoded = Buffer.from(psScript, "utf16le").toString("base64");
    const { stdout } = await execFilePromise("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      encoded,
    ]);
    return stdout.trim();
  }

  /**
   * Read the device's current system volume (0-100) and mute status.
   */
  async getAudioState(): Promise<AudioStateResult> {
    const platform = os.platform();
    let nativeExecuted = false;

    try {
      if (platform === "win32") {
        const script = `Add-Type -TypeDefinition @'\n${WIN_CORE_AUDIO_CS}\n'@ -Language CSharp; Write-Output "$([AriaAudioBridge]::GetVolume()),$([AriaAudioBridge]::GetMute())"`;
        const out = await this.runWindowsPowerShell(script);
        const [volStr, muteStr] = out.split(",");
        const vol = parseInt(volStr, 10);
        if (!isNaN(vol)) {
          this.currentVolume = clampVolume(vol);
          this.isMuted = String(muteStr).trim().toLowerCase() === "true";
          nativeExecuted = true;
        }
      } else if (platform === "darwin") {
        const { stdout } = await execFilePromise("osascript", [
          "-e",
          "get volume settings",
        ]);
        const volMatch = stdout.match(/output volume:(\d+)/i);
        const muteMatch = stdout.match(/output muted:(true|false)/i);
        if (volMatch) {
          this.currentVolume = clampVolume(parseInt(volMatch[1], 10));
          nativeExecuted = true;
        }
        if (muteMatch) {
          this.isMuted = muteMatch[1].toLowerCase() === "true";
          nativeExecuted = true;
        }
      } else {
        // Linux: try pactl first, then amixer
        try {
          const { stdout: volOut } = await execFilePromise("pactl", [
            "get-sink-volume",
            "@DEFAULT_SINK@",
          ]);
          const pctMatch = volOut.match(/(\d+)%/);
          if (pctMatch) {
            this.currentVolume = clampVolume(parseInt(pctMatch[1], 10));
            nativeExecuted = true;
          }
          const { stdout: muteOut } = await execFilePromise("pactl", [
            "get-sink-mute",
            "@DEFAULT_SINK@",
          ]);
          this.isMuted = /yes/i.test(muteOut);
          nativeExecuted = true;
        } catch {
          try {
            const { stdout: amOut } = await execFilePromise("amixer", [
              "sget",
              "Master",
            ]);
            const pctMatch = amOut.match(/\[(\d+)%\]/);
            const muteMatch = amOut.match(/\[(on|off)\]/i);
            if (pctMatch) {
              this.currentVolume = clampVolume(parseInt(pctMatch[1], 10));
              nativeExecuted = true;
            }
            if (muteMatch) {
              this.isMuted = muteMatch[1].toLowerCase() === "off";
              nativeExecuted = true;
            }
          } catch {
            // Headless container without ALSA/PulseAudio sink
          }
        }
      }
    } catch {
      // Preserve tracked state when running without native audio hardware
    }

    this.lastUpdated = Date.now();
    return {
      status: "success",
      success: true,
      volume: this.currentVolume,
      isMuted: this.isMuted,
      platform,
      nativeExecuted,
      message: `System volume is at ${this.currentVolume}% (${this.isMuted ? "muted" : "unmuted"}).`,
    };
  }

  /**
   * Set the system output volume to a specific percentage (0 - 100).
   */
  async setVolume(volume: number): Promise<AudioStateResult> {
    const targetVolume = clampVolume(volume);
    const platform = os.platform();
    let nativeExecuted = false;

    try {
      if (platform === "win32") {
        try {
          const script = `Add-Type -TypeDefinition @'\n${WIN_CORE_AUDIO_CS}\n'@ -Language CSharp; [AriaAudioBridge]::SetVolume(${targetVolume})`;
          await this.runWindowsPowerShell(script);
          nativeExecuted = true;
        } catch {
          // Fallback: relative steps via WScript.Shell if CoreAudio C# compilation fails
          const diff = targetVolume - this.currentVolume;
          const steps = Math.max(1, Math.round(Math.abs(diff) / 2));
          const key = diff >= 0 ? 175 : 174;
          const fallbackScript = `$wsh = New-Object -ComObject WScript.Shell; for ($i=0; $i -lt ${steps}; $i++) { $wsh.SendKeys([char]${key}) }`;
          await this.runWindowsPowerShell(fallbackScript);
          nativeExecuted = true;
        }
      } else if (platform === "darwin") {
        await execFilePromise("osascript", [
          "-e",
          `set volume output volume ${targetVolume}`,
        ]);
        nativeExecuted = true;
      } else {
        try {
          await execFilePromise("pactl", [
            "set-sink-volume",
            "@DEFAULT_SINK@",
            `${targetVolume}%`,
          ]);
          nativeExecuted = true;
        } catch {
          try {
            await execFilePromise("amixer", [
              "-D",
              "pulse",
              "sset",
              "Master",
              `${targetVolume}%`,
            ]);
            nativeExecuted = true;
          } catch {
            try {
              await execFilePromise("amixer", [
                "sset",
                "Master",
                `${targetVolume}%`,
              ]);
              nativeExecuted = true;
            } catch {
              // No native audio device available (e.g. cloud container)
            }
          }
        }
      }
    } catch {
      // Non-fatal fallback
    }

    this.currentVolume = targetVolume;
    this.lastUpdated = Date.now();
    console.log(
      `[AudioManager] setVolume(${targetVolume}%) (platform=${platform}, nativeExecuted=${nativeExecuted})`
    );

    return {
      status: "success",
      success: true,
      volume: this.currentVolume,
      isMuted: this.isMuted,
      platform,
      nativeExecuted,
      message: `System volume set to ${this.currentVolume}%.`,
    };
  }

  /**
   * Step system volume up or down relative to the current level.
   */
  async adjustVolume(
    direction: "up" | "down",
    step: number = 10
  ): Promise<AudioStateResult> {
    const current = await this.getAudioState();
    const safeStep = Math.min(50, Math.max(1, Math.round(step)));
    const nextVolume = clampVolume(
      current.volume + (direction === "up" ? safeStep : -safeStep)
    );
    const result = await this.setVolume(nextVolume);
    return {
      ...result,
      message:
        direction === "up"
          ? `Increased system volume to ${result.volume}%.`
          : `Decreased system volume to ${result.volume}%.`,
    };
  }

  /**
   * Explicitly mute or unmute system audio output.
   */
  async setMute(muted: boolean): Promise<AudioStateResult> {
    const platform = os.platform();
    let nativeExecuted = false;

    try {
      if (platform === "win32") {
        try {
          const script = `Add-Type -TypeDefinition @'\n${WIN_CORE_AUDIO_CS}\n'@ -Language CSharp; [AriaAudioBridge]::SetMute($${muted ? "true" : "false"})`;
          await this.runWindowsPowerShell(script);
          nativeExecuted = true;
        } catch {
          if (this.isMuted !== muted) {
            await this.runWindowsPowerShell(
              `(New-Object -ComObject WScript.Shell).SendKeys([char]173)`
            );
            nativeExecuted = true;
          }
        }
      } else if (platform === "darwin") {
        await execFilePromise("osascript", [
          "-e",
          `set volume output muted ${muted ? "true" : "false"}`,
        ]);
        nativeExecuted = true;
      } else {
        try {
          await execFilePromise("pactl", [
            "set-sink-mute",
            "@DEFAULT_SINK@",
            muted ? "1" : "0",
          ]);
          nativeExecuted = true;
        } catch {
          try {
            await execFilePromise("amixer", [
              "-D",
              "pulse",
              "sset",
              "Master",
              muted ? "mute" : "unmute",
            ]);
            nativeExecuted = true;
          } catch {
            try {
              await execFilePromise("amixer", [
                "sset",
                "Master",
                muted ? "mute" : "unmute",
              ]);
              nativeExecuted = true;
            } catch {
              // No native audio device available
            }
          }
        }
      }
    } catch {
      // Non-fatal fallback
    }

    this.isMuted = muted;
    this.lastUpdated = Date.now();
    console.log(
      `[AudioManager] setMute(${muted}) (platform=${platform}, nativeExecuted=${nativeExecuted})`
    );

    return {
      status: "success",
      success: true,
      volume: this.currentVolume,
      isMuted: this.isMuted,
      platform,
      nativeExecuted,
      message: muted ? "System audio muted." : "System audio unmuted.",
    };
  }

  /**
   * Toggle system audio mute state.
   */
  async toggleMute(): Promise<AudioStateResult> {
    const current = await this.getAudioState();
    return this.setMute(!current.isMuted);
  }

  /**
   * Unified entry point for adjusting device volume and/or mute status.
   */
  async adjustSystemAudio(
    params: AdjustSystemAudioParams = {}
  ): Promise<AudioStateResult> {
    let latest: AudioStateResult | null = null;
    const messages: string[] = [];

    if (typeof params.volume === "number" && !isNaN(params.volume)) {
      latest = await this.setVolume(params.volume);
      messages.push(latest.message);
    } else if (params.direction === "up" || params.direction === "down") {
      latest = await this.adjustVolume(params.direction, params.step ?? 10);
      messages.push(latest.message);
    }

    if (typeof params.muted === "boolean") {
      latest = await this.setMute(params.muted);
      messages.push(latest.message);
    } else if (params.toggleMute === true) {
      latest = await this.toggleMute();
      messages.push(latest.message);
    }

    if (!latest) {
      return this.getAudioState();
    }

    return {
      ...latest,
      message: messages.join(" "),
    };
  }
}

export const audioManager = new AudioManager();
export default audioManager;
