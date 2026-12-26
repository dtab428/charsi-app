/**
 * Gemini client for the /ask command (slice 3). One job: turn a short,
 * already-grounded prompt into a short answer. The prompt must contain
 * only Charsi's own data (catalog, eBay listings, solds) — PSA Data
 * (population counts, cert details, slab images) is NEVER passed to
 * this client, per the PSA Data License Terms §4(a)(xii) and
 * §4(b)(iii). The caller owns that boundary; this file only ever sees
 * the prompt string it is handed.
 *
 * Model: gemini-3-flash-preview. gemini-2.5-flash and gemini-2.0-flash
 * are retired for new users and 404 — do not switch back to them.
 * Key comes from process.env.GEMINI_API_KEY (set in Vercel Production
 * + Preview). No retries: a 429 is the free tier saying slow down, and
 * retrying would only burn more quota.
 */

import { recordApiUsage } from "./api-usage";

const GEMINI_MODEL = "gemini-3-flash-preview";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

export type GeminiResult =
  | { ok: true; text: string }
  | { ok: false; reason: "missing-key" | "rate-limited" | "failed" };

export type GeminiDeps = {
  /** Override for tests — defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Override for tests — defaults to process.env.GEMINI_API_KEY. */
  apiKey?: string;
  /** Max output tokens — defaults to 256 (short answers). Digests pass 1024. */
  maxOutputTokens?: number;
};

/**
 * One card the vision model saw in a photo. The description is the
 * model's own words — the caller feeds name/set/number back through
 * resolveText, so a hallucinated spelling still has to survive the
 * catalog. `box` is the card's normalized 0–1000 bounding box, for the
 * slicer; null when the model did not locate the card.
 */
export type VisionCard = {
  name: string;
  setName: string | null;
  number: string | null;
  graded: boolean;
  company: string | null;
  grade: string | null;
  certNumber: string | null;
  confidence: number;
  box: { xMin: number; yMin: number; xMax: number; yMax: number } | null;
};

export type VisionReadResult =
  | { ok: true; cards: VisionCard[] }
  | { ok: false; reason: "missing-key" | "rate-limited" | "failed" };

type GeminiVisionResponse = {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function clampBox(value: unknown): VisionCard["box"] {
  if (!value || typeof value !== "object") return null;
  const box = value as Record<string, unknown>;
  const nums = [box.xMin, box.yMin, box.xMax, box.yMax].map((entry) => (typeof entry === "number" ? Math.round(entry) : NaN));
  if (nums.some((entry) => !Number.isFinite(entry))) return null;
  const [xMin, yMin, xMax, yMax] = nums as [number, number, number, number];
  if (xMax <= xMin || yMax <= yMin) return null;
  return {
    xMin: Math.max(0, Math.min(1000, xMin)),
    yMin: Math.max(0, Math.min(1000, yMin)),
    xMax: Math.max(0, Math.min(1000, xMax)),
    yMax: Math.max(0, Math.min(1000, yMax)),
  };
}

/**
 * Parse the model's JSON answer into VisionCards. Defensive on
 * purpose: the model returns prose around the JSON, fields go missing,
 * numbers come back as strings. Anything unparseable is dropped, never
 * guessed — the caller treats an empty list as "vision saw nothing".
 */
export function parseVisionCards(text: string): VisionCard[] {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const cards: VisionCard[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim().slice(0, 120) : "";
    if (!name) continue;
    const grade = typeof record.grade === "string" ? record.grade.trim() : "";
    const company = typeof record.company === "string" ? record.company.trim().toUpperCase() : "";
    cards.push({
      name,
      setName: typeof record.set === "string" ? record.set.trim().slice(0, 120) : null,
      number: typeof record.number === "string" ? record.number.trim().slice(0, 12) : null,
      graded: record.graded === true || (company !== "" && grade !== ""),
      company: company === "" ? null : company,
      grade: grade === "" ? null : grade,
      certNumber: typeof record.cert === "string" ? record.cert.trim().slice(0, 24) : null,
      confidence: clamp01(typeof record.confidence === "number" ? record.confidence : 0.5),
      box: clampBox(record.box),
    });
  }
  return cards;
}

const VISION_PROMPT = `List every Pokémon trading card visible in this photo as a JSON array. One object per card, even when several cards share one photo. For each card: "name" (the Pokémon / card name as printed), "set" (the set name if readable, else null), "number" (the collector number if readable, else null), "graded" (true when the card is inside a graded slab, false when it is raw), "company" (the grading company on the slab label, e.g. PSA, else null), "grade" (the grade on the label, e.g. "8", else null), "cert" (the cert number on the label if readable, else null), "confidence" (0 to 1 — how sure you are this is a real card in the photo and the name is right), "box" (the card's bounding box as {"xMin":0-1000,"yMin":0-1000,"xMax":0-1000,"yMax":0-1000}, or null when you cannot locate it). Reply with ONLY the JSON array, no other text. If no Pokémon card is visible, reply with [].`;

/**
 * Vision match (matching ladder step 3, Dec 22) and the slicer's
 * locator: read the cards out of a photo with Gemini. The photo is a
 * user-posted Discord image, never PSA Data — the same boundary as
 * /api/scan-cert, which already OCRs cert numbers off slab photos.
 * One call per photo, no retries on 429.
 */
export async function visionReadPhoto(
  image: { base64: string; mimeType: string },
  deps: GeminiDeps = {},
): Promise<VisionReadResult> {
  const apiKey = deps.apiKey ?? process.env.GEMINI_API_KEY?.trim() ?? "";
  if (!apiKey) return { ok: false, reason: "missing-key" };
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  try {
    const response = await fetchImpl(GEMINI_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: VISION_PROMPT },
              { inlineData: { mimeType: image.mimeType, data: image.base64 } },
            ],
          },
        ],
        generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 429) return { ok: false, reason: "rate-limited" };
    if (!response.ok) return { ok: false, reason: "failed" };
    const data = (await response.json()) as GeminiVisionResponse;
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (!text) return { ok: false, reason: "failed" };
    return { ok: true, cards: parseVisionCards(text) };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export type GeminiFunctionDeclaration = {
  name: string;
  description: string;
  parameters: {
    type: "OBJECT";
    properties: Record<string, { type: "STRING" | "NUMBER" | "INTEGER" | "BOOLEAN" | "ARRAY" | "OBJECT"; description: string; enum?: string[] }>;
    required?: string[];
  };
};

