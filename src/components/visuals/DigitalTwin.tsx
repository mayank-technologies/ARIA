import React, { useEffect, useState } from "react";
import { X, Cpu, HardDrive, Brain, Zap, RefreshCw } from "lucide-react";
import { useMiraStore } from "../../store/useMiraStore";

export default function DigitalTwin({ onClose }: { onClose: () => void }) {
  const { workflows, skills, memories, reminders, personas, activePersonaId } = useMiraStore();
  const [vitals, setVitals] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const loadVitals = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/system/vitals");
      if (res.ok) setVitals(await res.json());
    } catch {}
    setLoading(false);
  };

  useEffect(() => {
    loadVitals();
  }, []);

  const activePersona = personas.find((p) => p.id === activePersonaId);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-[#080a15] border border-white/15 rounded-3xl p-6 text-white shadow-2xl space-y-5 max-h-[88vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-5 h-5 text-emerald-400" />
            <div>
              <h3 className="text-sm font-mono uppercase tracking-wider text-emerald-200 font-bold">
                Digital Twin — Live Machine & Assistant State
              </h3>
              <p className="text-[11px] text-zinc-400">Synced directly to real host telemetry & persisted stores</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={loadVitals} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 cursor-pointer" title="Refresh Vitals">
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button onClick={onClose} className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-zinc-300 hover:text-white cursor-pointer" aria-label="Close Digital Twin">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          {/* Hardware Twin Node */}
          <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5">
            <div className="flex items-center gap-2 text-indigo-300 font-mono uppercase text-[11px]">
              <HardDrive className="w-4 h-4" /> Hardware Layer
            </div>
            {vitals ? (
              <div className="space-y-1.5 text-zinc-300">
                <div>Host: <span className="font-mono text-white">{vitals.power?.system?.hostname}</span> ({vitals.platform})</div>
                <div>CPU: <span className="font-mono text-white">{vitals.power?.system?.cpuModel}</span> ({vitals.power?.system?.cpuLoadPercent}% load)</div>
                <div>Memory: <span className="font-mono text-white">{vitals.power?.system?.usedMemPercent}%</span> used</div>
                <div>GPU: <span className="font-mono text-white">{vitals.gpu?.supported ? vitals.gpu.name : vitals.gpu?.reason}</span></div>
                <div>Thermal: <span className="font-mono text-white">{vitals.thermal?.supported ? `${vitals.thermal.cpuTempC}°C` : vitals.thermal?.reason}</span></div>
              </div>
            ) : (
              <div className="text-zinc-500 font-mono">Loading host telemetry...</div>
            )}
          </div>

          {/* Cognitive Twin Node */}
          <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5">
            <div className="flex items-center gap-2 text-violet-300 font-mono uppercase text-[11px]">
              <Brain className="w-4 h-4" /> Intelligence Layer
            </div>
            <div className="space-y-1.5 text-zinc-300">
              <div>Active Persona: <span className="font-mono text-white">{activePersona?.name || "ARIA Companion"}</span></div>
              <div>Stored Memories: <span className="font-mono text-white">{memories.length}</span></div>
              <div>Active Reminders: <span className="font-mono text-white">{reminders.filter((r) => !r.completed).length}</span></div>
              <div>Dynamic Skills: <span className="font-mono text-white">{skills.filter((s) => s.enabled).length} enabled</span></div>
              <div>Workflows Tracked: <span className="font-mono text-white">{workflows.length}</span></div>
            </div>
          </div>
        </div>

        {/* Storage Topology */}
        {vitals?.storage?.length > 0 && (
          <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/10 space-y-2">
            <div className="flex items-center gap-2 text-sky-300 font-mono uppercase text-[11px]">
              <Zap className="w-3.5 h-3.5" /> Mounted Volumes
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {vitals.storage.map((d: any) => (
                <div key={d.mount} className="p-2.5 rounded-xl bg-black/30 border border-white/5 text-[11px] font-mono">
                  <div className="flex justify-between text-zinc-200">
                    <span>{d.mount}</span>
                    <span>{d.usedPercent}% used</span>
                  </div>
                  <div className="w-full h-1.5 bg-white/10 rounded-full mt-1.5 overflow-hidden">
                    <div className="h-full bg-sky-400" style={{ width: `${Math.min(100, d.usedPercent)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
