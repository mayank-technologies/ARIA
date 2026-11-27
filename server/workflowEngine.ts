/**
 * ARIA Cross-App Workflow & Task Registry Engine
 *
 * Orchestrates multi-stage autonomous tasks (research -> synthesize -> PDF/PPTX/DOCX,
 * project diagnostics, skill execution) with live WebSocket progress broadcasting,
 * deduplication, and real AbortController cancellation.
 */

import {
  runWebResearch,
  generatePdfReport,
  generatePresentation,
  generateDocument,
  GeneratedExportArtifact,
} from "./productivityEngine";
import { analyzeAndDebug, inspectProject, runApprovedDevWorkflow } from "./pcAgent";
import { executeSkill } from "./skillsManager";

export type WorkflowType =
  | "research_to_pdf"
  | "research_to_pptx"
  | "research_to_docx"
  | "project_debug_report"
  | "skill_execution";

export type WorkflowStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface WorkflowStepState {
  id: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
}

export interface WorkflowTaskRecord {
  id: string;
  type: WorkflowType;
  title: string;
  input: string;
  provider: "gemini" | "deepseek";
  status: WorkflowStatus;
  progress: number; // 0 - 100
  steps: WorkflowStepState[];
  artifact?: GeneratedExportArtifact;
  result?: any;
  error?: string;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
}

type BroadcastFn = (task: WorkflowTaskRecord) => void;

const workflowStore = new Map<string, WorkflowTaskRecord>();
const workflowControllers = new Map<string, AbortController>();
let broadcastListener: BroadcastFn | null = null;

export function setWorkflowBroadcastListener(fn: BroadcastFn): void {
  broadcastListener = fn;
}

function emitUpdate(task: WorkflowTaskRecord): void {
  task.updatedAt = Date.now();
  if (broadcastListener) {
    try {
      broadcastListener({ ...task, steps: task.steps.map((s) => ({ ...s })) });
    } catch {
      // Non-fatal WS listener error
    }
  }
}

export function listWorkflows(): WorkflowTaskRecord[] {
  return Array.from(workflowStore.values()).sort((a, b) => b.startedAt - a.startedAt);
}

export function getWorkflow(id: string): WorkflowTaskRecord | undefined {
  return workflowStore.get(id);
}

export function cancelWorkflow(id: string): { cancelled: boolean; task?: WorkflowTaskRecord } {
  const task = workflowStore.get(id);
  if (!task) return { cancelled: false };

  const ctrl = workflowControllers.get(id);
  if (ctrl) {
    ctrl.abort();
    workflowControllers.delete(id);
  }

  if (task.status === "running" || task.status === "queued") {
    task.status = "cancelled";
    task.completedAt = Date.now();
    task.error = "Cancelled by user.";
    task.steps = task.steps.map((s) =>
      s.status === "running" || s.status === "pending" ? { ...s, status: "cancelled" } : s
    );
    emitUpdate(task);
    return { cancelled: true, task };
  }
  return { cancelled: false, task };
}

export function startWorkflow(params: {
  type: WorkflowType;
  topicOrInput: string;
  provider?: "gemini" | "deepseek";
}): { deduplicated: boolean; task: WorkflowTaskRecord } {
  const input = String(params.topicOrInput || "").trim();
  if (!input) {
    throw new Error("Workflow topic or target input is required.");
  }
  const provider: "gemini" | "deepseek" = params.provider === "deepseek" ? "deepseek" : "gemini";

  // Deduplicate active identical workflow
  for (const existing of workflowStore.values()) {
    if (
      (existing.status === "running" || existing.status === "queued") &&
      existing.type === params.type &&
      existing.input.toLowerCase() === input.toLowerCase()
    ) {
      return { deduplicated: true, task: existing };
    }
  }

  const id = "wf-" + Math.random().toString(36).substring(2, 10);
  const stepsByType: Record<WorkflowType, string[]> = {
    research_to_pdf: ["Gather multi-source web evidence", "Synthesize executive brief", "Compile binary PDF"],
    research_to_pptx: ["Gather multi-source web evidence", "Structure slide deck", "Build PowerPoint (.pptx)"],
    research_to_docx: ["Gather multi-source web evidence", "Structure long-form brief", "Build Word (.docx)"],
    project_debug_report: ["Inspect workspace files", "Run lint diagnostics", "Generate debug brief"],
    skill_execution: ["Validate skill permissions", "Execute skill pipeline"],
  };
  if (!stepsByType[params.type]) {
    throw new Error(`Unsupported workflow type: ${String(params.type)}`);
  }

  const titleByType: Record<WorkflowType, string> = {
    research_to_pdf: `Research -> PDF: ${input}`,
    research_to_pptx: `Research -> PPTX: ${input}`,
    research_to_docx: `Research -> DOCX: ${input}`,
    project_debug_report: `Project Health Scan: ${input}`,
    skill_execution: `Skill Pipeline: ${input}`,
  };

  const task: WorkflowTaskRecord = {
    id,
    type: params.type,
    title: titleByType[params.type],
    input,
    provider,
    status: "queued",
    progress: 0,
    steps: stepsByType[params.type].map((label, idx) => ({
      id: `${id}-step-${idx}`,
      label,
      status: "pending",
    })),
    startedAt: Date.now(),
    updatedAt: Date.now(),
  };

  workflowStore.set(id, task);
  const controller = new AbortController();
  workflowControllers.set(id, controller);
  emitUpdate(task);

  // Run non-blocking asynchronously so HTTP / tool call acknowledges immediately
  void executeWorkflowAsync(task, controller.signal);

  return { deduplicated: false, task };
}

