/**
 * ARIA Advanced Memory Manager
 *
 * Structured long-term memory with categorization, relevance retrieval,
 * superseding of outdated facts, user controls, and opt-in auto-extraction.
 */

import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export type MemoryCategory =
  | "fact"
  | "preference"
  | "project"
  | "goal"
  | "habit"
  | "note";

export interface MemoryRecord {
  id: string;
  key: string;
  content: string;
  category: MemoryCategory;
  importance: number; // 1 - 5
  autoExtracted: boolean;
  superseded: boolean;
  supersededBy?: string;
  tags: string[];
  timestamp: number;
  updatedAt: number;
}

export interface MemorySettings {
  autoMemoryEnabled: boolean;
}

const VALID_CATEGORIES: ReadonlySet<MemoryCategory> = new Set([
  "fact",
  "preference",
  "project",
  "goal",
  "habit",
  "note",
]);

function getDataDir(): string {
  const dir = process.env.ARIA_USER_DATA_DIR || process.cwd();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getMemoriesFilePath(): string {
  return path.join(getDataDir(), "memories.json");
}

function getSettingsFilePath(): string {
  return path.join(getDataDir(), "aria-settings.json");
}

function normalizeRecord(raw: any): MemoryRecord {
  const category: MemoryCategory = VALID_CATEGORIES.has(raw?.category)
    ? raw.category
    : "fact";
  const ts = typeof raw?.timestamp === "number" ? raw.timestamp : Date.now();
  return {
    id: String(raw?.id || Math.random().toString(36).substring(2, 10)),
    key: String(raw?.key || "note").trim(),
    content: String(raw?.content || "").trim(),
    category,
    importance:
      typeof raw?.importance === "number"
        ? Math.min(5, Math.max(1, Math.round(raw.importance)))
        : 3,
    autoExtracted: Boolean(raw?.autoExtracted),
    superseded: Boolean(raw?.superseded),
    supersededBy: typeof raw?.supersededBy === "string" ? raw.supersededBy : undefined,
    tags: Array.isArray(raw?.tags)
      ? raw.tags.map((t: unknown) => String(t).trim()).filter(Boolean)
      : [],
    timestamp: ts,
    updatedAt: typeof raw?.updatedAt === "number" ? raw.updatedAt : ts,
  };
}

export function readMemories(): MemoryRecord[] {
  try {
    const file = getMemoriesFilePath();
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify([], null, 2), "utf8");
      return [];
    }
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.map(normalizeRecord).filter((m) => m.key && m.content);
  } catch (err) {
    console.error("[MemoryManager] Failed reading memories:", err);
    return [];
  }
}

export function writeMemories(memories: MemoryRecord[]): void {
  try {
    const file = getMemoriesFilePath();
    fs.writeFileSync(file, JSON.stringify(memories, null, 2), "utf8");
  } catch (err) {
    console.error("[MemoryManager] Failed writing memories:", err);
  }
}

function readSettingsFile(): Record<string, any> {
  try {
    const file = getSettingsFilePath();
    if (!fs.existsSync(file)) return { autoMemoryEnabled: true };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : { autoMemoryEnabled: true };
  } catch {
    return { autoMemoryEnabled: true };
  }
}

function writeSettingsFile(settings: Record<string, any>): void {
  try {
    const file = getSettingsFilePath();
    fs.writeFileSync(file, JSON.stringify(settings, null, 2), "utf8");
  } catch (err) {
    console.error("[MemoryManager] Failed writing settings:", err);
  }
}

export function getAutoMemoryEnabled(): boolean {
  const settings = readSettingsFile();
  return settings.autoMemoryEnabled !== false;
}

export function setAutoMemory(enabled: boolean): { autoMemoryEnabled: boolean; message: string } {
  const settings = readSettingsFile();
  settings.autoMemoryEnabled = Boolean(enabled);
  writeSettingsFile(settings);
  return {
    autoMemoryEnabled: settings.autoMemoryEnabled,
    message: settings.autoMemoryEnabled
      ? "Automatic memory detection is now enabled."
      : "Automatic memory detection is now paused.",
  };
}

