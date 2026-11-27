import React, { useState, useEffect } from "react";
import { X, Trash, Plus, Brain, Sparkles, Tag, HelpCircle, ShieldAlert, Check } from "lucide-react";
import { useMiraStore, MemoryCategory } from "../../store/useMiraStore";

const MEMORY_CATEGORIES: MemoryCategory[] = ["fact", "preference", "project", "goal", "habit", "note"];

export default function MemoryWidget({ onClose }: { onClose: () => void }) {
  const { memories, setMemories, autoMemoryEnabled, setAutoMemoryEnabled } = useMiraStore();
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [newCategory, setNewCategory] = useState<MemoryCategory>("fact");
  const [selectedCategory, setSelectedCategory] = useState<MemoryCategory | "all">("all");
  const [isLoading, setIsLoading] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [aboutSummary, setAboutSummary] = useState<string | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [confirmForgetAll, setConfirmForgetAll] = useState(false);

  const fetchMemories = async () => {
    try {
      const [memRes, autoRes] = await Promise.all([
        fetch("/api/memories"),
        fetch("/api/memories/auto")
      ]);
      if (memRes.ok) {
        const data = await memRes.json();
        setMemories(data);
      }
      if (autoRes.ok) {
        const autoData = await autoRes.json();
        setAutoMemoryEnabled(Boolean(autoData.autoMemoryEnabled));
      }
    } catch (err) {
      console.error("Failed to load user memories from server:", err);
    }
  };

  useEffect(() => {
    fetchMemories();
  }, []);

  const handleToggleAutoMemory = async () => {
    const next = !autoMemoryEnabled;
    setAutoMemoryEnabled(next);
    try {
      const res = await fetch("/api/memories/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next })
      });
      if (res.ok) {
        const data = await res.json();
        setAutoMemoryEnabled(Boolean(data.autoMemoryEnabled));
      }
    } catch (err) {
      console.error("Failed toggling auto memory:", err);
    }
  };

  const handleLoadSummary = async () => {
    if (aboutSummary !== null) {
      setAboutSummary(null);
      return;
    }
    setLoadingSummary(true);
    try {
      const res = await fetch("/api/memories/summary");
      if (res.ok) {
        const data = await res.json();
        setAboutSummary(data.summary || "No personal memories stored yet.");
      }
    } catch (err) {
      console.error("Failed loading About Me summary:", err);
    } finally {
      setLoadingSummary(false);
    }
  };

  const handleForgetAll = async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/memories/forget-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed: true })
      });
      if (res.ok) {
        setMemories([]);
        setAboutSummary(null);
        setConfirmForgetAll(false);
      }
    } catch (err) {
      console.error("Failed clearing memories:", err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKey.trim() || !newValue.trim()) return;

    setIsLoading(true);
    try {
      const res = await fetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: newKey.trim(),
          content: newValue.trim(),
          category: newCategory
        })
      });
      if (res.ok) {
        setNewKey("");
        setNewValue("");
        await fetchMemories();
      }
    } catch (err) {
      console.error("Failed to save memory:", err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    try {
      const res = await fetch(`/api/memories/${id}`, {
        method: "DELETE"
      });
      if (res.ok) {
        fetchMemories();
      }
    } catch (err) {
      console.error("Failed to delete memory:", err);
    }
  };

  const filteredMemories = memories.filter((m) => {
    const matchesCat = selectedCategory === "all" || (m.category || "fact") === selectedCategory;
    const q = filterQuery.toLowerCase();
    const matchesQuery =
      !q ||
      m.key.toLowerCase().includes(q) ||
      m.content.toLowerCase().includes(q) ||
      (m.category || "").toLowerCase().includes(q);
    return matchesCat && matchesQuery;
  });

  return (
    <div 
      id="mira-memory-widget" 
      className="bg-white/[0.03] border border-white/[0.05] backdrop-blur-[20px] rounded-3xl p-5 w-84 md:w-96 shadow-[0_15px_40px_rgba(0,0,0,0.5)] relative text-white flex flex-col gap-3 max-h-[540px] overflow-hidden"
    >
      <button 
        onClick={onClose} 
        className="absolute top-4 right-4 text-zinc-400 hover:text-white transition-colors cursor-pointer"
        aria-label="Close Memory Vault"
      >
        <X className="w-5 h-5" />
      </button>

      {/* Header + Controls */}
      <div className="pr-8">
        <div className="flex items-center gap-2 text-indigo-300 font-mono tracking-wider mb-0.5 text-xs lowercase">
          <Brain className="w-4 h-4 text-indigo-400" />
          <span>aria.memory_vault</span>
        </div>
        <p className="text-[11px] text-indigo-100/40">structured profiling, auto-extraction & user privacy</p>
      </div>

      {/* Privacy & Auto-Memory Bar */}
      <div className="flex items-center justify-between gap-2 bg-white/[0.02] border border-white/5 rounded-xl px-3 py-2">
        <button
          onClick={handleToggleAutoMemory}
          className="flex items-center gap-2 text-[10px] font-mono cursor-pointer"
          title="Toggle automatic memory extraction from conversations"
        >
          <span className={`w-7 h-4 rounded-full transition-colors relative inline-flex items-center ${autoMemoryEnabled ? "bg-indigo-600" : "bg-zinc-700"}`}>
            <span className={`w-3 h-3 rounded-full bg-white transition-transform ${autoMemoryEnabled ? "translate-x-3.5" : "translate-x-0.5"}`} />
          </span>
          <span className={autoMemoryEnabled ? "text-indigo-200" : "text-zinc-400"}>
            Auto-Memory {autoMemoryEnabled ? "ON" : "OFF"}
          </span>
        </button>

        <div className="flex items-center gap-1.5">
          <button
            onClick={handleLoadSummary}
            disabled={loadingSummary}
            className={`px-2 py-1 rounded-lg text-[10px] font-mono flex items-center gap-1 transition-all cursor-pointer border ${
              aboutSummary !== null
                ? "bg-indigo-500/20 border-indigo-400/40 text-indigo-200"
                : "bg-white/5 border-white/10 text-zinc-300 hover:text-white"
            }`}
            title="What do you know about me?"
          >
            <HelpCircle className="w-3 h-3" />
            <span>Summary</span>
          </button>

          {memories.length > 0 && !confirmForgetAll && (
            <button
              onClick={() => setConfirmForgetAll(true)}
              className="px-2 py-1 rounded-lg text-[10px] font-mono bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 text-rose-300 transition-all cursor-pointer"
              title="Forget everything stored about me"
            >
              Forget All
            </button>
          )}
        </div>
      </div>

      {/* Two-step Forget All confirmation */}
      {confirmForgetAll && (
        <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/30 flex items-center justify-between gap-2 text-[11px]">
          <span className="flex items-center gap-1.5 text-rose-200">
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
            Erase all {memories.length} memories?
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => setConfirmForgetAll(false)}
              className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-zinc-200 text-[10px] font-mono cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={handleForgetAll}
              disabled={isLoading}
              className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-mono font-bold flex items-center gap-1 cursor-pointer"
            >
              <Check className="w-3 h-3" /> Confirm
            </button>
          </div>
        </div>
      )}

      {/* What do you know about me summary drawer */}
      {aboutSummary !== null && (
        <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-400/25 text-[11px] text-indigo-100 whitespace-pre-wrap max-h-28 overflow-y-auto leading-relaxed font-sans">
          {aboutSummary}
        </div>
      )}

      {/* Category Filter Chips + Search */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5 scrollbar-none">
          {(["all", ...MEMORY_CATEGORIES] as const).map((cat) => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-2 py-0.5 rounded-md text-[9px] font-mono uppercase tracking-wider shrink-0 transition-all cursor-pointer border ${
                selectedCategory === cat
                  ? "bg-indigo-500/25 border-indigo-400/50 text-indigo-200"
                  : "bg-white/[0.02] border-white/5 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {memories.length > 0 && (
          <input
            type="text"
            placeholder="Filter memories..."
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            className="bg-white/5 border border-white/5 rounded-xl px-3 py-1.5 text-xs text-white placeholder-white/30 focus:outline-none focus:border-indigo-500/40 w-full"
          />
        )}
      </div>

      {/* List section */}
      <div className="flex-1 overflow-y-auto pr-1 space-y-2.5 max-h-48 scrollbar-thin scrollbar-thumb-white/10">
        {filteredMemories.length === 0 ? (
          <div className="text-center py-6 text-white/30 text-xs flex flex-col items-center justify-center gap-2">
            <div className="p-3 bg-white/[0.02] border border-white/5 rounded-full text-zinc-500">
              <Sparkles className="w-5 h-5 text-indigo-300/40" />
            </div>
            <span>
              {filterQuery || selectedCategory !== "all"
                ? "No matching memories found." 
                : "ARIA's database is empty. Speak to ARIA or add a structured fact below."}
            </span>
          </div>
        ) : (
          filteredMemories.map((memory) => {
            const formattedDate = new Date(memory.updatedAt || memory.timestamp).toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric"
            });

            return (
              <div
                key={memory.id}
                className="group flex flex-col p-3 bg-white/[0.02] border border-white/5 rounded-xl hover:border-white/10 hover:bg-white/[0.04] transition-all relative"
              >
                <div className="flex justify-between items-start gap-2 mb-1.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 font-mono text-[9px] uppercase font-bold tracking-wide">
                      <Tag className="w-2.5 h-2.5" />
                      {memory.key}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-violet-500/10 border border-violet-400/20 text-violet-300 font-mono text-[8px] uppercase">
                      {memory.category || "fact"}
                    </span>
                    {memory.autoExtracted && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-400/20 text-emerald-300 font-mono text-[8px] uppercase">
                        auto
                      </span>
                    )}
                  </div>
                  
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[8px] text-white/30 font-mono">{formattedDate}</span>
                    <button
                      onClick={() => handleDeleteMemory(memory.id)}
                      className="text-white/40 hover:text-rose-400 opacity-60 group-hover:opacity-100 transition-all cursor-pointer p-0.5"
                      title="Forget memory"
                      aria-label="Delete Memory"
                    >
                      <Trash className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="text-xs text-white/85 leading-relaxed font-sans">{memory.content}</div>
              </div>
            );
          })
        )}
      </div>

      {/* Memory Add Form */}
      <form onSubmit={handleAddMemory} className="border-t border-white/5 pt-3 mt-auto flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <div className="text-[10px] text-indigo-300/70 font-mono tracking-wider uppercase">Explicitly Teach Fact</div>
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as MemoryCategory)}
            disabled={isLoading}
            className="bg-zinc-900 border border-white/10 rounded-lg px-2 py-0.5 text-[10px] font-mono text-indigo-200 focus:outline-none focus:border-indigo-500"
          >
            {MEMORY_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>{cat.toUpperCase()}</option>
            ))}
          </select>
        </div>
        
        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            placeholder="Key (e.g. favorite_food)"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            disabled={isLoading}
            className="bg-white/5 border border-white/10 rounded-xl px-2.5 py-1.5 text-xs text-zinc-100 placeholder-white/30 focus:outline-none focus:border-indigo-500"
          />
          <input
            type="text"
            placeholder="Detail (e.g. likes Spicy Ramen)"
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            disabled={isLoading}
            className="bg-white/5 border border-white/10 rounded-xl px-2.5 py-1.5 text-xs text-zinc-100 placeholder-white/30 focus:outline-none focus:border-indigo-500"
          />
        </div>
        
        <button
          type="submit"
          disabled={isLoading || !newKey.trim() || !newValue.trim()}
          className="bg-indigo-600 hover:bg-indigo-500 disabled:bg-white/5 disabled:text-white/20 text-white rounded-xl py-1.5 text-xs font-bold transition-all flex items-center justify-center gap-1.5 h-8 cursor-pointer shadow-[0_0_12px_rgba(99,102,241,0.2)]"
        >
          <Plus className="w-4 h-4" />
          <span>Teach ARIA memory</span>
        </button>
      </form>
    </div>
  );
}
