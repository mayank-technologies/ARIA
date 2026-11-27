/**
 * ARIA Autonomous PC Agent (Path-Confined Developer & Workspace Agent)
 *
 * Inspects project structures, reads/edits authorized workspace files with
 * explicit overwrite confirmation, debugs errors with Gemini (or optional DeepSeek),
 * and executes allowlisted development scripts (lint, test, build, typecheck).
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { GoogleGenAI, Type } from "@google/genai";

export interface ProjectSummary {
  rootDir: string;
  name: string;
  version: string;
  scripts: Record<string, string>;
  files: string[];
  totalFilesScanned: number;
}

export interface FileWriteResult {
  success: boolean;
  requiresConfirmation?: boolean;
  path: string;
  relativePath: string;
  existed: boolean;
  bytesWritten?: number;
  message: string;
}

export interface DevWorkflowResult {
  success: boolean;
  script: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  message: string;
}

export interface DebugAnalysisResult {
  provider: "gemini" | "deepseek";
  summary: string;
  rootCause: string;
  suggestedFix: string;
  affectedFiles: string[];
}

const ALLOWED_DEV_SCRIPTS = new Set(["lint", "build", "test", "typecheck", "check"]);
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "dist-desktop", ".aistudio", "coverage"]);
const BLOCKED_FILENAMES = new Set([".env", ".env.local", ".env.production", "id_rsa", "id_ed25519"]);
const MAX_EDITABLE_BYTES = 512 * 1024;

export function getWorkspaceBaseDir(customBase?: string): string {
  const base = path.resolve(customBase || process.cwd());
  return fs.existsSync(base) ? fs.realpathSync(base) : base;
}

/**
 * Resolves and verifies a user-supplied relative path strictly inside baseDir.
 * Protects against `..`, absolute escapes, symlinks pointing outside root, and sensitive dotfiles.
 */
export function resolveSafeWorkspacePath(
  targetRelPath: string,
  baseDir: string = getWorkspaceBaseDir()
): { absPath: string; relativePath: string } {
  const cleaned = String(targetRelPath || "").trim();
  if (!cleaned) {
    throw new Error("Target file path is required.");
  }
  if (path.isAbsolute(cleaned) || cleaned.includes("\0")) {
    throw new Error("Path must be relative to the authorized workspace root.");
  }

  const resolvedBase = fs.existsSync(baseDir) ? fs.realpathSync(baseDir) : path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, cleaned);

  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    throw new Error("Access denied: path escapes authorized workspace directory.");
  }

  const relativePath = path.relative(resolvedBase, candidate);
  const segments = relativePath.split(path.sep);
  if (segments.some((s) => s === ".." || IGNORED_DIRS.has(s) || BLOCKED_FILENAMES.has(s.toLowerCase()))) {
    throw new Error("Access denied: protected path or secret file cannot be modified.");
  }

  // Verify realpath on nearest existing ancestor against symlink escapes
  let probe = candidate;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realProbe = fs.realpathSync(probe);
    if (realProbe !== resolvedBase && !realProbe.startsWith(resolvedBase + path.sep)) {
      throw new Error("Access denied: symlink escapes authorized workspace.");
    }
  }

  return { absPath: candidate, relativePath };
}

