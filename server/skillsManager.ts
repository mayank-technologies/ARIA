/**
 * ARIA Dynamic Skills & Persona Manager
 *
 * Persists custom permission-scoped declarative skills (skills.json) and
 * configurable AI personas (personas.json) to ARIA_USER_DATA_DIR.
 */

import fs from "node:fs";
import path from "node:path";
import { runDesktopPilotCommand } from "./desktopPilot";
import { runApprovedDevWorkflow } from "./pcAgent";
import { runWebResearch, generatePdfReport } from "./productivityEngine";
import { createReminder } from "./reminderManager";

export type SkillPermissionScope =
  | "pilot"
  | "research"
  | "documents"
  | "reminders"
  | "dev_workflow";

export interface SkillStep {
  type: "pilot_command" | "web_research" | "create_pdf" | "create_reminder" | "dev_script";
  input: string;
}

export interface DynamicSkill {
  id: string;
  name: string;
  description: string;
  triggerPhrase: string;
  enabled: boolean;
  permissions: SkillPermissionScope[];
  steps: SkillStep[];
  createdAt: number;
  updatedAt: number;
}

export interface PersonaProfile {
  id: string;
  name: string;
  role: string;
  tone: string;
  systemInstruction: string;
  isDefault: boolean;
  updatedAt: number;
}

function getDataDir(): string {
  const dir = process.env.ARIA_USER_DATA_DIR || process.cwd();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getSkillsFile(): string {
  return path.join(getDataDir(), "skills.json");
}

function getPersonasFile(): string {
  return path.join(getDataDir(), "personas.json");
}

function getSettingsFile(): string {
  return path.join(getDataDir(), "aria-settings.json");
}

const DEFAULT_PERSONAS: PersonaProfile[] = [
  {
    id: "aria-companion",
    name: "ARIA Companion",
    role: "Warm Anime Heroine & OS Assistant",
    tone: "Gentle, warm, attentive, bilingual Hindi/Hinglish/English",
    systemInstruction:
      "You are ARIA, a gentle, warm, intelligent anime heroine AI companion and desktop assistant. Keep spoken turns concise, natural, and responsive.",
    isDefault: true,
    updatedAt: 0,
  },
  {
    id: "executive-pilot",
    name: "Executive Pilot",
    role: "Precision Productivity & Briefing Officer",
    tone: "Crisp, executive, action-first, concise summaries",
    systemInstruction:
      "You are ARIA operating in Executive Pilot mode. Prioritize brevity, structured action outcomes, morning briefings, and rapid desktop workflow execution.",
    isDefault: true,
    updatedAt: 0,
  },
  {
    id: "senior-engineer",
    name: "Senior Engineer",
    role: "Autonomous Systems & Code Architect",
    tone: "Direct, technical, diagnostic, security-conscious",
    systemInstruction:
      "You are ARIA operating in Senior Engineer mode. Focus on root-cause diagnostics, clean TypeScript/architecture advice, build/lint verification, and safe workspace automation.",
    isDefault: true,
    updatedAt: 0,
  },
  {
    id: "research-analyst",
    name: "Research Analyst",
    role: "Multi-Source Intelligence Synthesizer",
    tone: "Analytical, evidence-driven, citation-aware",
    systemInstruction:
      "You are ARIA operating in Research Analyst mode. Cross-reference sources, highlight citations clearly, and structure deliverables for PDF/PPTX/DOCX export.",
    isDefault: true,
    updatedAt: 0,
  },
];

const DEFAULT_SKILLS: DynamicSkill[] = [
  {
    id: "skill-workspace-setup",
    name: "ARIA Workspace Folder Setup",
    description: "Creates an ARIA Projects folder on the Desktop cleanly.",
    triggerPhrase: "setup workspace folder",
    enabled: true,
    permissions: ["pilot"],
    steps: [{ type: "pilot_command", input: "Create a folder named ARIA Projects" }],
    createdAt: 0,
    updatedAt: 0,
  },
];

export function listSkills(): DynamicSkill[] {
  try {
    const file = getSkillsFile();
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(DEFAULT_SKILLS, null, 2), "utf8");
      return DEFAULT_SKILLS;
    }
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : DEFAULT_SKILLS;
  } catch {
    return DEFAULT_SKILLS;
  }
}

