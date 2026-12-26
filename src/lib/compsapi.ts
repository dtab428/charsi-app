import { recordApiUsage } from "./api-usage";
import { asciiWords, searchCardName } from "./links";
import type { PublicCard } from "./types";

/**
 * CompsAPI — PSA population via /v1/lookup + /v1/population. One key,
 * X-API-Key header, free plan 100 requests/month, 10/minute. The two
 * calls are sequential (lookup resolves the card to a PSA spec id,
 * population reads the census for that spec), so one uncached popcount
 * costs 2 requests. Cached rows (popcount-cache.ts) make repeat asks
 * free.
 *
 * Caching is explicitly allowed by CompsAPI's own terms: "You may store
 * what you retrieve on your own systems... we do not require you to
 * delete it and we put no time limit on keeping it." This is why PSA
 * pops come from CompsAPI and NOT from PSA's own Cert API, whose
 * license forbids caching pop data (terms §4(b)(viii), §5).
 *
 * All network lives in this one module so tests can stub the global
 * fetch. The key is read from the environment only and is never logged.
 * Without it, the fetchers answer { configured: false } instead of
 * throwing. A failed call (bad key, quota, PSA upstream, network) also
 * never throws: it answers with no data, so one bad lookup cannot fail
 * a whole command.
 */

const COMPSAPI_BASE = "https://api.compsapi.com";

/** True when a CompsAPI key is set. The key value itself is never exposed. */
export function compsApiConfigured(): boolean {
  return Boolean(process.env.COMPSAPI_KEY?.trim());
}

/**
 * Pure: the keyword query for a /v1/lookup call, from catalog data.
 * Name + set + number, deburred — PSA's catalogue names are close to
 * the hobby's ("Pokemon Japanese VS"), and the lookup matches loosely,
 * so the matcher (matchLookupResult) does the precision work, not the
 * query. No grade terms: the population call returns every grade.
 */
export function buildPopLookupQuery(card: PublicCard): string {
  return `${searchCardName(card)} ${asciiWords(card.setName)} ${card.number}`.replace(/\s+/g, " ").trim();
}

export type PsaLookupMatch = {
  specId: number;
  subject: string;
  year: string | null;
  set: string | null;
  number: string;
  variety: string | null;
  setId: number | null;
  url: string | null;
};

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** Pure: parse a GET /v1/lookup response into its matches, best first. */
export function parseLookupResponse(payload: unknown): PsaLookupMatch[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as Record<string, unknown>;
  const results = Array.isArray(root.results) ? root.results : [];
  return results
    .map((entry) => {
      const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      const specId = asNumber(item.spec_id);
      if (specId == null) return null;
      return {
        specId,
        subject: asString(item.subject) ?? "",
        year: asString(item.year),
        set: asString(item.set),
        number: asString(item.number) ?? "",
        variety: asString(item.variety),
        setId: asNumber(item.set_id),
        url: asString(item.url),
      } as PsaLookupMatch;
    })
    .filter((match): match is PsaLookupMatch => match !== null);
}

/** Strip leading zeros so the catalog's "91" matches PSA's "091". */
export function normalizeCardNumber(number: string): string {
  const stripped = number.replace(/^0+/, "");
  return stripped === "" ? "0" : stripped;
}

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9' ]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

/**
 * Pure: pick the lookup match for a catalog card. The number must match
 * (after stripping leading zeros) — a lookup with no number match is
 * the wrong card, and a wrong card's population is worse than none.
 * Among number matches, prefer the subject carrying the card's name
 * tokens, then a variety/subject mentioning the requested finish
 * ("Holo", "Reverse Holo"). The first row is NOT trusted blindly:
 * a lookup for one VS card returns its set-mates too.
 */
