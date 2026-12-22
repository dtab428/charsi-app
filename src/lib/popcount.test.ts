import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchLookupResult, parseLookupResponse, parsePopulationResponse } from "./compsapi";
import {
  displayGradeLabel,
  effectivePopGrade,
  gradeLadder,
  gradeRank,
  gradeStats,
  parsePopGrader,
  reefGradesForGrader,
  runPopcountLookup,
  type PopcountDeps,
} from "./popcount";
import { isCacheFresh, type PopCacheRow } from "./popcount-cache";
import { matchReefRow, parseReefCardResponse, parseReefSearchResponse } from "./reefapi";
import { getCatalog, toPublic } from "./catalog";
import type { PublicCard } from "./types";

// /popcount (slice 4). Parsers and grade math run on fixtures copied
// from live provider answers (Dec 22): the CompsAPI lookup + population
// for Karen's Umbreon spec 1798133, and the ReefAPI search + card for
// the same card. No network is involved in these tests.

const KARENS_UMBREON = (() => {
  const catalog = getCatalog();
  const raw = catalog.cards.find((card) => card.id === "ja-VS1-091") ?? catalog.cards.find((card) => /karen's umbreon/i.test(card.name));
  if (!raw) throw new Error("Karen's Umbreon is not in the test catalog");
  return toPublic(catalog, raw);
})();

const LOOKUP_FIXTURE = {
  ok: true,
  query: "karen's umbreon vs 91",
  count: 5,
  results: [
    { spec_id: 1798133, subject: "Karen's Umbreon-Holo", year: "2001", set: "Pokemon Japanese VS", number: "091", variety: "1st Edition", category: "Tcg Cards", url: "https://www.psacard.com/spec/psa/1798133", set_id: 63661 },
    { spec_id: 1813160, subject: "Karen's Rapidash", year: "2001", set: "Pokemon Japanese VS", number: "087", variety: "1st Edition", category: "Tcg Cards", url: "https://www.psacard.com/spec/psa/1813160", set_id: 63661 },
    { spec_id: 1825362, subject: "Karen's Flareon", year: "2001", set: "Pokemon Japanese VS", number: "089", variety: "1st Edition", category: "Tcg Cards", url: "https://www.psacard.com/spec/psa/1825362", set_id: 63661 },
  ],
  source: "psa",
};

const POPULATION_FIXTURE = {
  ok: true,
  spec_id: "1798133",
  source: "psa",
  gem_rate: 23.89,
  total_graded: 4106,
  grades: {
    authentic: { graded: 2, qualifier: 0, total: 2 },
    "1": { graded: 79, qualifier: 0, total: 79 },
    "2": { graded: 33, qualifier: 0, total: 33 },
    "2.5": { graded: 1, qualifier: 0, total: 1 },
    "3": { graded: 61, qualifier: 0, total: 61 },
    "4": { graded: 142, qualifier: 0, total: 142 },
    "5": { graded: 239, qualifier: 0, total: 239 },
    "5.5": { graded: 1, qualifier: 0, total: 1 },
    "6": { graded: 371, qualifier: 0, total: 371 },
    "6.5": { graded: 2, qualifier: 0, total: 2 },
    "7": { graded: 439, qualifier: 0, total: 439 },
    "8": { graded: 713, qualifier: 0, total: 713 },
    "8.5": { graded: 5, qualifier: 0, total: 5 },
    "9": { graded: 1037, qualifier: 0, total: 1037 },
    "10": { graded: 981, qualifier: 0, total: 981 },
  },
  has_dual_graded: true,
  psa_spec_url: "https://www.psacard.com/spec/psa/1798133",
  set_id: 63661,
  set_name: "Pokemon Japanese VS",
  set_url: "https://www.psacard.com/pop/tcg-cards/2001/pokemon-japanese-vs/63661",
};

const REEF_SEARCH_FIXTURE = {
  ok: true,
  data: {
    rows: [
      {
        card_id: "32e7ba64-4b4e-49fc-9aa2-1bbda3253b60",
        name: "2001 Pokemon Vs Japanese 1st Edition Holo Karen's Umbreon #091",
        year: 2001,
        set: "Pokemon Vs Japanese",
        number: "091",
        variety: "1st Edition Holo",
        subject: "Karen's Umbreon",
        category: "pokemon",
        pop: 4823,
        in_grade: { grade: "PSA 8", grade_key: "PSA-8", alt_value: 2784.02, pop: 713 },
      },
    ],
  },
};

const REEF_CARD_FIXTURE = {
  ok: true,
  data: {
    card: {
      card_id: "32e7ba64-4b4e-49fc-9aa2-1bbda3253b60",
      name: "2001 Pokemon Vs Japanese 1st Edition Holo Karen's Umbreon #091",
      year: 2001,
      set: "Pokemon Vs Japanese",
      number: "091",
      variety: "1st Edition Holo",
      subject: "Karen's Umbreon",
      url: "https://alt.xyz/research/32e7ba64-4b4e-49fc-9aa2-1bbda3253b60",
      pop_total: 4823,
      population: [
        { grading_company: "BGS", grade_number: 10.5, grade: "BGS 10 Black Label", grade_key: "BGS-BL", pop: 2 },
        { grading_company: "BGS", grade_number: 10.0, grade: "BGS 10", grade_key: "BGS-10", pop: 5 },
        { grading_company: "BGS", grade_number: 9.5, grade: "BGS 9.5", grade_key: "BGS-9.5", pop: 74 },
        { grading_company: "BGS", grade_number: 9.0, grade: "BGS 9", grade_key: "BGS-9", pop: 105 },
        { grading_company: "BGS", grade_number: 8.5, grade: "BGS 8.5", grade_key: "BGS-8.5", pop: 71 },
        { grading_company: "BGS", grade_number: 8.0, grade: "BGS 8", grade_key: "BGS-8", pop: 45 },
        { grading_company: "BGS", grade_number: 7.5, grade: "BGS 7.5", grade_key: "BGS-7.5", pop: 37 },
        { grading_company: "BGS", grade_number: 7.0, grade: "BGS 7", grade_key: "BGS-7", pop: 24 },
        { grading_company: "BGS", grade_number: 6.5, grade: "BGS 6.5", grade_key: "BGS-6.5", pop: 13 },
        { grading_company: "BGS", grade_number: 6.0, grade: "BGS 6", grade_key: "BGS-6", pop: 9 },
        { grading_company: "BGS", grade_number: 5.5, grade: "BGS 5.5", grade_key: "BGS-5.5", pop: 4 },
        { grading_company: "BGS", grade_number: 5.0, grade: "BGS 5", grade_key: "BGS-5", pop: 3 },
        { grading_company: "BGS", grade_number: 4.5, grade: "BGS 4.5", grade_key: "BGS-4.5", pop: 4 },
        { grading_company: "BGS", grade_number: 4.0, grade: "BGS 4", grade_key: "BGS-4", pop: 3 },
        { grading_company: "BGS", grade_number: 3.5, grade: "BGS 3.5", grade_key: "BGS-3.5", pop: 2 },
        { grading_company: "BGS", grade_number: 3.0, grade: "BGS 3", grade_key: "BGS-3", pop: 0 },
        { grading_company: "CGC", grade_number: 10.5, grade: "CGC 10 Pristine", grade_key: "CGC-PRI", pop: 6 },
        { grading_company: "CGC", grade_number: 10.0, grade: "CGC 10", grade_key: "CGC-10", pop: 18 },
        { grading_company: "CGC", grade_number: 9.5, grade: "CGC 9.5", grade_key: "CGC-9.5", pop: 5 },
        { grading_company: "PSA", grade_number: 8.0, grade: "PSA 8", grade_key: "PSA-8", pop: 713 },
        { grading_company: "PSA", grade_number: 9.0, grade: "PSA 9", grade_key: "PSA-9", pop: 1037 },
        { grading_company: "PSA", grade_number: 10.0, grade: "PSA 10", grade_key: "PSA-10", pop: 981 },
      ],
    },
  },
};

describe("parsePopGrader", () => {
  it("parses all four graders and rejects the rest", () => {
    assert.equal(parsePopGrader("PSA"), "PSA");
    assert.equal(parsePopGrader("bgs"), "BGS");
    assert.equal(parsePopGrader("CGC"), "CGC");
    assert.equal(parsePopGrader("sgc"), "SGC");
    assert.equal(parsePopGrader("TAG"), null);
    assert.equal(parsePopGrader(""), null);
  });
});

describe("effectivePopGrade", () => {
  it("overrides the grade company with the grader, and raw stays ungraded", () => {
    assert.deepEqual(effectivePopGrade({ company: "PSA", grade: "8" }, "BGS"), { company: "BGS", grade: "8" });
    assert.equal(effectivePopGrade("raw", "BGS"), null);
    assert.equal(effectivePopGrade(null, "PSA"), null);
  });
});

describe("CompsAPI lookup", () => {
  it("parses the lookup response and matches by number, not by row order", () => {
    const results = parseLookupResponse(LOOKUP_FIXTURE);
    assert.equal(results.length, 3);
    const match = matchLookupResult(KARENS_UMBREON, results, "holo");
    assert.ok(match);
    assert.equal(match.specId, 1798133);
    assert.equal(match.number, "091");
  });

  it("rejects a lookup with no number match instead of returning a set-mate", () => {
    const other: PublicCard = { ...KARENS_UMBREON, number: "999" };
    assert.equal(matchLookupResult(other, parseLookupResponse(LOOKUP_FIXTURE), null), null);
  });
});

describe("CompsAPI population", () => {
  it("parses the live Karen's Umbreon census", () => {
    const pop = parsePopulationResponse(POPULATION_FIXTURE);
    assert.ok(pop);
    assert.equal(pop.totalGraded, 4106);
    assert.equal(pop.gemRate, 23.89);
    assert.equal(pop.grades["8"], 713);
    assert.equal(pop.grades["9"], 1037);
    assert.equal(pop.grades["10"], 981);
  });

  it("treats an ok:false answer as unavailable, never as zero", () => {
    assert.equal(parsePopulationResponse({ ok: false, error: "psa_unavailable" }), null);
    assert.equal(parsePopulationResponse(null), null);
  });
});

describe("gradeStats", () => {
  it("counts at, higher, and share for PSA 8 of Karen's Umbreon", () => {
    const pop = parsePopulationResponse(POPULATION_FIXTURE);
    assert.ok(pop);
    const stats = gradeStats(pop.grades, { company: "PSA", grade: "8" });
    assert.equal(stats.at, 713);
    assert.equal(stats.higher, 5 + 1037 + 981);
    assert.equal(stats.total, 4106);
    assert.ok(Math.abs(stats.sharePct - (713 / 4106) * 100) < 0.01);
  });

  it("ranks Black Label and Pristine above 10, authentic below 1", () => {
    assert.ok(gradeRank("BL") > gradeRank("10"));
    assert.ok(gradeRank("PRI") > gradeRank("10"));
    assert.ok(gradeRank("authentic") < gradeRank("1"));
    assert.equal(gradeRank("8.5"), 8.5);
    assert.equal(displayGradeLabel("BL"), "10 Black Label");
    assert.equal(displayGradeLabel("PRI"), "10 Pristine");
  });

  it("orders the ladder highest first", () => {
    const pop = parsePopulationResponse(POPULATION_FIXTURE);
    assert.ok(pop);
    const ladder = gradeLadder(pop.grades);
    assert.equal(ladder[0]?.label, "10");
    assert.equal(ladder[1]?.label, "9");
    assert.equal(ladder[2]?.label, "8.5");
    assert.equal(ladder[ladder.length - 1]?.label, "authentic");
  });
});

describe("ReefAPI", () => {
  it("parses search rows and matches by number, never the first row blindly", () => {
    const rows = parseReefSearchResponse(REEF_SEARCH_FIXTURE);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.cardId, "32e7ba64-4b4e-49fc-9aa2-1bbda3253b60");
    assert.equal(rows[0]?.inGrade?.pop, 713);
    const match = matchReefRow(KARENS_UMBREON, rows, "holo");
    assert.ok(match);
    assert.equal(match.number, "091");
  });

  it("sums one grader's ladder only — never pop_total", () => {
    const card = parseReefCardResponse(REEF_CARD_FIXTURE);
    assert.ok(card);
    const bgs = reefGradesForGrader(card.population, "BGS");
    assert.equal(bgs["8"], 45);
    assert.equal(bgs["BL"], 2);
    assert.equal(
      Object.values(bgs).reduce((sum, count) => sum + count, 0),
      401,
    );
    const psa = reefGradesForGrader(card.population, "PSA");
    assert.equal(psa["8"], 713);
    // The all-graders total (4823) is not any one grader's total.
    assert.notEqual(
      Object.values(bgs).reduce((sum, count) => sum + count, 0),
      card.popTotal,
    );
  });
});

