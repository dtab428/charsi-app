import { recordApiUsage } from "./api-usage";
import { asciiWords, searchCardName } from "./links";
import { normalizeCardNumber } from "./compsapi";
import type { PublicCard } from "./types";

/**
 * ReefAPI (Alt engine) — BGS / CGC / SGC population via POST
 * /altxyz/v1/search + POST /altxyz/v1/card. One key, x-api-key header.
 * Free plan: 1,000 credits, never expire; search costs ~3 credits, card
 * ~3, so one uncached popcount costs ~6 credits. Cached rows
 * (popcount-cache.ts) make repeat asks free.
 *
 * The card endpoint returns the graded population of every grade in one
 * call — all four graders in `data.card.population`, each row
 * { grading_company, grade_number, grade, grade_key, pop }. The reply
 * also carries an Alt Value ladder: Alt Value is a modelled estimate
 * that lags fast-moving cards badly (Dec 8: Umbreon ex PSA 8 Alt Value
 * $2,599 against a $5,130 sale median), so it is kept as a separate
 * estimate field only and /popcount never shows it. It is never mixed
 * into a sold median anywhere.
 *
 * All network lives in this one module so tests can stub the global
 * fetch. The key is read from the environment only and is never logged.
 * Without it, the fetchers answer { configured: false } / null instead
 * of throwing. A failed call also never throws.
 */

const REEFAPI_BASE = "https://api.reefapi.com";

/** True when a ReefAPI key is set. The key value itself is never exposed. */
export function reefApiConfigured(): boolean {
  return Boolean(process.env.REEFAPI_KEY?.trim());
}

/**
 * Pure: the keyword query for a ReefAPI search, from catalog data.
 * Same shape as the CompsAPI lookup query — name + set + number.
 * The matcher (matchReefRow) does the precision work, not the query:
 * search returns up to 20 rows and the first row is often the wrong
 * print (German print, World Championship promo), so it is never taken
 * blindly.
 */
export function buildReefSearchQuery(card: PublicCard): string {
  return `${searchCardName(card)} ${asciiWords(card.setName)} ${card.number}`.replace(/\s+/g, " ").trim();
}

export type ReefSearchRow = {
  cardId: string;
  name: string;
  set: string | null;
  number: string;
  variety: string | null;
  subject: string | null;
  /** All-graders total — NOT the total for any one grader. */
  popTotal: number | null;
  inGrade: { gradeKey: string; altValue: number | null; pop: number | null } | null;
};

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** Pure: parse a POST /altxyz/v1/search response into its rows. */
export function parseReefSearchResponse(payload: unknown): ReefSearchRow[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as Record<string, unknown>;
  const data = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : {};
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return rows
    .map((entry) => {
      const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      const cardId = asString(item.card_id);
      if (!cardId) return null;
      const inGradeRaw = item.in_grade && typeof item.in_grade === "object" ? (item.in_grade as Record<string, unknown>) : null;
      return {
        cardId,
        name: asString(item.name) ?? "",
        set: asString(item.set),
        number: asString(item.number) ?? "",
        variety: asString(item.variety),
        subject: asString(item.subject),
        popTotal: asNumber(item.pop),
        inGrade: inGradeRaw
          ? { gradeKey: asString(inGradeRaw.grade_key) ?? "", altValue: asNumber(inGradeRaw.alt_value), pop: asNumber(inGradeRaw.pop) }
          : null,
      } as ReefSearchRow;
    })
    .filter((row): row is ReefSearchRow => row !== null);
}

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9' ]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

/**
 * Pure: pick the search row for a catalog card. Same rule as the PSA
 * matcher: the number must match (leading zeros stripped); among
 * number matches prefer the subject/name carrying the card's name
 * tokens, then a variety mentioning the requested finish. A search with
 * no number match is the wrong card.
 */
export function matchReefRow(
  card: PublicCard,
  rows: ReefSearchRow[],
  finish: "normal" | "holo" | "reverse" | null,
): ReefSearchRow | null {
  const wantedNumber = normalizeCardNumber(card.number);
  const tokens = nameTokens(searchCardName(card));
  const numbered = rows.filter((row) => normalizeCardNumber(row.number) === wantedNumber);
  if (numbered.length === 0) return null;
  const score = (row: ReefSearchRow): number => {
    const haystack = `${row.subject ?? ""} ${row.name}`.toLowerCase();
    let points = tokens.filter((token) => haystack.includes(token)).length;
    const variety = `${row.variety ?? ""} ${row.name}`.toLowerCase();
    if (finish === "reverse" && /reverse/.test(variety)) points += 2;
    if (finish === "holo" && /holo/.test(variety)) points += 2;
    if (finish === "normal" && !/holo|reverse/.test(variety)) points += 1;
    return points;
  };
  return [...numbered].sort((a, b) => score(b) - score(a))[0] ?? null;
}

