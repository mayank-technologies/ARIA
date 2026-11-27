import React from "react";
import { X, Crosshair, Mic, Activity, Cpu, Workflow } from "lucide-react";
import { useMiraStore } from "../../store/useMiraStore";

export default function ProjectEDITH({ onClose }: { onClose: () => void }) {
  const {
    status,
    inputVolume,
    noiseFloor,
    voiceActivity,
    bargeInCount,
    continuousConversation,
    powerStatus,
    toolCalls,
    workflows,
    personas,
    activePersonaId,
    skills,
  } = useMiraStore();

  const activePersona = personas.find((p) => p.id === activePersonaId);
  const runningWorkflows = workflows.filter((w) => w.status === "running" || w.status === "queued");

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-[#070913] border border-indigo-400/25 rounded-3xl p-6 text-white shadow-[0_0_50px_rgba(99,102,241,0.2)] space-y-5">
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2.5">
            <Crosshair className="w-5 h-5 text-indigo-400" />
            <div>
              <h3 className="text-sm font-mono uppercase tracking-widest text-indigo-200 font-bold">
                Project E.D.I.T.H. — Live HUD Scanner
              </h3>
              <p className="text-[11px] text-zinc-400">Real-time acoustic, execution & system diagnostics</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-zinc-300 hover:text-white cursor-pointer"
            aria-label="Close Project EDITH"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
          {/* Reticle Ring synced to live inputVolume & status */}
          <div className="flex flex-col items-center justify-center p-4 rounded-2xl bg-white/[0.02] border border-white/10">
            <div className="relative w-36 h-36 rounded-full border border-indigo-400/30 flex items-center justify-center">
              <div
                className="absolute inset-2 rounded-full border border-dashed border-sky-400/50 transition-transform duration-150"
                style={{ transform: `scale(${1 + Math.min(0.2, inputVolume * 0.6)})` }}
              />
              <div className="text-center">
                <div className="text-xs font-mono uppercase text-indigo-300">{status}</div>
                <div className="text-xl font-mono font-bold text-white mt-0.5">
                  {Math.round(inputVolume * 100)}%
                </div>
                <div className="text-[10px] font-mono text-zinc-400">
                  {voiceActivity ? "SPEECH ACTIVE" : "AMBIENT IDLE"}
                </div>
              </div>
            </div>
          </div>

          {/* Acoustic & Voice Metrics */}
          <div className="md:col-span-2 grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-1">
              <span className="text-[10px] font-mono text-zinc-400 uppercase flex items-center gap-1">
                <Mic className="w-3 h-3 text-indigo-400" /> Noise Floor & Mode
              </span>
              <div className="font-mono text-sm text-indigo-200">{(noiseFloor * 100).toFixed(2)}% RMS</div>
              <div className="text-[11px] text-zinc-400">
                Continuous Conv: {continuousConversation ? "Active" : "Wake Word"} | Barge-Ins: {bargeInCount}
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-1">
              <span className="text-[10px] font-mono text-zinc-400 uppercase flex items-center gap-1">
                <Cpu className="w-3 h-3 text-emerald-400" /> Host Telemetry
              </span>
              <div className="font-mono text-sm text-emerald-200">
                {powerStatus ? `CPU ${powerStatus.system.cpuLoadPercent}% · RAM ${powerStatus.system.usedMemPercent}%` : "Polling OS..."}
              </div>
              <div className="text-[11px] text-zinc-400">
                {powerStatus ? `${powerStatus.batteryPercent}% (${powerStatus.powerMode})` : "System standby"}
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-1">
              <span className="text-[10px] font-mono text-zinc-400 uppercase flex items-center gap-1">
                <Activity className="w-3 h-3 text-fuchsia-400" /> Persona & Skills
              </span>
              <div className="font-mono text-sm text-fuchsia-200 truncate">
                {activePersona?.name || "ARIA Companion"}
              </div>
              <div className="text-[11px] text-zinc-400">
                {skills.filter((s) => s.enabled).length} enabled skills · {toolCalls.length} recent tool calls
              </div>
            </div>

            <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-1">
              <span className="text-[10px] font-mono text-zinc-400 uppercase flex items-center gap-1">
                <Workflow className="w-3 h-3 text-sky-400" /> Active Workflows
              </span>
              <div className="font-mono text-sm text-sky-200">
                {runningWorkflows.length} running / {workflows.length} total
              </div>
              <div className="text-[11px] text-zinc-400 truncate">
                {runningWorkflows[0]?.title || "Queue clear"}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