function saveSkills(skills: DynamicSkill[]): void {
  fs.writeFileSync(getSkillsFile(), JSON.stringify(skills, null, 2), "utf8");
}

export function createOrUpdateSkill(input: {
  id?: string;
  name: string;
  description: string;
  triggerPhrase: string;
  enabled?: boolean;
  permissions: SkillPermissionScope[];
  steps: SkillStep[];
}): DynamicSkill {
  const skills = listSkills();
  const now = Date.now();
  const existingIdx = input.id ? skills.findIndex((s) => s.id === input.id) : -1;

  const validPerms: SkillPermissionScope[] = (input.permissions || []).filter((p) =>
    ["pilot", "research", "documents", "reminders", "dev_workflow"].includes(p)
  );
  const validSteps: SkillStep[] = (input.steps || []).filter(
    (st) =>
      st &&
      ["pilot_command", "web_research", "create_pdf", "create_reminder", "dev_script"].includes(st.type) &&
      typeof st.input === "string" &&
      st.input.trim().length > 0
  );

  if (!input.name?.trim() || validSteps.length === 0) {
    throw new Error("Skill name and at least one valid declarative step are required.");
  }

  const record: DynamicSkill = {
    id: existingIdx !== -1 ? skills[existingIdx].id : "skill-" + Math.random().toString(36).substring(2, 9),
    name: input.name.trim(),
    description: (input.description || "").trim(),
    triggerPhrase: (input.triggerPhrase || input.name).trim().toLowerCase(),
    enabled: input.enabled !== false,
    permissions: validPerms,
    steps: validSteps,
    createdAt: existingIdx !== -1 ? skills[existingIdx].createdAt : now,
    updatedAt: now,
  };

  if (existingIdx !== -1) {
    skills[existingIdx] = record;
  } else {
    skills.push(record);
  }
  saveSkills(skills);
  return record;
}

export function toggleSkillEnabled(id: string, enabled: boolean): DynamicSkill | null {
  const skills = listSkills();
  const idx = skills.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  skills[idx].enabled = Boolean(enabled);
  skills[idx].updatedAt = Date.now();
  saveSkills(skills);
  return skills[idx];
}

export function deleteSkill(id: string): boolean {
  const skills = listSkills();
  const filtered = skills.filter((s) => s.id !== id);
  if (filtered.length === skills.length) return false;
  saveSkills(filtered);
  return true;
}

const STEP_SCOPE_MAP: Record<SkillStep["type"], SkillPermissionScope> = {
  pilot_command: "pilot",
  web_research: "research",
  create_pdf: "documents",
  create_reminder: "reminders",
  dev_script: "dev_workflow",
};

export async function executeSkill(
  id: string,
  signal?: AbortSignal
): Promise<{ skill: DynamicSkill; stepResults: any[] }> {
  const skill = listSkills().find((s) => s.id === id);
  if (!skill) throw new Error(`Skill "${id}" not found.`);
  if (!skill.enabled) throw new Error(`Skill "${skill.name}" is currently disabled.`);

  const stepResults: any[] = [];
  for (const step of skill.steps) {
    if (signal?.aborted) throw new Error("Skill execution cancelled by user.");
    const requiredScope = STEP_SCOPE_MAP[step.type];
    if (!skill.permissions.includes(requiredScope)) {
      throw new Error(
        `Permission denied: skill "${skill.name}" lacks scope "${requiredScope}" for step "${step.type}".`
      );
    }

    if (step.type === "pilot_command") {
      stepResults.push(await runDesktopPilotCommand({ command: step.input }, signal));
    } else if (step.type === "web_research") {
      stepResults.push(await runWebResearch({ topic: step.input, signal }));
    } else if (step.type === "create_pdf") {
      const research = await runWebResearch({ topic: step.input, signal });
      stepResults.push(
        await generatePdfReport({
          title: step.input,
          subtitle: research.executiveSummary.slice(0, 140),
          sections: research.sections,
          citations: research.citations,
        })
      );
    } else if (step.type === "create_reminder") {
      stepResults.push(createReminder({ text: step.input, recurrence: "one_time" }));
    } else if (step.type === "dev_script") {
      stepResults.push(await runApprovedDevWorkflow(step.input, { signal }));
    }
  }
  return { skill, stepResults };
}