export function inspectProject(baseDir: string = getWorkspaceBaseDir(), maxFiles = 200): ProjectSummary {
  const files: string[] = [];

  function walk(dir: string) {
    if (files.length >= maxFiles) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(baseDir, full);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  }

  walk(baseDir);

  let name = path.basename(baseDir);
  let version = "1.0.0";
  let scripts: Record<string, string> = {};
  const pkgPath = path.join(baseDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (pkg.name) name = String(pkg.name);
      if (pkg.version) version = String(pkg.version);
      if (pkg.scripts && typeof pkg.scripts === "object") {
        scripts = Object.fromEntries(
          Object.entries(pkg.scripts).filter(([, v]) => typeof v === "string")
        ) as Record<string, string>;
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  return {
    rootDir: baseDir,
    name,
    version,
    scripts,
    files: files.sort(),
    totalFilesScanned: files.length,
  };
}

export function readAuthorizedFile(
  relativePath: string,
  baseDir: string = getWorkspaceBaseDir()
): { relativePath: string; content: string; sizeBytes: number; truncated: boolean } {
  const { absPath, relativePath: rel } = resolveSafeWorkspacePath(relativePath, baseDir);
  if (!fs.existsSync(absPath)) {
    throw new Error(`File not found: ${rel}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`Target is not a readable file: ${rel}`);
  }
  const raw = fs.readFileSync(absPath, "utf8");
  const truncated = raw.length > MAX_EDITABLE_BYTES;
  return {
    relativePath: rel,
    content: truncated ? raw.slice(0, MAX_EDITABLE_BYTES) : raw,
    sizeBytes: stat.size,
    truncated,
  };
}

export function writeAuthorizedFile(params: {
  relativePath: string;
  content: string;
  confirmed?: boolean;
  baseDir?: string;
}): FileWriteResult {
  const baseDir = getWorkspaceBaseDir(params.baseDir);
  const { absPath, relativePath } = resolveSafeWorkspacePath(params.relativePath, baseDir);
  const content = String(params.content ?? "");
  if (Buffer.byteLength(content, "utf8") > MAX_EDITABLE_BYTES) {
    throw new Error("Generated content exceeds 512KB safety limit.");
  }

  const existed = fs.existsSync(absPath);
  if (existed && !params.confirmed) {
    return {
      success: false,
      requiresConfirmation: true,
      path: absPath,
      relativePath,
      existed: true,
      message: `Confirmation required before overwriting existing file "${relativePath}".`,
    };
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, "utf8");

  return {
    success: true,
    path: absPath,
    relativePath,
    existed,
    bytesWritten: Buffer.byteLength(content, "utf8"),
    message: existed
      ? `Updated file "${relativePath}".`
      : `Created new file "${relativePath}".`,
  };
}

export function runApprovedDevWorkflow(
  scriptName: string,
  options?: { baseDir?: string; signal?: AbortSignal }
): Promise<DevWorkflowResult> {
  const script = String(scriptName || "").trim();
  const baseDir = getWorkspaceBaseDir(options?.baseDir);
  const startedAt = Date.now();

  if (!ALLOWED_DEV_SCRIPTS.has(script)) {
    return Promise.resolve({
      success: false,
      script,
      exitCode: null,
      stdout: "",
      stderr: `Script "${script}" is not in the approved dev allowlist (${Array.from(ALLOWED_DEV_SCRIPTS).join(", ")}).`,
      durationMs: 0,
      message: "Rejected unapproved script.",
    });
  }

  const pkgPath = path.join(baseDir, "package.json");
  if (!fs.existsSync(pkgPath)) {
    return Promise.resolve({
      success: false,
      script,
      exitCode: null,
      stdout: "",
      stderr: "No package.json found in workspace.",
      durationMs: 0,
      message: "Missing package.json.",
    });
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (!pkg?.scripts?.[script]) {
    return Promise.resolve({
      success: false,
      script,
      exitCode: null,
      stdout: "",
      stderr: `Script "${script}" is not defined in package.json.`,
      durationMs: 0,
      message: `Script "${script}" unavailable.`,
    });
  }

  return new Promise((resolve) => {
    if (options?.signal?.aborted) {
      resolve({
        success: false,
        script,
        exitCode: null,
        stdout: "",
        stderr: "Cancelled before execution.",
        durationMs: 0,
        message: "Cancelled by user.",
      });
      return;
    }

    const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
    const child = execFile(
      npmBin,
      ["run", script],
      { cwd: baseDir, timeout: 120_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - startedAt;
        const exitCode = err && typeof (err as any).code === "number" ? (err as any).code : err ? 1 : 0;
        resolve({
          success: !err,
          script,
          exitCode,
          stdout: (stdout || "").toString().slice(-12000),
          stderr: (stderr || "").toString().slice(-8000),
          durationMs,
          message: !err
            ? `npm run ${script} succeeded in ${(durationMs / 1000).toFixed(1)}s.`
            : `npm run ${script} exited with code ${exitCode}.`,
        });
      }
    );

    if (options?.signal) {
      const onAbort = () => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
      child.on("exit", () => options.signal?.removeEventListener("abort", onAbort));
    }
  });
}

const DEBUG_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    rootCause: { type: Type.STRING },
    suggestedFix: { type: Type.STRING },
    affectedFiles: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ["summary", "rootCause", "suggestedFix", "affectedFiles"],
};

export async function analyzeAndDebug(params: {
  errorOrGoal: string;
  filePaths?: string[];
  provider?: "gemini" | "deepseek";
  baseDir?: string;
}): Promise<DebugAnalysisResult> {
  const baseDir = getWorkspaceBaseDir(params.baseDir);
  const snippets: string[] = [];

  for (const rel of (params.filePaths || []).slice(0, 5)) {
    try {
      const read = readAuthorizedFile(rel, baseDir);
      snippets.push(`--- ${read.relativePath} ---\n${read.content.slice(0, 8000)}`);
    } catch {
      // Skip unreadable paths cleanly
    }
  }

  const prompt = `You are ARIA's senior software engineering debugging agent.\nAnalyze the following error or coding task concisely and provide root cause + actionable fix without deleting unrelated functionality.\n\nError/Goal:\n${params.errorOrGoal}\n\nWorkspace Files:\n${snippets.join("\n\n") || "(no file snippets supplied)"}`;

  if (params.provider === "deepseek") {
    const deepseekKey = process.env.DEEPSEEK_API_KEY;
    if (!deepseekKey) {
      throw new Error(
        "DeepSeek reasoning selected, but DEEPSEEK_API_KEY is not configured in server environment."
      );
    }
    const resp = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deepseekKey}`,
      },
      body: JSON.stringify({
        model: "deepseek-reasoner",
        messages: [
          {
            role: "system",
            content:
              "Respond strictly with JSON containing keys: summary, rootCause, suggestedFix, affectedFiles (string[]).",
          },
          { role: "user", content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!resp.ok) {
      throw new Error(`DeepSeek API returned ${resp.status}`);
    }
    const data: any = await resp.json();
    const raw = data?.choices?.[0]?.message?.content || "{}";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
    return {
      provider: "deepseek",
      summary: String(parsed.summary || "Analysis completed."),
      rootCause: String(parsed.rootCause || ""),
      suggestedFix: String(parsed.suggestedFix || ""),
      affectedFiles: Array.isArray(parsed.affectedFiles) ? parsed.affectedFiles : [],
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });
  const result = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: DEBUG_SCHEMA,
      temperature: 0.2,
    },
  });
  const parsed = JSON.parse(result.text || "{}");
  return {
    provider: "gemini",
    summary: String(parsed.summary || "Analysis completed."),
    rootCause: String(parsed.rootCause || ""),
    suggestedFix: String(parsed.suggestedFix || ""),
    affectedFiles: Array.isArray(parsed.affectedFiles) ? parsed.affectedFiles : [],
  };
}