export type GeminiToolCall = { name: string; args: Record<string, unknown> };

export type GeminiToolResult =
  | { ok: true; text: string | null; calls: GeminiToolCall[] }
  | { ok: false; reason: "missing-key" | "rate-limited" | "failed" };

export type GeminiToolDeps = GeminiDeps & {
  /** Wall-clock cap for the whole call, ms. Defaults to 20000. */
  timeoutMs?: number;
};

/**
 * One Gemini call with function declarations. The model answers with
 * plain text, with one or more function calls, or with both; the
 * caller executes the calls and sends the results back as the next
 * turn (see discord-ai.ts). Same model, key, and no-retry discipline
 * as generateAnswer. Tool results are plain JSON the model reads —
 * never put PSA Cert API data in a prompt or a tool result.
 */
export async function generateWithTools(
  contents: { role: "user" | "model"; parts: { text?: string; functionCall?: GeminiToolCall; functionResponse?: { name: string; response: Record<string, unknown> } }[] }[],
  declarations: GeminiFunctionDeclaration[],
  deps: GeminiToolDeps = {},
): Promise<GeminiToolResult> {
  const apiKey = deps.apiKey ?? process.env.GEMINI_API_KEY?.trim() ?? "";
  if (!apiKey) return { ok: false, reason: "missing-key" };
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  try {
    const response = await fetchImpl(GEMINI_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents,
        tools: [{ functionDeclarations: declarations }],
        toolConfig: { functionCallingConfig: { mode: "AUTO" } },
        generationConfig: { temperature: 0.3, maxOutputTokens: 512 },
      }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 20000),
    });
    if (response.status === 429) return { ok: false, reason: "rate-limited" };
    if (!response.ok) return { ok: false, reason: "failed" };
    const data = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }[] } }[];
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((part) => part.text ?? "").join("").trim();
    const calls = parts
      .filter((part) => part.functionCall?.name)
      .map((part) => ({ name: part.functionCall?.name ?? "", args: part.functionCall?.args ?? {} }));
    if (!text && calls.length === 0) return { ok: false, reason: "failed" };
    return { ok: true, text: text || null, calls };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

type GeminiResponse = {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
};

/** One small Gemini call. Short prompt in, short answer out. */
export async function generateAnswer(prompt: string, deps: GeminiDeps = {}): Promise<GeminiResult> {
  const apiKey = deps.apiKey ?? process.env.GEMINI_API_KEY?.trim() ?? "";
  if (!apiKey) return { ok: false, reason: "missing-key" };
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  try {
    const response = await fetchImpl(GEMINI_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: deps.maxOutputTokens ?? 256 },
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 429) return { ok: false, reason: "rate-limited" };
    if (!response.ok) return { ok: false, reason: "failed" };
    const data = (await response.json()) as GeminiResponse;
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (!text) return { ok: false, reason: "failed" };
    await recordApiUsage("gemini", 1);
    return { ok: true, text };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