describe("isCacheFresh", () => {
  const row = (fetchedAt: string): PopCacheRow => ({
    cardId: "x",
    grader: "PSA",
    specId: "1",
    totalGraded: 100,
    gemRate: 20,
    grades: { "8": 10 },
    source: "compsapi",
    sourceUrl: null,
    fetchedAt,
  });
  it("is fresh inside 30 days and stale after", () => {
    assert.equal(isCacheFresh(row(new Date().toISOString())), true);
    assert.equal(isCacheFresh(row(new Date(Date.now() - 29 * 86400_000).toISOString())), true);
    assert.equal(isCacheFresh(row(new Date(Date.now() - 31 * 86400_000).toISOString())), false);
  });
});

describe("runPopcountLookup", () => {
  it("answers PSA 8 from a fresh cache row with zero provider calls", async () => {
    let providerCalls = 0;
    const deps: PopcountDeps = {
      lookupPsa: async () => {
        providerCalls += 1;
        return null;
      },
      fetchPsaPop: async () => {
        providerCalls += 1;
        return null;
      },
      readCache: async () => ({
        cardId: KARENS_UMBREON.id,
        grader: "PSA",
        specId: "1798133",
        totalGraded: 4106,
        gemRate: 23.89,
        grades: { "8": 713, "9": 1037, "10": 981 },
        source: "compsapi",
        sourceUrl: "https://www.psacard.com/spec/psa/1798133",
        fetchedAt: new Date().toISOString(),
      }),
      writeCache: async () => true,
    };
    const result = await runPopcountLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, "PSA", deps);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(providerCalls, 0);
    assert.equal(result.report?.totalGraded, 4106);
    assert.equal(result.report?.cached, true);
  });

  it("fetches live on a cache miss and stores the row", async () => {
    // Holder object, not a `let`: narrowing a `let` assigned inside a
    // closure collapses to `never` after `assert.ok`, the holder keeps
    // the row readable.
    const stored: { row: Omit<PopCacheRow, "fetchedAt"> | null } = { row: null };
    const deps: PopcountDeps = {
      lookupPsa: async () => ({ specId: 1798133, subject: "Karen's Umbreon-Holo", year: "2001", set: "Pokemon Japanese VS", number: "091", variety: "1st Edition", setId: 63661, url: "https://www.psacard.com/spec/psa/1798133" }),
      fetchPsaPop: async () => parsePopulationResponse(POPULATION_FIXTURE),
      readCache: async () => null,
      writeCache: async (row) => {
        stored.row = row;
        return true;
      },
    };
    const result = await runPopcountLookup("Karen's Umbreon", { company: "PSA", grade: "8" }, "PSA", deps);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.report?.totalGraded, 4106);
    assert.equal(result.report?.cached, false);
    assert.ok(stored.row);
    assert.equal(stored.row.totalGraded, 4106);
  });

  it("answers BGS from ReefAPI with the grader's own total", async () => {
    const deps: PopcountDeps = {
      lookupReef: async () => parseReefSearchResponse(REEF_SEARCH_FIXTURE)[0] ?? null,
      fetchReef: async () => parseReefCardResponse(REEF_CARD_FIXTURE),
      readCache: async () => null,
      writeCache: async () => true,
    };
    const result = await runPopcountLookup("Karen's Umbreon", { company: "BGS", grade: "8" }, "BGS", deps);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.report?.totalGraded, 401);
    assert.equal(result.report?.grades["8"], 45);
    assert.equal(result.report?.source, "reefapi");
  });

  it("answers report:null when the provider has no census, never a fabricated number", async () => {
    const deps: PopcountDeps = {
      lookupPsa: async () => null,
      readCache: async () => null,
      writeCache: async () => true,
    };
    const result = await runPopcountLookup("Karen's Umbreon", null, "PSA", deps);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.report, null);
    assert.equal(result.configured, true);
  });
});