export function rememberNote(params: {
  key: string;
  content: string;
  category?: MemoryCategory;
  importance?: number;
  tags?: string[];
  autoExtracted?: boolean;
}): { record: MemoryRecord; memories: MemoryRecord[]; updatedExisting: boolean } {
  const key = String(params.key || "").trim();
  const content = String(params.content || "").trim();
  if (!key || !content) {
    throw new Error("Both key and content are required to store a memory.");
  }

  const category: MemoryCategory =
    params.category && VALID_CATEGORIES.has(params.category)
      ? params.category
      : "fact";

  const memories = readMemories();
  const cleanKey = key.toLowerCase();
  const now = Date.now();

  const existingIdx = memories.findIndex(
    (m) => !m.superseded && m.key.toLowerCase() === cleanKey
  );

  let updatedExisting = false;
  let newRecord: MemoryRecord;

  if (existingIdx !== -1) {
    const prev = memories[existingIdx];
    // If content genuinely changed, archive prior version as superseded and keep fresh record
    if (prev.content.toLowerCase() !== content.toLowerCase()) {
      const nextId = Math.random().toString(36).substring(2, 10);
      memories[existingIdx] = {
        ...prev,
        superseded: true,
        supersededBy: nextId,
        updatedAt: now,
      };
      newRecord = {
        id: nextId,
        key,
        content,
        category,
        importance: params.importance ?? prev.importance ?? 3,
        autoExtracted: Boolean(params.autoExtracted),
        superseded: false,
        tags: params.tags || prev.tags || [],
        timestamp: now,
        updatedAt: now,
      };
      memories.push(newRecord);
      updatedExisting = true;
    } else {
      memories[existingIdx] = {
        ...prev,
        category,
        importance: params.importance ?? prev.importance,
        tags: params.tags?.length ? params.tags : prev.tags,
        updatedAt: now,
      };
      newRecord = memories[existingIdx];
      updatedExisting = true;
    }
  } else {
    newRecord = {
      id: Math.random().toString(36).substring(2, 10),
      key,
      content,
      category,
      importance:
        typeof params.importance === "number"
          ? Math.min(5, Math.max(1, Math.round(params.importance)))
          : 3,
      autoExtracted: Boolean(params.autoExtracted),
      superseded: false,
      tags: Array.isArray(params.tags) ? params.tags : [],
      timestamp: now,
      updatedAt: now,
    };
    memories.push(newRecord);
  }

  writeMemories(memories);
  return { record: newRecord, memories, updatedExisting };
}

export function recallNotes(params?: {
  query?: string;
  category?: MemoryCategory | "all";
  limit?: number;
  includeSuperseded?: boolean;
}): MemoryRecord[] {
  const all = readMemories();
  const includeSuperseded = Boolean(params?.includeSuperseded);
  const category = params?.category;
  const query = (params?.query || "").trim().toLowerCase();
  const limit = typeof params?.limit === "number" && params.limit > 0 ? params.limit : 25;

  let filtered = all.filter((m) => (includeSuperseded ? true : !m.superseded));

  if (category && category !== "all") {
    filtered = filtered.filter((m) => m.category === category);
  }

  if (!query) {
    return filtered
      .sort((a, b) => b.importance - a.importance || b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  const tokens = query
    .split(/[^a-z0-9_]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1);

  const scored = filtered
    .map((m) => {
      const hay = `${m.key} ${m.content} ${m.category} ${m.tags.join(" ")}`.toLowerCase();
      let score = 0;
      if (hay.includes(query)) score += 10;
      for (const tok of tokens) {
        if (m.key.toLowerCase().includes(tok)) score += 4;
        if (m.content.toLowerCase().includes(tok)) score += 3;
        if (m.tags.some((tag) => tag.toLowerCase().includes(tok))) score += 2;
      }
      score += m.importance * 0.5;
      return { record: m, score };
    })
    .filter((item) => (tokens.length > 0 ? item.score > mScoreFloor(tokens) : true))
    .sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt);

  return scored.slice(0, limit).map((s) => s.record);
}

function mScoreFloor(_tokens: string[]): number {
  return 2.5;
}

export function forgetNote(keyOrId: string): {
  deletedCount: number;
  memories: MemoryRecord[];
  message: string;
} {
  const target = String(keyOrId || "").trim().toLowerCase();
  if (!target) {
    throw new Error("A memory id or key is required to forget a note.");
  }
  const existing = readMemories();
  const remaining = existing.filter(
    (m) => m.id.toLowerCase() !== target && m.key.toLowerCase() !== target
  );
  const deletedCount = existing.length - remaining.length;
  writeMemories(remaining);
  return {
    deletedCount,
    memories: remaining,
    message:
      deletedCount > 0
        ? `Removed ${deletedCount} matching memory record(s) for "${keyOrId}".`
        : `No memory found matching "${keyOrId}".`,
  };
}

export function whatDoYouKnowAboutMe(): {
  totalActive: number;
  autoMemoryEnabled: boolean;
  byCategory: Record<MemoryCategory, MemoryRecord[]>;
  summary: string;
  memories: MemoryRecord[];
} {
  const active = readMemories().filter((m) => !m.superseded);
  const byCategory: Record<MemoryCategory, MemoryRecord[]> = {
    fact: [],
    preference: [],
    project: [],
    goal: [],
    habit: [],
    note: [],
  };
  for (const m of active) {
    byCategory[m.category].push(m);
  }

  const parts: string[] = [];
  (Object.keys(byCategory) as MemoryCategory[]).forEach((cat) => {
    const items = byCategory[cat];
    if (items.length > 0) {
      parts.push(
        `${cat.toUpperCase()} (${items.length}): ${items
          .map((i) => `${i.key} = ${i.content}`)
          .join("; ")}`
      );
    }
  });

  return {
    totalActive: active.length,
    autoMemoryEnabled: getAutoMemoryEnabled(),
    byCategory,
    summary:
      active.length > 0
        ? parts.join("\n")
        : "I do not have any saved personal memories or notes about you yet.",
    memories: active,
  };
}

export function forgetAboutMe(category?: MemoryCategory): {
  deletedCount: number;
  memories: MemoryRecord[];
  message: string;
} {
  const existing = readMemories();
  if (category && VALID_CATEGORIES.has(category)) {
    const remaining = existing.filter((m) => m.category !== category);
    const deletedCount = existing.length - remaining.length;
    writeMemories(remaining);
    return {
      deletedCount,
      memories: remaining,
      message: `Cleared ${deletedCount} ${category} memories.`,
    };
  }
  const deletedCount = existing.length;
  writeMemories([]);
  return {
    deletedCount,
    memories: [],
    message: `Cleared all ${deletedCount} stored memories about you.`,
  };
}

/**
 * Formats relevant memories for system prompt / live context injection
 */
export function formatRelevantMemoryContext(query?: string, maxItems: number = 12): string {
  const items = query
    ? recallNotes({ query, limit: maxItems })
    : recallNotes({ limit: maxItems });
  if (items.length === 0) {
    return "No memories stored yet.";
  }
  return items
    .map(
      (m) =>
        `- [${m.category.toUpperCase()} | ${m.key}]: ${m.content} (updated ${new Date(
          m.updatedAt
        ).toLocaleDateString()})`
    )
    .join("\n");
}

const MEMORY_EXTRACTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    memories: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          key: { type: Type.STRING },
          content: { type: Type.STRING },
          category: {
            type: Type.STRING,
            enum: ["fact", "preference", "project", "goal", "habit", "note"],
          },
          importance: { type: Type.INTEGER },
        },
        required: ["key", "content", "category", "importance"],
      },
    },
  },
  required: ["memories"],
};

