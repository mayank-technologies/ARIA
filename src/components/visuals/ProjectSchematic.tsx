import React, { useState } from "react";
import { X, ZoomIn, ZoomOut, RotateCcw, Cpu } from "lucide-react";

interface SchematicNode {
  id: string;
  label: string;
  sublabel: string;
  x: number;
  y: number;
  color: string;
  details: string;
}

const NODES: SchematicNode[] = [
  { id: "voice", label: "Voice & Audio Core", sublabel: "AudioStreamer + Adaptive VAD + Barge-In", x: 90, y: 180, color: "#818cf8", details: "Captures PCM/mic stream, calibrates ambient noise floor continuously, and triggers immediate speech interruption." },
  { id: "gateway", label: "ARIA Core Gateway", sublabel: "Express + WebSocket Live Bridge", x: 350, y: 180, color: "#c084fc", details: "Routes Gemini Live sessions, tool declarations, persona instructions, and live event broadcasts." },
  { id: "pilot", label: "Desktop Pilot", sublabel: "Windows & macOS Native Automation", x: 610, y: 70, color: "#34d399", details: "Lists/switches windows, automates apps, writes to Notepad/TextEdit, and enforces confirmation gates." },
  { id: "agent", label: "PC Workspace Agent", sublabel: "Path-Confined Files & Dev Scripts", x: 610, y: 180, color: "#38bdf8", details: "Inspects workspaces, blocks path/symlink escapes, reads/writes authorized code, and runs allowlisted npm scripts." },
  { id: "prod", label: "Productivity & Workflows", sublabel: "Research, PDF/PPTX/DOCX, Skills", x: 610, y: 290, color: "#f472b6", details: "Executes cancellable non-blocking workflows producing real binary PDF, PowerPoint, and Word artifacts." },
];

const EDGES: [string, string][] = [
  ["voice", "gateway"],
  ["gateway", "pilot"],
  ["gateway", "agent"],
  ["gateway", "prod"],
];

export default function ProjectSchematic({ onClose }: { onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [selected, setSelected] = useState<SchematicNode>(NODES[1]);
  const [dragging, setDragging] = useState<{ x: number; y: number } | null>(null);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-[#090b16] border border-white/15 rounded-3xl overflow-hidden shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-indigo-400" />
            <span className="text-xs font-mono uppercase tracking-wider text-indigo-200 font-semibold">
              Project Schematic — Interactive Architecture Blueprint
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button onClick={() => setZoom((z) => Math.min(1.8, z + 0.15))} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 cursor-pointer" title="Zoom In">
              <ZoomIn className="w-4 h-4" />
            </button>
            <button onClick={() => setZoom((z) => Math.max(0.6, z - 0.15))} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 cursor-pointer" title="Zoom Out">
              <ZoomOut className="w-4 h-4" />
            </button>
            <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 cursor-pointer" title="Reset View">
              <RotateCcw className="w-4 h-4" />
            </button>
            <button onClick={onClose} className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-zinc-300 hover:text-white cursor-pointer ml-2" aria-label="Close Schematic">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div
          className="relative h-[380px] w-full overflow-hidden bg-[radial-gradient(circle_at_center,rgba(99,102,241,0.08)_0%,transparent_70%)] cursor-grab active:cursor-grabbing"
          onPointerDown={(e) => setDragging({ x: e.clientX - pan.x, y: e.clientY - pan.y })}
          onPointerMove={(e) => {
            if (!dragging) return;
            setPan({ x: e.clientX - dragging.x, y: e.clientY - dragging.y });
          }}
          onPointerUp={() => setDragging(null)}
          onPointerLeave={() => setDragging(null)}
        >
          <svg
            viewBox="0 0 860 380"
            className="w-full h-full select-none"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: "center" }}
          >
            <defs>
              <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
                <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
              </pattern>
            </defs>
            <rect width="860" height="380" fill="url(#grid)" />

            {EDGES.map(([fromId, toId]) => {
              const a = NODES.find((n) => n.id === fromId)!;
              const b = NODES.find((n) => n.id === toId)!;
              return (
                <path
                  key={`${fromId}-${toId}`}
                  d={`M ${a.x + 170} ${a.y + 34} C ${a.x + 220} ${a.y + 34}, ${b.x - 50} ${b.y + 34}, ${b.x} ${b.y + 34}`}
                  fill="none"
                  stroke="rgba(129,140,248,0.45)"
                  strokeWidth="2.2"
                  strokeDasharray="6 4"
                />
              );
            })}

            {NODES.map((node) => {
              const active = selected.id === node.id;
              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected(node);
                  }}
                  className="cursor-pointer"
                >
                  <rect
                    width="180"
                    height="68"
                    rx="14"
                    fill={active ? "rgba(99,102,241,0.22)" : "rgba(15,23,42,0.9)"}
                    stroke={active ? "#a5b4fc" : node.color}
                    strokeWidth={active ? 2.2 : 1.3}
                  />
                  <text x="14" y="27" fill="#f8fafc" fontSize="12" fontWeight="bold" fontFamily="monospace">
                    {node.label}
                  </text>
                  <text x="14" y="47" fill="#94a3b8" fontSize="9.5" fontFamily="sans-serif">
                    {node.sublabel.slice(0, 31)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="px-5 py-3.5 bg-white/[0.03] border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div>
            <span className="font-mono text-indigo-300 font-semibold">{selected.label}: </span>
            <span className="text-zinc-300">{selected.details}</span>
          </div>
          <span className="font-mono text-[10px] text-zinc-500 shrink-0">Drag canvas to pan · Click node to inspect</span>
        </div>
      </div>
    </div>
  );
}
