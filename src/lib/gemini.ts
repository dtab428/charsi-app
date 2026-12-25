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
    return { ok: true, text };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