/**
 * Automatically detect durable facts/preferences/goals/projects/habits from user turns
 * ONLY when autoMemoryEnabled is true.
 */
export async function autoExtractMemories(
  userText: string,
  apiKey?: string
): Promise<MemoryRecord[]> {
  if (!getAutoMemoryEnabled()) return [];
  const trimmed = String(userText || "").trim();
  if (trimmed.length < 14 || !apiKey) return [];

  // Skip obvious one-word or command-only queries
  if (/^(open|close|play|pause|stop|mute|unmute|lock|sleep|yes|no|cancel|ok)\b/i.test(trimmed) && trimmed.split(/\s+/).length < 6) {
    return [];
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    const existing = recallNotes({ limit: 15 })
      .map((m) => `${m.key}: ${m.content}`)
      .join("\n");

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Analyze this user utterance and extract ONLY genuinely useful, durable personal facts, preferences, active projects, goals, or habits worth remembering long-term. Do NOT store transient commands, greetings, or generic questions. If there are none, return an empty array.\n\nExisting memories:\n${existing || "(none)"}\n\nUser message:\n"${trimmed}"`,
      config: {
        responseMimeType: "application/json",
        responseSchema: MEMORY_EXTRACTION_SCHEMA,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    const parsed = JSON.parse(response.text || "{}") as {
      memories?: Array<{
        key: string;
        content: string;
        category: MemoryCategory;
        importance: number;
      }>;
    };
    const extracted = Array.isArray(parsed.memories) ? parsed.memories : [];
    const saved: MemoryRecord[] = [];
    for (const item of extracted.slice(0, 3)) {
      if (item.key && item.content) {
        const res = rememberNote({
          key: item.key,
          content: item.content,
          category: item.category,
          importance: item.importance,
          autoExtracted: true,
        });
        saved.push(res.record);
      }
    }
    return saved;
  } catch (err) {
    console.warn("[MemoryManager] Auto-extraction skipped:", err instanceof Error ? err.message : err);
    return [];
  }
}
