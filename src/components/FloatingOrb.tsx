import React, { useState, useRef } from "react";
import {
  Mic,
  MicOff,
  LayoutDashboard,
  X,
  Maximize2,
  Minimize2,
  Sun,
  SlidersHorizontal,
  StopCircle,
  Power,
} from "lucide-react";
import { useMiraStore } from "../store/useMiraStore";
import { liveSessionInstance } from "../lib/LiveSession";

export default function FloatingOrb() {
  const {
    showFloatingOrb,
    setShowFloatingOrb,
    setShowCommandCenter,
    setActiveApp,
    status,
    isMuted,
    setIsMuted,
    inputVolume,
    micCalibrating,
    voiceActivity,
    workflows,
    upsertWorkflow,
  } = useMiraStore();

  const [expanded, setExpanded] = useState(false);
  const [position, setPosition] = useState({ x: 24, y: 88 });
  const dragRef = useRef<{ offsetX: number; offsetY: number; moved: boolean } | null>(null);

  if (!showFloatingOrb) return null;

  const activeWorkflow = workflows.find((w) => w.status === "running" || w.status === "queued");

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      offsetX: e.clientX - position.x,
      offsetY: e.clientY - position.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const maxX = Math.max(12, window.innerWidth - (expanded ? 280 : 76));
    const maxY = Math.max(12, window.innerHeight - (expanded ? 240 : 76));
    const nextX = Math.min(maxX, Math.max(12, e.clientX - dragRef.current.offsetX));
    const nextY = Math.min(maxY, Math.max(12, e.clientY - dragRef.current.offsetY));
    dragRef.current.moved = true;
    setPosition({ x: nextX, y: nextY });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleCancelActiveWorkflow = async () => {
    if (!activeWorkflow) return;
    try {
      const res = await fetch(`/api/workflows/${activeWorkflow.id}/cancel`, { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        if (data.task) upsertWorkflow(data.task);
      }
    } catch {}
  };

  const stateBadge =
    micCalibrating
      ? "CALIBRATING"
      : status === "speaking"
      ? "SPEAKING"
      : status === "thinking"
      ? "THINKING"
      : status === "listening"
      ? voiceActivity
        ? "VOICE ACTIVE"
        : "LISTENING"
      : status.toUpperCase();

  const orbRingColor =
    status === "speaking"
      ? "from-rose-500 to-fuchsia-600 shadow-[0_0_24px_rgba(244,63,94,0.65)]"
      : status === "thinking"
      ? "from-fuchsia-500 to-violet-600 shadow-[0_0_24px_rgba(217,70,239,0.55)]"
      : status === "listening"
      ? voiceActivity
        ? "from-emerald-400 to-indigo-500 shadow-[0_0_26px_rgba(16,185,129,0.65)]"
        : "from-indigo-500 to-violet-600 shadow-[0_0_20px_rgba(99,102,241,0.5)]"
      : "from-zinc-700 to-zinc-800 shadow-lg";

  return (
    <div
      style={{ left: position.x, top: position.y }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className="fixed z-40 select-none touch-none"
    >
      {!expanded ? (
        <div className="relative group flex flex-col items-center gap-1.5 cursor-grab active:cursor-grabbing">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className={`w-14 h-14 rounded-full bg-gradient-to-br ${orbRingColor} border border-white/25 flex items-center justify-center text-white transition-transform hover:scale-105 cursor-pointer relative`}
            title={`ARIA Floating Orb (${stateBadge})`}
          >
            <div
              className="w-7 h-7 rounded-full border-2 border-white/60 transition-transform duration-100"
              style={{ transform: `scale(${1 + Math.min(0.35, inputVolume * 0.8)})` }}
            />
          </button>
          <span className="px-2 py-0.5 rounded-full bg-[#090a14]/90 border border-white/10 text-[9px] font-mono text-indigo-200 tracking-wider">
            {stateBadge}
          </span>
          <button
            type="button"
            onClick={() => setShowFloatingOrb(false)}
            className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-zinc-900 border border-white/20 text-zinc-400 hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
            title="Dismiss Floating Orb"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      ) : (
        <div className="w-64 bg-[#090a14]/95 border border-white/15 backdrop-blur-2xl rounded-3xl p-4 shadow-[0_20px_50px_rgba(0,0,0,0.65)] text-white space-y-3 cursor-grab active:cursor-grabbing">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className={`w-3.5 h-3.5 rounded-full bg-gradient-to-br ${orbRingColor}`} />
              <span className="text-[10px] font-mono font-bold tracking-widest text-indigo-200">
                {stateBadge}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="p-1 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
                title="Compact Orb"
              >
                <Minimize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowFloatingOrb(false)}
                className="p-1 rounded-lg hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 cursor-pointer"
                title="Dismiss Floating Orb"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono">
            <button
              type="button"
              onClick={() => {
                if (status === "disconnected" || status === "error") liveSessionInstance.connect();
                else liveSessionInstance.disconnect();
              }}
              className={`py-2 px-2 rounded-xl border flex items-center justify-center gap-1.5 cursor-pointer ${
                status === "disconnected"
                  ? "bg-indigo-600/80 border-indigo-400/40 text-white"
                  : "bg-white/5 border-white/10 text-rose-300"
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              <span>{status === "disconnected" ? "Connect" : "Stop"}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsMuted(!isMuted)}
              disabled={status === "disconnected"}
              className={`py-2 px-2 rounded-xl border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 ${
                isMuted
                  ? "bg-rose-500/20 border-rose-400/30 text-rose-200"
                  : "bg-white/5 border-white/10 text-indigo-200"
              }`}
            >
              {isMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              <span>{isMuted ? "Muted" : "Mic On"}</span>
            </button>

            <button
              type="button"
              onClick={() => liveSessionInstance.recalibrateMic()}
              disabled={status === "disconnected"}
              className="py-2 px-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
              <span>Calibrate</span>
            </button>

            <button
              type="button"
              onClick={() => setShowCommandCenter(true)}
              className="py-2 px-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/30 text-indigo-200 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <LayoutDashboard className="w-3.5 h-3.5" />
              <span>Center</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActiveApp("clock")}
            className="w-full py-1.5 px-2.5 rounded-xl bg-white/[0.04] hover:bg-white/10 border border-white/10 text-[11px] font-mono text-amber-200 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sun className="w-3.5 h-3.5 text-amber-400" />
            <span>Schedule & Briefing</span>
          </button>

          {activeWorkflow && (
            <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-400/25 flex items-center justify-between gap-2">
              <div className="truncate text-[10px] font-mono text-indigo-200">
                {activeWorkflow.title} ({activeWorkflow.progress}%)
              </div>
              <button
                type="button"
                onClick={handleCancelActiveWorkflow}
                className="p-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 cursor-pointer shrink-0"
                title="Cancel Workflow"
              >
                <StopCircle className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between text-[9px] font-mono text-zinc-500 pt-0.5">
            <span>Drag anywhere to reposition</span>
            <Maximize2 className="w-2.5 h-2.5" />
          </div>
        </div>
      )}
    </div>
  );
}
