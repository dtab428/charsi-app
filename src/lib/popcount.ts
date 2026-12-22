import { compsApiConfigured, fetchPsaPopulation, lookupPsaSpec } from "./compsapi";
import { cardSummary, resolveCardQuery, type CardSummary } from "./discord-commands";
import { getCachedPop, isCacheFresh, storeCachedPop, type PopCacheRow } from "./popcount-cache";
import { fetchReefCard, lookupReefCard, reefApiConfigured, type ReefPopRow } from "./reefapi";
import { withTimeout } from "./timeout";
import type { GradeAsk } from "./listing-match";
import type { PublicCard } from "./types";

/**
 * /popcount command logic (slice 4, popcount half). Server-only: the
 * interaction handler calls these — no card logic lives in the Discord
 * transport layer, and no Discord type appears here.
 *
 * Sources (Dec 22 research):
 * - PSA: CompsAPI /v1/lookup + /v1/population. The PSA Cert API is NOT
 *   used — its license forbids caching pop data, and it needs a cert
 *   number per lookup anyway.
 * - BGS / CGC / SGC: ReefAPI search + card, one call covering all four
 *   graders. Per-grader totals are summed from the population ladder —
 *   the row/card `pop_total` is all-graders and must never be shown as
 *   one grader's total (live check Dec 22: Karen's Umbreon pop_total
 *   4823 vs PSA total 4106).
 * - TAG: not built — no CompSniper connector, key, or helper exists.
 *
 * Pop numbers are NEVER fed to the LLM (PSA-terms pattern, same as the
 * /ask PSA bypass): this module returns numbers, the embed builder
 * formats them, and nothing here touches Gemini.
 *
 * Deadlines: the whole live provider sequence (lookup + population, or
 * search + card) runs under one 10s budget inside the route's 12s
 * overall deadline. ReefAPI's card call took ~6s live on Dec 22, so a
 * per-call 5s stage budget would trip on a cold call — the shared
 * budget is the fix. Cached rows (30-day TTL) skip the live calls
 * entirely, so the slow path only happens once per card per month.
 */

export type PopGrader = "PSA" | "BGS" | "CGC" | "SGC";

export function parsePopGrader(value: unknown): PopGrader | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  if (upper === "PSA" || upper === "BGS" || upper === "CGC" || upper === "SGC") return upper;
  return null;
}

/**
 * Pure: the grade a popcount lookup actually queries. A grader option
 * overrides the company of a given grade ("8" + BGS → BGS 8); a bare
 * grader with no grade stays null so the caller shows the full ladder.
 */
export function effectivePopGrade(grade: GradeAsk | "raw" | null, grader: PopGrader): GradeAsk | null {
  if (grade === "raw" || grade === null) return null;
  return { company: grader, grade: grade.grade };
}

/** One grader's population report for one card. */
export type PopReport = {
  grader: PopGrader;
  /** What the provider calls the card ("Karen's Umbreon-Holo", 1st Edition). Shown so a wrong-variety match is visible. */
  matchedName: string;
  specId: string | null;
  totalGraded: number;
  /** Share at PSA 10, percent — PSA only. */
  gemRate: number | null;
  /** Grade label -> total copies for this grader. */
  grades: Record<string, number>;
  source: "compsapi" | "reefapi";
  sourceUrl: string | null;
  fetchedAt: string;
  /** True when the report came from the cache, not a live call. */
  cached: boolean;
};

export type BotPopcountResult =
  | {
      ok: true;
      card: CardSummary;
      grader: PopGrader;
      grade: GradeAsk | null;
      finish: "normal" | "holo" | "reverse" | null;
      /** Null when the provider has no census for this card. */
      report: PopReport | null;
      configured: boolean;
    }
  | { ok: false; reason: "ambiguous" | "unmatched"; alternatives: CardSummary[]; finish: "normal" | "holo" | "reverse" | null };

/** Shared live-call budget for one popcount lookup (see header). */
const POPCOUNT_LIVE_TIMEOUT_MS = 10_000;

/** One terse log line per live fetch, so quota use is visible in Vercel logs. */
function logFetch(grader: PopGrader, cardId: string, source: string, cached: boolean): void {
  console.log(`[popcount] ${grader} card=${cardId} source=${source} cached=${cached}`);
}

/**
 * Pure: rank a grade label for "higher" math. Numeric labels rank by
 * number ("8.5" > "8"); BGS Black Label and CGC Pristine rank above 10
 * (10.5); "authentic" ranks below every numbered grade.
 */
