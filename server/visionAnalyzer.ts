/**
 * ARIA Multimodal Screen & Camera Vision Analyzer
 *
 * Uses Gemini structured JSON vision analysis to detect visible applications,
 * screen text, error explanations, interactive UI element coordinates (UI Element Locator),
 * and explicit user-initiated camera scene/presence inspection.
 */

import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export interface DetectedUiElement {
  label: string;
  role: string;
  description: string;
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
}

export interface VisionAnalysisResult {
  mode: "screen" | "camera";
  summary: string;
  visibleApp: string;
  detectedText: string;
  errorsFound: string;
  codeExplanation: string;
  uiElements: DetectedUiElement[];
  sceneObjects: string[];
  presenceDetected: boolean;
  analyzedAt: string;
}

const VISION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    visibleApp: { type: Type.STRING },
    detectedText: { type: Type.STRING },
    errorsFound: { type: Type.STRING },
    codeExplanation: { type: Type.STRING },
    uiElements: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          role: { type: Type.STRING },
          description: { type: Type.STRING },
          xPercent: { type: Type.NUMBER },
          yPercent: { type: Type.NUMBER },
          widthPercent: { type: Type.NUMBER },
          heightPercent: { type: Type.NUMBER },
        },
        required: ["label", "role", "description", "xPercent", "yPercent", "widthPercent", "heightPercent"],
      },
    },
    sceneObjects: { type: Type.ARRAY, items: { type: Type.STRING } },
    presenceDetected: { type: Type.BOOLEAN },
  },
  required: ["summary", "visibleApp", "detectedText", "errorsFound", "codeExplanation", "uiElements", "sceneObjects", "presenceDetected"],
};

export async function analyzeVisualFrame(params: {
  imageDataUrl: string;
  mode: "screen" | "camera";
  prompt?: string;
}): Promise<VisionAnalysisResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is required for visual analysis.");
  }

  let mimeType = "image/jpeg";
  let base64 = String(params.imageDataUrl || "").trim();
  const dataUrlMatch = base64.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1];
    base64 = dataUrlMatch[2];
  }

  if (!base64) {
    throw new Error("Image data is empty.");
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
  const focusPrompt =
    params.mode === "camera"
      ? `Analyze this user-authorized live camera frame. Describe the visible scene, objects, and whether a person is present in frame. ${params.prompt || ""}`
      : `Analyze this shared screen snapshot carefully. Identify the active application, visible text, any compiler/runtime errors, explain visible code if any, and locate up to 8 key interactive UI elements with accurate bounding coordinates (xPercent, yPercent, widthPercent, heightPercent from 0 to 100). ${params.prompt || ""}`;

  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: [
      {
        role: "user",
        parts: [
          { text: focusPrompt },
          { inlineData: { mimeType, data: base64 } },
        ],
      },
    ],
    config: {
      responseMimeType: "application/json",
      responseSchema: VISION_SCHEMA,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const parsed = JSON.parse(response.text || "{}");
  const clampPct = (n: unknown, fallback: number) =>
    typeof n === "number" && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : fallback;

  return {
    mode: params.mode,
    summary: String(parsed.summary || "Frame analyzed."),
    visibleApp: String(parsed.visibleApp || (params.mode === "camera" ? "Camera Feed" : "Unknown Window")),
    detectedText: String(parsed.detectedText || ""),
    errorsFound: String(parsed.errorsFound || "None detected"),
    codeExplanation: String(parsed.codeExplanation || ""),
    uiElements: Array.isArray(parsed.uiElements)
      ? parsed.uiElements.slice(0, 8).map((el: any) => ({
          label: String(el.label || "Element"),
          role: String(el.role || "control"),
          description: String(el.description || ""),
          xPercent: clampPct(el.xPercent, 10),
          yPercent: clampPct(el.yPercent, 10),
          widthPercent: clampPct(el.widthPercent, 12),
          heightPercent: clampPct(el.heightPercent, 6),
        }))
      : [],
    sceneObjects: Array.isArray(parsed.sceneObjects) ? parsed.sceneObjects.map(String) : [],
    presenceDetected: Boolean(parsed.presenceDetected),
    analyzedAt: new Date().toISOString(),
  };
}