export function matchLookupResult(
  card: PublicCard,
  results: PsaLookupMatch[],
  finish: "normal" | "holo" | "reverse" | null,
): PsaLookupMatch | null {
  const wantedNumber = normalizeCardNumber(card.number);
  const tokens = nameTokens(searchCardName(card));
  const numbered = results.filter((result) => normalizeCardNumber(result.number) === wantedNumber);
  if (numbered.length === 0) return null;
  const score = (result: PsaLookupMatch): number => {
    const subject = result.subject.toLowerCase();
    let points = tokens.filter((token) => subject.includes(token)).length;
    const variety = `${result.variety ?? ""} ${result.subject}`.toLowerCase();
    if (finish === "reverse" && /reverse/.test(variety)) points += 2;
    if (finish === "holo" && /holo/.test(variety)) points += 2;
    if (finish === "normal" && !/holo|reverse/.test(variety)) points += 1;
    return points;
  };
  return [...numbered].sort((a, b) => score(b) - score(a))[0] ?? null;
}

export type PsaPopulation = {
  specId: string;
  totalGraded: number;
  /** Share graded PSA 10, percent (e.g. 23.89), or null when unreported. */
  gemRate: number | null;
  /** Grade label ("8", "8.5", "10", "authentic") -> total copies. */
  grades: Record<string, number>;
  psaSpecUrl: string | null;
  setName: string | null;
};

/**
 * Pure: parse a GET /v1/population?spec= response. An "ok": false
 * answer (PSA unavailable at that moment — the call is not counted)
 * parses to null, and the caller treats it as unavailable, never as
 * a zero population. Grade totals use `total` (graded + qualifier),
 * the same number PSA's report shows.
 */
export function parsePopulationResponse(payload: unknown): PsaPopulation | null {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as Record<string, unknown>;
  if (root.ok !== true) return null;
  const total = asNumber(root.total_graded);
  if (total == null) return null;
  const gradesRaw = root.grades && typeof root.grades === "object" ? (root.grades as Record<string, unknown>) : {};
  const grades: Record<string, number> = {};
  for (const [label, entry] of Object.entries(gradesRaw)) {
    const row = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const rowTotal = asNumber(row.total) ?? asNumber(row.graded);
    if (rowTotal != null && rowTotal >= 0) grades[label] = rowTotal;
  }
  const gemRate = asNumber(root.gem_rate);
  return {
    specId: String(root.spec_id ?? ""),
    totalGraded: total,
    gemRate: gemRate != null && gemRate >= 0 && gemRate <= 100 ? gemRate : null,
    grades,
    psaSpecUrl: asString(root.psa_spec_url),
    setName: asString(root.set_name),
  };
}

type CompsApiFetch = (path: string, params: Record<string, string>) => Promise<unknown>;

/** The real fetcher: one GET with the key in X-API-Key, redirects refused. */
async function fetchCompsApi(path: string, params: Record<string, string>): Promise<unknown> {
  const key = process.env.COMPSAPI_KEY?.trim();
  if (!key) return null;
  const url = new URL(`${COMPSAPI_BASE}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  try {
    const response = await fetch(url, {
      headers: { "x-api-key": key, "user-agent": "Charsi/1.0" },
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as unknown;
    await recordApiUsage("compsapi", 1);
    return data;
  } catch {
    return null;
  }
}

export type CompsApiDeps = {
  /** Override for tests — defaults to the live client. */
  fetchApi?: CompsApiFetch;
};

/**
 * Resolve a catalog card to its PSA spec id. Returns null when the key
 * is unset, the lookup fails, or no match carries the card's number.
 */
export async function lookupPsaSpec(card: PublicCard, finish: "normal" | "holo" | "reverse" | null, deps: CompsApiDeps = {}): Promise<PsaLookupMatch | null> {
  if (!compsApiConfigured() && !deps.fetchApi) return null;
  const fetchApi = deps.fetchApi ?? fetchCompsApi;
  const payload = await fetchApi("/v1/lookup", { q: buildPopLookupQuery(card), limit: "10" });
  return matchLookupResult(card, parseLookupResponse(payload), finish);
}

/** Read the population report for one PSA spec id. Null when it cannot be read. */
export async function fetchPsaPopulation(specId: number | string, deps: CompsApiDeps = {}): Promise<PsaPopulation | null> {
  if (!compsApiConfigured() && !deps.fetchApi) return null;
  const fetchApi = deps.fetchApi ?? fetchCompsApi;
  const payload = await fetchApi("/v1/population", { spec: String(specId) });
  return parsePopulationResponse(payload);
}