export function gradeRank(label: string): number {
  const upper = label.trim().toUpperCase();
  if (upper === "BL" || upper === "PRI" || upper === "BLACK LABEL" || upper === "PRISTINE") return 10.5;
  if (upper === "AUTHENTIC" || upper === "AUTH") return 0;
  const numeric = Number.parseFloat(upper);
  return Number.isFinite(numeric) ? numeric : 0;
}

/** Display label for a grade key: "BL" reads as "10 Black Label", "PRI" as "10 Pristine". */
export function displayGradeLabel(label: string): string {
  const upper = label.trim().toUpperCase();
  if (upper === "BL") return "10 Black Label";
  if (upper === "PRI") return "10 Pristine";
  return label;
}

/**
 * Pure: the counts for one asked grade — at that grade, higher than it,
 * and its share of all graded. Never present a partial number as a
 * total: when the asked grade is absent from the ladder, `at` is 0 and
 * the caller says so rather than hiding the grade.
 */
export function gradeStats(grades: Record<string, number>, grade: GradeAsk): { at: number; higher: number; sharePct: number; total: number } {
  const total = Object.values(grades).reduce((sum, count) => sum + count, 0);
  const asked = grade.grade;
  const at = grades[asked] ?? 0;
  const rank = gradeRank(asked);
  const higher = Object.entries(grades)
    .filter(([label]) => gradeRank(label) > rank)
    .reduce((sum, [, count]) => sum + count, 0);
  return { at, higher, sharePct: total > 0 ? (at / total) * 100 : 0, total };
}

/**
 * Pure: the ladder for a no-grade answer — every label with copies,
 * highest grade first, "authentic" last. Capped at 15 lines so the
 * embed field stays well under Discord's 1024-character field cap.
 */
export function gradeLadder(grades: Record<string, number>): { label: string; total: number }[] {
  return Object.entries(grades)
    .filter(([, total]) => total > 0)
    .map(([label, total]) => ({ label, total }))
    .sort((a, b) => gradeRank(b.label) - gradeRank(a.label))
    .slice(0, 15);
}

export type PopcountDeps = {
  /** Override for tests — defaults to the live CompsAPI client. */
  lookupPsa?: typeof lookupPsaSpec;
  fetchPsaPop?: typeof fetchPsaPopulation;
  /** Override for tests — defaults to the live ReefAPI client. */
  lookupReef?: typeof lookupReefCard;
  fetchReef?: typeof fetchReefCard;
  /** Override for tests — defaults to the popcount_cache table. */
  readCache?: (cardId: string, grader: PopGrader) => Promise<PopCacheRow | null>;
  writeCache?: (row: Omit<PopCacheRow, "fetchedAt">) => Promise<boolean>;
};

function cacheToReport(row: PopCacheRow): PopReport {
  return {
    grader: row.grader,
    matchedName: "",
    specId: row.specId,
    totalGraded: row.totalGraded,
    gemRate: row.gemRate,
    grades: row.grades,
    source: row.source,
    sourceUrl: row.sourceUrl,
    fetchedAt: row.fetchedAt,
    cached: true,
  };
}

/** Pure: one grader's ladder from ReefAPI's population array. Sums that grader's rows only — never pop_total. */
export function reefGradesForGrader(population: ReefPopRow[], grader: PopGrader): Record<string, number> {
  const grades: Record<string, number> = {};
  for (const row of population) {
    if (row.company.toUpperCase() !== grader) continue;
    const label = row.gradeKey.includes("-") ? (row.gradeKey.split("-").slice(1).join("-") || row.gradeKey) : row.gradeKey;
    grades[label] = (grades[label] ?? 0) + row.pop;
  }
  return grades;
}

/** Live PSA fetch: lookup then population, under the shared budget. Null when the provider has no census for this card. */
async function livePsaPop(card: PublicCard, finish: "normal" | "holo" | "reverse" | null, deps: PopcountDeps): Promise<PopReport | null> {
  const lookup = deps.lookupPsa ?? lookupPsaSpec;
  const fetchPop = deps.fetchPsaPop ?? fetchPsaPopulation;
  const match = await lookup(card, finish);
  if (!match) return null;
  const population = await fetchPop(match.specId);
  if (!population) return null;
  const matchedName = `${match.subject}${match.variety ? `, ${match.variety}` : ""}${match.set ? ` (${match.set})` : ""}`;
  return {
    grader: "PSA",
    matchedName,
    specId: String(match.specId),
    totalGraded: population.totalGraded,
    gemRate: population.gemRate,
    grades: population.grades,
    source: "compsapi",
    sourceUrl: population.psaSpecUrl ?? match.url,
    fetchedAt: new Date().toISOString(),
    cached: false,
  };
}

