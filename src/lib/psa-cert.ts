/**
 * PSA Cert API (api.collectors.com) — the paid license, for the official
 * slab photo of a cert.
 *
 * Terms (portal, read Dec 21, 2026): caching is effectively prohibited
 * (§4(b)(viii), §5) — no storing or retaining PSA Data except transient
 * copies strictly necessary for the display itself — so this client
 * NEVER caches: every call fetches live, the route answers `no-store`,
 * and the browser fetch uses `cache: "no-store"`. PSA Data must NEVER
 * enter an LLM prompt (§4(a)(xii)); this module is only ever called
 * from the cert-photo route, never from a bot or /ask path. Attribution
 * (§9) is rendered with the photo (see ListingThumb).
 *
 * What `imaging` returns is UNCONFIRMED — the published response
 * schema lists no image fields, and the live spike
 * (~/workspace/psa-cert-spike.py, cert 24311536, sections
 * pop,imaging,real) has not run yet because no key is in Vercel.
 * `psaCertImageFromResponse` therefore hunts defensively: any https
 * image URL, preferring values under image/photo/slab keys. When the
 * API returns no image, this answers null and the caller falls back
 * to the catalog picture — a missing slab photo never blocks anything.
 * No key is set in Vercel until a live call succeeds; without
 * PSA_CERT_API_KEY every call answers null.
 */

const CERT_API_BASE = "https://api.collectors.com/v1/developer/certificate";
const CERT_API_TIMEOUT_MS = 8000;

function isImageUrl(value: string): boolean {
  return /^https:\/\/[^/]+\/\S+\.(jpg|jpeg|png|webp)(\?\S*)?$/i.test(value) || /^https:\/\/images\.psacard\.com\/\S+$/i.test(value);
}

function collectImageUrls(node: unknown, depth: number, out: { url: string; keyed: boolean }[]): void {
  if (depth > 6 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const entry of node) collectImageUrls(entry, depth + 1, out);
    return;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (typeof value === "string" && isImageUrl(value)) {
      out.push({ url: value, keyed: /image|photo|picture|slab|scan/i.test(key) });
    } else if (typeof value === "object") {
      collectImageUrls(value, depth + 1, out);
    }
  }
}

/**
 * Read the slab image URL out of a Cert API response, whatever shape
 * `imaging` turns out to have. Null when there is no image in it.
 * Pure — safe to unit test without a key.
 */
export function psaCertImageFromResponse(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const found: { url: string; keyed: boolean }[] = [];
  collectImageUrls(payload, 0, found);
  return found.find((entry) => entry.keyed)?.url ?? found[0]?.url ?? null;
}

/**
 * Fetch the official slab photo for one PSA cert, live, uncached.
 * Null when there is no key, the call fails, or the response carries
 * no image. Never throws, never logs the key.
 */
export async function fetchPsaCertImage(certNumber: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const key = process.env.PSA_CERT_API_KEY?.trim();
  if (!key) return null;
  const cert = certNumber.trim();
  if (!cert) return null;
  try {
    const response = await fetchImpl(`${CERT_API_BASE}/${encodeURIComponent(cert)}?sections=imaging`, {
      headers: { accept: "application/json", "x-api-key": key, "user-agent": "Charsi/1.0" },
      signal: AbortSignal.timeout(CERT_API_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return psaCertImageFromResponse((await response.json()) as unknown);
  } catch {
    return null;
  }
}