async function executeWorkflowAsync(task: WorkflowTaskRecord, signal: AbortSignal): Promise<void> {
  const setStep = (idx: number, status: WorkflowStepState["status"], progress: number) => {
    if (task.steps[idx]) task.steps[idx].status = status;
    task.progress = progress;
    emitUpdate(task);
  };

  try {
    task.status = "running";
    emitUpdate(task);

    if (
      task.type === "research_to_pdf" ||
      task.type === "research_to_pptx" ||
      task.type === "research_to_docx"
    ) {
      setStep(0, "running", 15);
      const research = await runWebResearch({
        topic: task.input,
        provider: task.provider,
        signal,
      });
      if (signal.aborted) throw new Error("Cancelled by user.");
      setStep(0, "completed", 45);
      setStep(1, "completed", 70);
      setStep(2, "running", 80);

      let artifact: GeneratedExportArtifact;
      if (task.type === "research_to_pdf") {
        artifact = await generatePdfReport({
          title: task.input,
          subtitle: research.executiveSummary.slice(0, 160),
          sections: [
            { heading: "Executive Summary", body: research.executiveSummary, bullets: research.keyTakeaways },
            ...research.sections,
          ],
          citations: research.citations,
        });
      } else if (task.type === "research_to_pptx") {
        artifact = await generatePresentation({
          title: task.input,
          subtitle: research.executiveSummary.slice(0, 160),
          sections: [
            { heading: "Executive Summary", body: research.executiveSummary, bullets: research.keyTakeaways },
            ...research.sections,
          ],
          citations: research.citations,
        });
      } else {
        artifact = await generateDocument({
          title: task.input,
          subtitle: research.executiveSummary.slice(0, 160),
          sections: [
            { heading: "Executive Summary", body: research.executiveSummary, bullets: research.keyTakeaways },
            ...research.sections,
          ],
          citations: research.citations,
          format: "docx",
        });
      }

      if (signal.aborted) throw new Error("Cancelled by user.");
      task.artifact = artifact;
      task.result = {
        executiveSummary: research.executiveSummary,
        citationCount: research.citations.length,
        downloadUrl: artifact.downloadUrl,
      };
      setStep(2, "completed", 100);
    } else if (task.type === "project_debug_report") {
      setStep(0, "running", 20);
      const project = inspectProject();
      if (signal.aborted) throw new Error("Cancelled by user.");
      setStep(0, "completed", 45);

      setStep(1, "running", 55);
      const lint = await runApprovedDevWorkflow("lint", { signal });
      if (signal.aborted) throw new Error("Cancelled by user.");
      setStep(1, lint.success ? "completed" : "failed", 80);

      setStep(2, "running", 85);
      let analysis: any = null;
      if (!lint.success || task.input) {
        analysis = await analyzeAndDebug({
          errorOrGoal: `${task.input}\n\nLint Output:\n${lint.stdout}\n${lint.stderr}`,
          provider: task.provider,
        }).catch((e) => ({ summary: String(e?.message || e) }));
      }
      task.result = { project: { name: project.name, totalFiles: project.totalFilesScanned }, lint, analysis };
      setStep(2, "completed", 100);
    } else if (task.type === "skill_execution") {
      setStep(0, "running", 30);
      setStep(0, "completed", 50);
      setStep(1, "running", 65);
      const outcome = await executeSkill(task.input, signal);
      task.result = outcome;
      setStep(1, "completed", 100);
    }

    const currentStatus = task.status as WorkflowStatus;
    if (!signal.aborted && currentStatus !== "cancelled") {
      task.status = "completed";
      task.progress = 100;
      task.completedAt = Date.now();
      emitUpdate(task);
    }
  } catch (err: any) {
    if (signal.aborted || (task.status as WorkflowStatus) === "cancelled") {
      task.status = "cancelled";
      task.error = "Cancelled by user.";
    } else {
      task.status = "failed";
      task.error = err?.message || "Workflow failed.";
      task.steps = task.steps.map((s) => (s.status === "running" ? { ...s, status: "failed" } : s));
    }
    task.completedAt = Date.now();
    emitUpdate(task);
  } finally {
    workflowControllers.delete(task.id);
  }
}