/** Live BGS/CGC/SGC fetch: search then card, under the shared budget. Null when the provider has no census for this card. */
async function liveReefPop(
  card: PublicCard,
  finish: "normal" | "holo" | "reverse" | null,
  grader: PopGrader,
  grade: GradeAsk | null,
  deps: PopcountDeps,
): Promise<PopReport | null> {
  const lookup = deps.lookupReef ?? lookupReefCard;
  const fetchCard = deps.fetchReef ?? fetchReefCard;
  const match = await lookup(card, finish);
  if (!match) return null;
  const reefGrade = grade ? `${grade.company} ${grade.grade}` : null;
  const reefCard = await fetchCard(match.cardId, reefGrade);
  if (!reefCard || reefCard.population.length === 0) return null;
  const grades = reefGradesForGrader(reefCard.population, grader);
  const totalGraded = Object.values(grades).reduce((sum, count) => sum + count, 0);
  if (totalGraded === 0) return null;
  const matchedName = reefCard.name || `${match.subject ?? ""}${match.variety ? `, ${match.variety}` : ""}`;
  return {
    grader,
    matchedName,
    specId: match.cardId,
    totalGraded,
    gemRate: null,
    grades,
    source: "reefapi",
    sourceUrl: reefCard.url,
    fetchedAt: new Date().toISOString(),
    cached: false,
  };
}

/**
 * /popcount for an already-resolved card. A fresh cached row answers
 * with zero provider calls; otherwise one live fetch runs under the
 * shared 10s budget and the result is stored best-effort. A missing
 * provider key answers configured: false; a card with no census
 * answers report: null — both honest, never a fabricated number.
 */
export async function runPopcountForCard(
  card: PublicCard,
  finish: "normal" | "holo" | "reverse" | null,
  grade: GradeAsk | "raw" | null,
  grader: PopGrader,
  deps: PopcountDeps = {},
): Promise<Extract<BotPopcountResult, { ok: true }>> {
  const effective = effectivePopGrade(grade, grader);
  const base = {
    ok: true as const,
    card: cardSummary(card),
    grader,
    grade: effective,
    finish,
    report: null as PopReport | null,
    configured: true,
  };
  const configured = grader === "PSA" ? compsApiConfigured() : reefApiConfigured();
  if (!configured && !deps.lookupPsa && !deps.lookupReef) return { ...base, configured: false };
  const readCache = deps.readCache ?? getCachedPop;
  const writeCache = deps.writeCache ?? storeCachedPop;
  let cached: PopCacheRow | null = null;
  try {
    cached = await withTimeout(readCache(card.id, grader), 5_000, "popcount cache");
  } catch {
    cached = null;
  }
  if (cached && isCacheFresh(cached)) {
    logFetch(grader, card.id, cached.source, true);
    return { ...base, report: cacheToReport(cached) };
  }
  let report: PopReport | null = null;
  try {
    report = await withTimeout(
      grader === "PSA" ? livePsaPop(card, finish, deps) : liveReefPop(card, finish, grader, effective, deps),
      POPCOUNT_LIVE_TIMEOUT_MS,
      "popcount live",
    );
  } catch {
    report = null;
  }
  if (!report) return { ...base, report: null };
  logFetch(grader, card.id, report.source, false);
  // Best-effort store: a failed cache write never fails the answer.
  // The cached row keeps the provider's matched name out — it is
  // re-derived from the live match on the next miss, and the embed
  // shows the card name when the report came from cache.
  try {
    await writeCache({
      cardId: card.id,
      grader,
      specId: report.specId,
      totalGraded: report.totalGraded,
      gemRate: report.gemRate,
      grades: report.grades,
      source: report.source,
      sourceUrl: report.sourceUrl,
    });
  } catch {
    // Cache store failed; the live answer still stands.
  }
  return { ...base, report };
}

/** /popcount for a query string: resolve first, then the lookup. The failure branch carries the finish so disambiguation can show it. */
export async function runPopcountLookup(
  query: string,
  grade: GradeAsk | "raw" | null,
  grader: PopGrader,
  deps: PopcountDeps = {},
): Promise<BotPopcountResult> {
  const resolved = resolveCardQuery(query);
  if (!resolved.card) {
    return {
      ok: false,
      reason: resolved.status === "ambiguous" ? "ambiguous" : "unmatched",
      alternatives: resolved.alternatives.map(cardSummary),
      finish: resolved.finish,
    };
  }
  return runPopcountForCard(resolved.card, resolved.finish, grade, grader, deps);
}