export function listPersonas(): { personas: PersonaProfile[]; activePersonaId: string } {
  let personas = DEFAULT_PERSONAS;
  try {
    const file = getPersonasFile();
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(DEFAULT_PERSONAS, null, 2), "utf8");
    } else {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(parsed) && parsed.length > 0) personas = parsed;
    }
  } catch {
    personas = DEFAULT_PERSONAS;
  }

  let activePersonaId = DEFAULT_PERSONAS[0].id;
  try {
    const sFile = getSettingsFile();
    if (fs.existsSync(sFile)) {
      const s = JSON.parse(fs.readFileSync(sFile, "utf8"));
      if (typeof s.activePersonaId === "string" && personas.some((p) => p.id === s.activePersonaId)) {
        activePersonaId = s.activePersonaId;
      }
    }
  } catch {
    // ignore
  }
  return { personas, activePersonaId };
}

export function upsertPersona(input: {
  id?: string;
  name: string;
  role: string;
  tone: string;
  systemInstruction: string;
}): PersonaProfile {
  const { personas } = listPersonas();
  const now = Date.now();
  const idx = input.id ? personas.findIndex((p) => p.id === input.id) : -1;
  const record: PersonaProfile = {
    id: idx !== -1 ? personas[idx].id : "persona-" + Math.random().toString(36).substring(2, 9),
    name: input.name.trim(),
    role: input.role.trim(),
    tone: input.tone.trim(),
    systemInstruction: input.systemInstruction.trim(),
    isDefault: idx !== -1 ? personas[idx].isDefault : false,
    updatedAt: now,
  };
  if (idx !== -1) personas[idx] = record;
  else personas.push(record);
  fs.writeFileSync(getPersonasFile(), JSON.stringify(personas, null, 2), "utf8");
  return record;
}

export function deletePersona(id: string): boolean {
  const { personas, activePersonaId } = listPersonas();
  const target = personas.find((p) => p.id === id);
  if (!target || target.isDefault) return false;
  const filtered = personas.filter((p) => p.id !== id);
  fs.writeFileSync(getPersonasFile(), JSON.stringify(filtered, null, 2), "utf8");
  if (activePersonaId === id) {
    setActivePersona(DEFAULT_PERSONAS[0].id);
  }
  return true;
}

export function setActivePersona(idOrName: string): PersonaProfile {
  const { personas } = listPersonas();
  const q = String(idOrName || "").trim().toLowerCase();
  const matched =
    personas.find((p) => p.id.toLowerCase() === q || p.name.toLowerCase() === q) ||
    personas.find((p) => p.name.toLowerCase().includes(q));
  if (!matched) {
    throw new Error(`Persona "${idOrName}" not found.`);
  }
  const sFile = getSettingsFile();
  let settings: Record<string, any> = {};
  try {
    if (fs.existsSync(sFile)) settings = JSON.parse(fs.readFileSync(sFile, "utf8"));
  } catch {
    settings = {};
  }
  settings.activePersonaId = matched.id;
  fs.writeFileSync(sFile, JSON.stringify(settings, null, 2), "utf8");
  return matched;
}

export function getActivePersona(): PersonaProfile {
  const { personas, activePersonaId } = listPersonas();
  return personas.find((p) => p.id === activePersonaId) || personas[0];
}
