import React, { useState, useEffect } from "react";
import {
  X,
  LayoutDashboard,
  TerminalSquare,
  FileSpreadsheet,
  Sparkles,
  Box,
  StopCircle,
  Play,
  Download,
  RefreshCw,
  FolderKanban,
  AlertTriangle,
  Check,
  Trash2,
  Plus,
  Send,
  Sun,
} from "lucide-react";
import { useMiraStore, VisualProjectId } from "../store/useMiraStore";
import { loadUserProfile } from "../lib/profileService";

type CenterTab = "overview" | "pilot" | "research" | "skills" | "visuals";

export default function CommandCenter() {
  const {
    showCommandCenter,
    setShowCommandCenter,
    workflows,
    setWorkflows,
    upsertWorkflow,
    reminders,
    personas,
    activePersonaId,
    setPersonasState,
    skills,
    setSkills,
    toolCalls,
    setActiveVisualProject,
    userLocation,
  } = useMiraStore();

  const [tab, setTab] = useState<CenterTab>("overview");
  const [feedback, setFeedback] = useState<string | null>(null);

  // Overview state
  const [briefing, setBriefing] = useState<any>(null);
  const [vitals, setVitals] = useState<any>(null);

  // Pilot & PC Agent state
  const [pilotCmd, setPilotCmd] = useState("");
  const [pilotPendingConfirm, setPilotPendingConfirm] = useState<string | null>(null);
  const [openWindows, setOpenWindows] = useState<any[]>([]);
  const [projectFiles, setProjectFiles] = useState<string[]>([]);
  const [selectedFilePath, setSelectedFilePath] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [overwritePending, setOverwritePending] = useState(false);
  const [debugPrompt, setDebugPrompt] = useState("");
  const [debugResult, setDebugResult] = useState<any>(null);
  const [devScriptOutput, setDevScriptOutput] = useState<string | null>(null);

  // Research & Docs state
  const [researchTopic, setResearchTopic] = useState("");
  const [docFormat, setDocFormat] = useState<"research_to_pdf" | "research_to_pptx" | "research_to_docx">("research_to_pdf");
  const [provider, setProvider] = useState<"gemini" | "deepseek">("gemini");
  const [researchResult, setResearchResult] = useState<any>(null);
  const [exportsList, setExportsList] = useState<any[]>([]);

  // Skills & Personas creation state
  const [newPersonaName, setNewPersonaName] = useState("");
  const [newPersonaRole, setNewPersonaRole] = useState("");
  const [newPersonaInstruction, setNewPersonaInstruction] = useState("");
  const [newSkillName, setNewSkillName] = useState("");
  const [newSkillTrigger, setNewSkillTrigger] = useState("");
  const [newSkillType, setNewSkillType] = useState<"pilot_command" | "web_research" | "create_pdf" | "create_reminder">("pilot_command");
  const [newSkillInput, setNewSkillInput] = useState("");

  const showToast = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 4000);
  };

  const refreshCenterData = async () => {
    try {
      const profile = await loadUserProfile().catch(() => null);
      const bParams = new URLSearchParams();
      if (profile?.name) bParams.set("userName", profile.name);
      if (userLocation?.city) bParams.set("location", userLocation.city);

      const [wfRes, vitRes, briefRes, expRes, perRes, sklRes] = await Promise.all([
        fetch("/api/workflows"),
        fetch("/api/system/vitals"),
        fetch(`/api/briefing?${bParams.toString()}`),
        fetch("/api/exports"),
        fetch("/api/personas"),
        fetch("/api/skills"),
      ]);
      if (wfRes.ok) setWorkflows(await wfRes.json());
      if (vitRes.ok) setVitals(await vitRes.json());
      if (briefRes.ok) setBriefing(await briefRes.json());
      if (expRes.ok) setExportsList(await expRes.json());
      if (perRes.ok) {
        const pData = await perRes.json();
        setPersonasState(pData.personas || [], pData.activePersonaId || "aria-companion");
      }
      if (sklRes.ok) setSkills(await sklRes.json());
    } catch {}
  };

  useEffect(() => {
    if (!showCommandCenter) return;
    refreshCenterData();
  }, [showCommandCenter]);

  if (!showCommandCenter) return null;

  // Handlers
  const handleCancelWorkflow = async (id: string) => {
    const res = await fetch(`/api/workflows/${id}/cancel`, { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      if (data.task) upsertWorkflow(data.task);
      showToast("Workflow cancelled.");
    }
  };

  const handleRunPilot = async (confirmed = false) => {
    const cmd = (pilotPendingConfirm && confirmed ? pilotPendingConfirm : pilotCmd).trim();
    if (!cmd) return;
    const res = await fetch("/api/pilot/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: cmd, confirmed }),
    });
    const data = await res.json();
    if (data.requiresConfirmation) {
      setPilotPendingConfirm(cmd);
      return;
    }
    setPilotPendingConfirm(null);
    if (!confirmed) setPilotCmd("");
    showToast(data.message || data.error || "Command processed.");
  };

  const handleLoadWindows = async () => {
    const res = await fetch("/api/pilot/windows");
    const data = await res.json();
    setOpenWindows(data.windows || []);
    if (!data.success && data.message) showToast(data.message);
  };

  const handleInspectWorkspace = async () => {
    const res = await fetch("/api/pc-agent/inspect");
    const data = await res.json();
    setProjectFiles(data.files || []);
    showToast(`Scanned ${data.files?.length || 0} workspace files.`);
  };

  const handleReadFile = async (relPath: string) => {
    setSelectedFilePath(relPath);
    setOverwritePending(false);
    const res = await fetch("/api/pc-agent/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: relPath }),
    });
    const data = await res.json();
    if (res.ok) setFileContent(data.content || "");
    else showToast(data.error || "Could not read file.");
  };

  const handleWriteFile = async (confirmed = false) => {
    if (!selectedFilePath.trim()) return;
    const res = await fetch("/api/pc-agent/write", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: selectedFilePath.trim(), content: fileContent, confirmed }),
    });
    const data = await res.json();
    if (res.status === 409 && data.requiresConfirmation) {
      setOverwritePending(true);
      return;
    }
    setOverwritePending(false);
    showToast(data.message || data.error || "File saved.");
  };

  const handleRunDevScript = async (script: "lint" | "typecheck" | "build" | "test") => {
    setDevScriptOutput(`Running npm run ${script}...`);
    const res = await fetch("/api/pc-agent/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ script }),
    });
    const data = await res.json();
    setDevScriptOutput(`${data.message}\n${(data.stdout || "").slice(0, 600)}${data.stderr ? `\nERR:\n${data.stderr.slice(0, 400)}` : ""}`);
  };

  const handleDebugAnalyze = async () => {
    if (!debugPrompt.trim()) return;
    const res = await fetch("/api/pc-agent/debug", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        errorOrGoal: debugPrompt,
        filePaths: selectedFilePath ? [selectedFilePath] : [],
        provider,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "Debug failed.");
      return;
    }
    setDebugResult(data);
  };

  const handleRunResearch = async () => {
    if (!researchTopic.trim()) return;
    const res = await fetch("/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: researchTopic.trim(), provider }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "Research failed.");
      return;
    }
    setResearchResult(data);
  };

  const handleStartDocWorkflow = async () => {
    if (!researchTopic.trim()) return;
    const res = await fetch("/api/workflows", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: docFormat, topicOrInput: researchTopic.trim(), provider }),
    });
    const data = await res.json();
    if (res.ok) {
      upsertWorkflow(data);
      showToast(`Started workflow: ${data.title}`);
      setTab("overview");
    } else {
      showToast(data.error || "Could not start workflow.");
    }
  };

  const handleSwitchPersona = async (id: string) => {
    const res = await fetch("/api/personas/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (res.ok) {
      const data = await res.json();
      setPersonasState(data.personas || [], data.activePersonaId);
      showToast(`Switched persona to ${data.activePersona?.name || id}`);
    }
  };

  const handleCreatePersona = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPersonaName.trim() || !newPersonaInstruction.trim()) return;
    const res = await fetch("/api/personas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newPersonaName.trim(),
        role: newPersonaRole.trim() || "Custom Assistant",
        tone: "Adaptive",
        systemInstruction: newPersonaInstruction.trim(),
      }),
    });
    if (res.ok) {
      setNewPersonaName("");
      setNewPersonaRole("");
      setNewPersonaInstruction("");
      refreshCenterData();
      showToast("Persona saved.");
    }
  };

  const handleCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSkillName.trim() || !newSkillInput.trim()) return;
    const permMap = {
      pilot_command: ["pilot"],
      web_research: ["research"],
      create_pdf: ["documents"],
      create_reminder: ["reminders"],
    };
    const res = await fetch("/api/skills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newSkillName.trim(),
        triggerPhrase: newSkillTrigger.trim() || newSkillName.trim().toLowerCase(),
        permissions: permMap[newSkillType],
        steps: [{ type: newSkillType, input: newSkillInput.trim() }],
      }),
    });
    if (res.ok) {
      setNewSkillName("");
      setNewSkillTrigger("");
      setNewSkillInput("");
      refreshCenterData();
      showToast("Dynamic skill registered.");
    }
  };

  const visualProjects: { id: VisualProjectId; title: string; desc: string }[] = [
    { id: "orbital", title: "Project Orbital", desc: "3D WebGL telemetry rings & satellite inspection" },
    { id: "sentinel_globe", title: "Sentinel Globe", desc: "3D geospatial relay globe & haversine routing" },
    { id: "schematic", title: "Project Schematic", desc: "Interactive pan/zoom SVG system architecture" },
    { id: "edith", title: "Project E.D.I.T.H.", desc: "HUD acoustic & runtime diagnostic reticle" },
    { id: "digital_twin", title: "Digital Twin", desc: "Live hardware & cognitive state topology" },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[86vh] bg-[#090a14]/95 border border-white/15 rounded-3xl shadow-[0_25px_70px_rgba(0,0,0,0.75)] text-white flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300">
              <LayoutDashboard className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-mono font-bold tracking-widest uppercase text-indigo-200">
                ARIA Command Center
              </h2>
              <p className="text-[11px] text-zinc-400">
                Workflows, Desktop Pilot, PC Agent, Research Exports, Skills & Visual Modules
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={refreshCenterData}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-300 cursor-pointer"
              title="Refresh Command Center"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              onClick={() => setShowCommandCenter(false)}
              className="p-2 rounded-xl bg-white/5 hover:bg-rose-500/20 border border-white/10 text-zinc-300 hover:text-white cursor-pointer"
              aria-label="Close Command Center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex gap-1.5 px-6 py-2.5 bg-white/[0.02] border-b border-white/10 overflow-x-auto text-xs font-mono">
          {[
            { id: "overview", label: "Overview", icon: Sun },
            { id: "pilot", label: "Pilot & PC Agent", icon: TerminalSquare },
            { id: "research", label: "Research & Exports", icon: FileSpreadsheet },
            { id: "skills", label: "Skills & Personas", icon: Sparkles },
            { id: "visuals", label: "Visual Projects", icon: Box },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as CenterTab)}
                className={`px-3 py-1.5 rounded-xl flex items-center gap-1.5 shrink-0 cursor-pointer transition-all border ${
                  tab === item.id
                    ? "bg-indigo-600 border-indigo-400/50 text-white shadow"
                    : "bg-white/[0.03] border-white/5 text-zinc-400 hover:text-white"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {feedback && (
          <div className="mx-6 mt-3 px-4 py-2 rounded-xl bg-indigo-500/20 border border-indigo-400/40 text-xs text-indigo-100">
            {feedback}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 custom-scrollbar">
          {tab === "overview" && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Morning Briefing */}
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                <h3 className="text-xs font-mono uppercase text-amber-300 font-bold">Live Morning Briefing</h3>
                {briefing ? (
                  <>
                    <div className="text-sm font-semibold">{briefing.greeting}</div>
                    <p className="text-xs text-zinc-300 leading-relaxed">{briefing.spokenSummary}</p>
                  </>
                ) : (
                  <p className="text-xs text-zinc-500">Loading briefing...</p>
                )}
              </div>

              {/* System Vitals Summary */}
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2 text-xs">
                <h3 className="text-xs font-mono uppercase text-sky-300 font-bold">System Telemetry</h3>
                {vitals ? (
                  <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                    <div className="p-2 rounded-xl bg-black/30">OS: {vitals.platform}</div>
                    <div className="p-2 rounded-xl bg-black/30">CPU: {vitals.power?.system?.cpuLoadPercent}%</div>
                    <div className="p-2 rounded-xl bg-black/30">RAM: {vitals.power?.system?.usedMemPercent}%</div>
                    <div className="p-2 rounded-xl bg-black/30">
                      GPU: {vitals.gpu?.supported ? vitals.gpu.name : "N/A"}
                    </div>
                  </div>
                ) : (
                  <div className="text-zinc-500">Polling vitals...</div>
                )}
              </div>

              {/* Running & Recent Workflows */}
              <div className="lg:col-span-2 p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
                <h3 className="text-xs font-mono uppercase text-indigo-300 font-bold">
                  Workflows & Automation Tasks ({workflows.length})
                </h3>
                {workflows.length === 0 ? (
                  <p className="text-xs text-zinc-500">No workflows launched yet. Start one from Research & Exports or Skills.</p>
                ) : (
                  <div className="space-y-2">
                    {workflows.slice(0, 6).map((wf) => (
                      <div key={wf.id} className="p-3 rounded-xl bg-black/30 border border-white/10 flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-xs font-semibold">
                            <span className="truncate">{wf.title}</span>
                            <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-200 font-mono text-[10px] uppercase">
                              {wf.status} · {wf.progress}%
                            </span>
                          </div>
                          {wf.error && <div className="text-[11px] text-rose-300 mt-1">{wf.error}</div>}
                          {wf.artifact && (
                            <a
                              href={wf.artifact.downloadUrl}
                              className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-300 hover:underline mt-1"
                            >
                              <Download className="w-3 h-3" /> Download {wf.artifact.filename}
                            </a>
                          )}
                        </div>
                        {(wf.status === "running" || wf.status === "queued") && (
                          <button
                            onClick={() => handleCancelWorkflow(wf.id)}
                            className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-rose-200 text-[11px] font-mono flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <StopCircle className="w-3.5 h-3.5" /> Cancel
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Reminders & AI Activity */}
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                <h3 className="text-xs font-mono uppercase text-violet-300 font-bold">
                  Active Reminders ({reminders.filter((r) => !r.completed).length})
                </h3>
                {reminders.filter((r) => !r.completed).length === 0 ? (
                  <p className="text-xs text-zinc-500">All reminders completed or none scheduled.</p>
                ) : (
                  <ul className="space-y-1 text-xs text-zinc-300">
                    {reminders.filter((r) => !r.completed).slice(0, 5).map((r) => (
                      <li key={r.id} className="flex justify-between">
                        <span>• {r.text}</span>
                        <span className="font-mono text-indigo-300 text-[10px]">{r.time || r.recurrence || "Active"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                <h3 className="text-xs font-mono uppercase text-emerald-300 font-bold">
                  Recent AI Activity ({toolCalls.length})
                </h3>
                {toolCalls.length === 0 ? (
                  <p className="text-xs text-zinc-500">No recent tool calls recorded in this session.</p>
                ) : (
                  <ul className="space-y-1 text-[11px] font-mono text-zinc-300">
                    {toolCalls.slice(0, 5).map((tc) => (
                      <li key={tc.id} className="flex justify-between">
                        <span className="truncate">{tc.name}</span>
                        <span className={tc.status === "failed" ? "text-rose-400" : "text-emerald-300"}>{tc.status}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {tab === "pilot" && (
            <div className="space-y-4">
              {/* Natural Language Desktop Pilot */}
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-mono uppercase text-indigo-300 font-bold">Desktop Pilot Command</h3>
                  <button
                    onClick={handleLoadWindows}
                    className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-mono cursor-pointer"
                  >
                    List Open Windows
                  </button>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={pilotCmd}
                    onChange={(e) => setPilotCmd(e.target.value)}
                    placeholder='e.g. "Open Calculator and calculate 250 multiplied by 45" or "Create a folder named ARIA Projects"'
                    className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-indigo-400"
                  />
                  <button
                    onClick={() => handleRunPilot(false)}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-mono font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" /> Execute
                  </button>
                </div>

                {pilotPendingConfirm && (
                  <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/30 flex items-center justify-between gap-3 text-xs">
                    <span className="flex items-center gap-2 text-rose-200">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                      Confirm potentially destructive Pilot command: "{pilotPendingConfirm}"?
                    </span>
                    <div className="flex gap-2 shrink-0">
                      <button
                        onClick={() => setPilotPendingConfirm(null)}
                        className="px-2.5 py-1 rounded-lg bg-white/10 text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={() => handleRunPilot(true)}
                        className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer"
                      >
                        Confirm Run
                      </button>
                    </div>
                  </div>
                )}

                {openWindows.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                    {openWindows.slice(0, 6).map((w, idx) => (
                      <div key={idx} className="p-2 rounded-xl bg-black/30 border border-white/10 flex items-center justify-between text-[11px]">
                        <span className="truncate font-mono">{w.appName}: {w.title}</span>
                        <button
                          onClick={async () => {
                            await fetch("/api/pilot/switch", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ target: w.appName }),
                            });
                            showToast(`Focus requested for ${w.appName}`);
                          }}
                          className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-200 font-mono text-[10px] cursor-pointer"
                        >
                          Focus
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Workspace PC Agent */}
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-mono uppercase text-sky-300 font-bold flex items-center gap-1.5">
                    <FolderKanban className="w-4 h-4" /> Path-Confined PC Workspace Agent
                  </h3>
                  <div className="flex flex-wrap gap-1.5 text-[11px] font-mono">
                    <button
                      onClick={handleInspectWorkspace}
                      className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-400/30 text-sky-200 cursor-pointer"
                    >
                      Inspect Project
                    </button>
                    {(["lint", "typecheck", "build"] as const).map((sc) => (
                      <button
                        key={sc}
                        onClick={() => handleRunDevScript(sc)}
                        className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 cursor-pointer"
                      >
                        npm run {sc}
                      </button>
                    ))}
                  </div>
                </div>

                {devScriptOutput && (
                  <pre className="p-3 rounded-xl bg-black/50 border border-white/10 text-[10px] font-mono text-emerald-200 whitespace-pre-wrap max-h-28 overflow-y-auto">
                    {devScriptOutput}
                  </pre>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="bg-black/30 border border-white/10 rounded-xl p-2 max-h-48 overflow-y-auto space-y-1">
                    {projectFiles.length === 0 ? (
                      <div className="text-[11px] text-zinc-500 p-2">Click Inspect Project to browse authorized workspace files.</div>
                    ) : (
                      projectFiles.slice(0, 60).map((f) => (
                        <button
                          key={f}
                          onClick={() => handleReadFile(f)}
                          className={`w-full text-left px-2 py-1 rounded text-[11px] font-mono truncate cursor-pointer ${
                            selectedFilePath === f ? "bg-indigo-600/40 text-white" : "text-zinc-300 hover:bg-white/5"
                          }`}
                        >
                          {f}
                        </button>
                      ))
                    )}
                  </div>

                  <div className="md:col-span-2 space-y-2">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={selectedFilePath}
                        onChange={(e) => setSelectedFilePath(e.target.value)}
                        placeholder="Relative file path (e.g. notes.md)"
                        className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-1.5 text-xs font-mono text-white outline-none"
                      />
                      <button
                        onClick={() => handleWriteFile(false)}
                        disabled={!selectedFilePath.trim()}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-mono font-bold cursor-pointer"
                      >
                        Save File
                      </button>
                    </div>

                    {overwritePending && (
                      <div className="p-2.5 rounded-xl bg-amber-950/60 border border-amber-400/40 flex items-center justify-between text-xs">
                        <span className="text-amber-200">File already exists. Confirm overwrite of {selectedFilePath}?</span>
                        <div className="flex gap-1.5">
                          <button onClick={() => setOverwritePending(false)} className="px-2 py-1 rounded bg-white/10 cursor-pointer">
                            Cancel
                          </button>
                          <button onClick={() => handleWriteFile(true)} className="px-2 py-1 rounded bg-amber-600 text-white font-bold cursor-pointer">
                            Confirm Overwrite
                          </button>
                        </div>
                      </div>
                    )}

                    <textarea
                      value={fileContent}
                      onChange={(e) => setFileContent(e.target.value)}
                      rows={6}
                      placeholder="File contents appear here..."
                      className="w-full bg-black/40 border border-white/10 rounded-xl p-2.5 text-[11px] font-mono text-zinc-200 outline-none"
                    />
                  </div>
                </div>

                {/* Debug Analyzer */}
                <div className="flex gap-2 pt-2 border-t border-white/5">
                  <input
                    type="text"
                    value={debugPrompt}
                    onChange={(e) => setDebugPrompt(e.target.value)}
                    placeholder="Describe bug/error to debug with Gemini or DeepSeek..."
                    className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
                  />
                  <button
                    onClick={handleDebugAnalyze}
                    className="px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-xs font-mono font-bold cursor-pointer"
                  >
                    Analyze Error
                  </button>
                </div>
                {debugResult && (
                  <div className="p-3 rounded-xl bg-violet-500/10 border border-violet-400/30 text-xs space-y-1">
                    <div className="font-mono text-[10px] uppercase text-violet-300">Provider: {debugResult.provider}</div>
                    <div className="font-semibold">{debugResult.summary}</div>
                    <div className="text-zinc-300">Root cause: {debugResult.rootCause}</div>
                    <div className="text-emerald-200">Suggested fix: {debugResult.suggestedFix}</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "research" && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
                <h3 className="text-xs font-mono uppercase text-indigo-300 font-bold">
                  Multi-Source Research & Document Synthesizer
                </h3>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={researchTopic}
                    onChange={(e) => setResearchTopic(e.target.value)}
                    placeholder="Topic (e.g. Quantum Computing Breakthroughs 2026)..."
                    className="flex-1 min-w-[220px] bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none"
                  />
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as "gemini" | "deepseek")}
                    className="bg-zinc-900 border border-white/10 rounded-xl px-2.5 py-2 text-xs font-mono text-indigo-200"
                  >
                    <option value="gemini">Gemini (Primary)</option>
                    <option value="deepseek">DeepSeek (Optional)</option>
                  </select>
                  <button
                    onClick={handleRunResearch}
                    className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-mono cursor-pointer"
                  >
                    Research Web
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={docFormat}
                    onChange={(e) => setDocFormat(e.target.value as any)}
                    className="bg-zinc-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs font-mono text-zinc-200"
                  >
                    <option value="research_to_pdf">Workflow: Research → Real PDF</option>
                    <option value="research_to_pptx">Workflow: Research → PowerPoint (.pptx)</option>
                    <option value="research_to_docx">Workflow: Research → Word (.docx)</option>
                  </select>
                  <button
                    onClick={handleStartDocWorkflow}
                    disabled={!researchTopic.trim()}
                    className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-mono font-bold cursor-pointer"
                  >
                    Launch Export Workflow
                  </button>
                </div>

                {researchResult && (
                  <div className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-2 text-xs">
                    <div className="font-semibold text-indigo-200">{researchResult.topic}</div>
                    <p className="text-zinc-300 leading-relaxed whitespace-pre-wrap">{researchResult.summary}</p>
                    {researchResult.citations?.length > 0 && (
                      <div className="text-[11px] font-mono text-sky-300 space-y-0.5">
                        {researchResult.citations.map((c: any, idx: number) => (
                          <div key={idx}>[{idx + 1}] {c.title} — {c.url}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                <h3 className="text-xs font-mono uppercase text-emerald-300 font-bold">
                  Generated Export Artifacts ({exportsList.length})
                </h3>
                {exportsList.length === 0 ? (
                  <p className="text-xs text-zinc-500">No PDF, PPTX, or DOCX exports created yet.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {exportsList.map((item) => (
                      <a
                        key={item.filename}
                        href={item.downloadUrl}
                        className="p-2.5 rounded-xl bg-black/30 border border-white/10 hover:border-emerald-400/40 flex items-center justify-between text-xs"
                      >
                        <span className="font-mono truncate">{item.filename}</span>
                        <Download className="w-4 h-4 text-emerald-400 shrink-0" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "skills" && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Personas */}
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
                <h3 className="text-xs font-mono uppercase text-fuchsia-300 font-bold">Runtime Personas</h3>
                <div className="space-y-2">
                  {personas.map((p) => (
                    <div
                      key={p.id}
                      className={`p-3 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                        p.id === activePersonaId
                          ? "bg-indigo-500/20 border-indigo-400/50"
                          : "bg-black/30 border-white/10"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-white">{p.name}</div>
                        <div className="text-[11px] text-zinc-400 truncate">{p.role}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => handleSwitchPersona(p.id)}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600/80 hover:bg-indigo-500 text-[10px] font-mono cursor-pointer flex items-center gap-1"
                        >
                          {p.id === activePersonaId && <Check className="w-3 h-3" />}
                          {p.id === activePersonaId ? "Active" : "Activate"}
                        </button>
                        {!p.isDefault && (
                          <button
                            onClick={async () => {
                              await fetch(`/api/personas/${p.id}`, { method: "DELETE" });
                              refreshCenterData();
                            }}
                            className="p-1 text-zinc-400 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleCreatePersona} className="space-y-2 pt-2 border-t border-white/10">
                  <div className="text-[10px] font-mono uppercase text-zinc-400">Create Custom Persona</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      placeholder="Name"
                      value={newPersonaName}
                      onChange={(e) => setNewPersonaName(e.target.value)}
                      className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    />
                    <input
                      type="text"
                      placeholder="Role"
                      value={newPersonaRole}
                      onChange={(e) => setNewPersonaRole(e.target.value)}
                      className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    />
                  </div>
                  <input
                    type="text"
                    placeholder="System instruction..."
                    value={newPersonaInstruction}
                    onChange={(e) => setNewPersonaInstruction(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                  />
                  <button type="submit" className="w-full py-1.5 rounded-xl bg-fuchsia-600 hover:bg-fuchsia-500 text-xs font-bold cursor-pointer">
                    Save Persona
                  </button>
                </form>
              </div>

              {/* Dynamic Skills */}
              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
                <h3 className="text-xs font-mono uppercase text-emerald-300 font-bold">Dynamic Skills</h3>
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {skills.map((sk) => (
                    <div key={sk.id} className="p-3 rounded-xl bg-black/30 border border-white/10 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">{sk.name}</div>
                        <div className="text-[10px] font-mono text-zinc-400">
                          Trigger: "{sk.triggerPhrase}" · Scope: {sk.permissions.join(", ")}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={async () => {
                            await fetch(`/api/skills/${sk.id}`, {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ enabled: !sk.enabled }),
                            });
                            refreshCenterData();
                          }}
                          className={`px-2 py-1 rounded text-[10px] font-mono cursor-pointer ${
                            sk.enabled ? "bg-emerald-500/20 text-emerald-300" : "bg-zinc-700 text-zinc-300"
                          }`}
                        >
                          {sk.enabled ? "ON" : "OFF"}
                        </button>
                        <button
                          onClick={async () => {
                            const res = await fetch(`/api/skills/${sk.id}/run`, { method: "POST" });
                            const wf = await res.json();
                            if (res.ok) {
                              upsertWorkflow(wf);
                              showToast(`Running skill: ${sk.name}`);
                            } else {
                              showToast(wf.error || "Skill failed.");
                            }
                          }}
                          disabled={!sk.enabled}
                          className="p-1.5 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
                          title="Run Skill"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                        <button
                          onClick={async () => {
                            await fetch(`/api/skills/${sk.id}`, { method: "DELETE" });
                            refreshCenterData();
                          }}
                          className="p-1 text-zinc-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleCreateSkill} className="space-y-2 pt-2 border-t border-white/10">
                  <div className="text-[10px] font-mono uppercase text-zinc-400">Register Declarative Skill</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      placeholder="Skill Name"
                      value={newSkillName}
                      onChange={(e) => setNewSkillName(e.target.value)}
                      className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    />
                    <input
                      type="text"
                      placeholder="Voice trigger phrase"
                      value={newSkillTrigger}
                      onChange={(e) => setNewSkillTrigger(e.target.value)}
                      className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    />
                  </div>
                  <div className="flex gap-2">
                    <select
                      value={newSkillType}
                      onChange={(e) => setNewSkillType(e.target.value as any)}
                      className="bg-zinc-900 border border-white/10 rounded-lg px-2 py-1.5 text-xs font-mono"
                    >
                      <option value="pilot_command">Pilot Command</option>
                      <option value="web_research">Web Research</option>
                      <option value="create_pdf">Create PDF</option>
                      <option value="create_reminder">Create Reminder</option>
                    </select>
                    <input
                      type="text"
                      placeholder="Step action input..."
                      value={newSkillInput}
                      onChange={(e) => setNewSkillInput(e.target.value)}
                      className="flex-1 bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    />
                  </div>
                  <button type="submit" className="w-full py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer">
                    <Plus className="w-3.5 h-3.5" /> Add Dynamic Skill
                  </button>
                </form>
              </div>
            </div>
          )}

          {tab === "visuals" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {visualProjects.map((proj) => (
                <button
                  key={proj.id}
                  onClick={() => {
                    setShowCommandCenter(false);
                    setActiveVisualProject(proj.id);
                  }}
                  className="p-4 rounded-2xl bg-white/[0.03] hover:bg-indigo-500/15 border border-white/10 hover:border-indigo-400/40 text-left transition-all cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-indigo-200">{proj.title}</span>
                    <Box className="w-4 h-4 text-indigo-400" />
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">{proj.desc}</p>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