export type ReefPopRow = {
  company: string;
  gradeNumber: number | null;
  /** "BGS 10 Black Label", "CGC 10 Pristine", "PSA 8" ... */
  grade: string;
  /** "BGS-BL", "CGC-PRI", "PSA-8" ... */
  gradeKey: string;
  pop: number;
};

export type ReefCard = {
  cardId: string;
  name: string;
  url: string | null;
  /** All-graders total — NOT the total for any one grader. */
  popTotal: number | null;
  population: ReefPopRow[];
};

/** Pure: parse a POST /altxyz/v1/card response. Missing population parses to an empty ladder, never to zeros. */
export function parseReefCardResponse(payload: unknown): ReefCard | null {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as Record<string, unknown>;
  if (root.ok !== true) return null;
  const data = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : {};
  const cardRaw = data.card && typeof data.card === "object" ? (data.card as Record<string, unknown>) : null;
  if (!cardRaw) return null;
  const cardId = asString(cardRaw.card_id);
  if (!cardId) return null;
  const populationRaw = Array.isArray(cardRaw.population) ? cardRaw.population : [];
  const population: ReefPopRow[] = populationRaw
    .map((entry) => {
      const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      const company = asString(item.grading_company);
      const grade = asString(item.grade);
      const gradeKey = asString(item.grade_key);
      const pop = asNumber(item.pop);
      if (!company || !grade || !gradeKey || pop == null || pop < 0) return null;
      return { company, gradeNumber: asNumber(item.grade_number), grade, gradeKey, pop } as ReefPopRow;
    })
    .filter((row): row is ReefPopRow => row !== null);
  return {
    cardId,
    name: asString(cardRaw.name) ?? "",
    url: asString(cardRaw.url),
    popTotal: asNumber(cardRaw.pop_total),
    population,
  };
}

type ReefApiFetch = (action: "search" | "card", payload: Record<string, unknown>) => Promise<unknown>;

/** The real fetcher: one POST with the key in x-api-key, redirects refused. */
async function fetchReefApi(action: "search" | "card", payload: Record<string, unknown>): Promise<unknown> {
  const key = process.env.REEFAPI_KEY?.trim();
  if (!key) return null;
  try {
    const response = await fetch(`${REEFAPI_BASE}/altxyz/v1/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "user-agent": "Charsi/1.0" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
      redirect: "error",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as unknown;
    await recordApiUsage("reefapi", 1);
    return data;
  } catch {
    return null;
  }
}

export type ReefApiDeps = {
  /** Override for tests — defaults to the live client. */
  fetchApi?: ReefApiFetch;
};

/**
 * Resolve a catalog card to its ReefAPI (Alt) card id. Null when the key
 * is unset, the search fails, or no row carries the card's number.
 */
export async function lookupReefCard(card: PublicCard, finish: "normal" | "holo" | "reverse" | null, deps: ReefApiDeps = {}): Promise<ReefSearchRow | null> {
  if (!reefApiConfigured() && !deps.fetchApi) return null;
  const fetchApi = deps.fetchApi ?? fetchReefApi;
  const payload = await fetchApi("search", { query: buildReefSearchQuery(card) });
  return matchReefRow(card, parseReefSearchResponse(payload), finish);
}

/**
 * Read one card's full population ladder. `grade` ("BGS 8") is passed
 * through when the ask names one — the probe that returned the ladder
 * carried one — and omitted otherwise. Null when it cannot be read.
 */
export async function fetchReefCard(cardId: string, grade: string | null, deps: ReefApiDeps = {}): Promise<ReefCard | null> {
  if (!reefApiConfigured() && !deps.fetchApi) return null;
  const fetchApi = deps.fetchApi ?? fetchReefApi;
  const payload: Record<string, unknown> = { card_id: cardId };
  if (grade) payload.grade = grade;
  return parseReefCardResponse(await fetchApi("card", payload));
}
