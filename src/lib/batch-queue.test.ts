import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBatchQueue,
  cadenceTierForSeries,
  batchHeatScore,
  getSeriesRefreshStates,
  gradeFromScope,
  loadBatchQueueInputs,
  newestSoldAtSeen,
  nextDueSeries,
  orderQueuedSeries,
  parseSeriesKey,
  recordSeriesRefresh,
  seriesDue,
  seriesKeyFor,
  tailSeriesDueThisPass,
  type QueuedSeries,
  type SeriesVelocity,
} from "./batch-queue";
import {
  refreshEbaySalesForFavorites,
  refreshFreeLaneSalesForFavorites,
  refreshHouseSalesForFavorites,
} from "./sales-ingest";
import type { FavoritePrint } from "./price-history";
import type { CanonicalSale } from "./sales-adapters";
import type { IndexedCatalog } from "./catalog";

function favorite(overrides: Partial<FavoritePrint> = {}): FavoritePrint {
  return {
    key: "pop5-16::normal",
    cardId: "pop5-16",
    printSlug: "normal",
    grade: { company: "PSA", grade: "9" },
    gradeScope: "PSA-9",
    ...overrides,
  };
}

function queued(overrides: Partial<QueuedSeries> = {}): QueuedSeries {
  return {
    key: "pop5-16::normal",
    cardId: "pop5-16",
    printSlug: "normal",
    grade: { company: "PSA", grade: "9" },
    gradeScope: "PSA-9",
    setId: "pop5",
    seed: true,
    velocity30d: 0,
    medianCents: null,
    latestSoldAt: null,
    watchCount: 0,
    wiisRiser: false,
    wiisAccelerating: false,
    tier: "warm",
    refreshIntervalHours: 24 * 7,
    lastRefreshedAt: null,
    lastSoldAtSeen: null,
    refreshCount: 0,
    heat: 100,
    due: true,
    ...overrides,
  };
}

test("cadenceTierForSeries: hot by value, velocity, watches, or an accelerating riser", () => {
  const base = { medianCents: null, velocity30d: 0, watchCount: 0, wiisRiser: false, wiisAccelerating: false, seed: false };
  assert.equal(cadenceTierForSeries({ ...base, medianCents: 10_000 }), "hot");
  // $99.99 is below the hot floor but above the $25 warm floor: warm, never tail.
  assert.equal(cadenceTierForSeries({ ...base, medianCents: 9_999 }), "warm");
  assert.equal(cadenceTierForSeries({ ...base, velocity30d: 5 }), "hot");
  assert.equal(cadenceTierForSeries({ ...base, watchCount: 5 }), "hot");
  assert.equal(cadenceTierForSeries({ ...base, wiisAccelerating: true }), "hot");
});

test("cadenceTierForSeries: warm by value, velocity, watches, riser, or the seed floor", () => {
  const base = { medianCents: null, velocity30d: 0, watchCount: 0, wiisRiser: false, wiisAccelerating: false, seed: false };
  assert.equal(cadenceTierForSeries({ ...base, medianCents: 2_500 }), "warm");
  assert.equal(cadenceTierForSeries({ ...base, velocity30d: 2 }), "warm");
  assert.equal(cadenceTierForSeries({ ...base, watchCount: 2 }), "warm");
  assert.equal(cadenceTierForSeries({ ...base, wiisRiser: true }), "warm");
  // A seed series with no other signal is warm, never tail — pinned until velocity data exists.
  assert.equal(cadenceTierForSeries({ ...base, seed: true }), "warm");
});

test("cadenceTierForSeries: cold has some signal, tail has none (the sub-$100 tail)", () => {
  const base = { medianCents: null, velocity30d: 0, watchCount: 0, wiisRiser: false, wiisAccelerating: false, seed: false };
  assert.equal(cadenceTierForSeries(base), "tail");
  // Below the $25 warm floor but with a known median: cold, not tail.
  assert.equal(cadenceTierForSeries({ ...base, medianCents: 2_499 }), "cold");
  assert.equal(cadenceTierForSeries({ ...base, velocity30d: 1 }), "cold");
  assert.equal(cadenceTierForSeries({ ...base, watchCount: 1 }), "cold");
});

test("batchHeatScore: grade dominates value, velocity/watches/risers add on top", () => {
  const plain = { medianCents: null, velocity30d: 0, watchCount: 0, wiisRiser: false, wiisAccelerating: false };
  // A PSA 10 outranks a raw copy at any price — grade first, then value.
  assert.ok(batchHeatScore({ gradeScope: "PSA-10", ...plain }) > batchHeatScore({ gradeScope: "raw", ...plain, medianCents: 10_000_000 }));
  assert.ok(batchHeatScore({ gradeScope: "PSA-9", ...plain, velocity30d: 5 }) > batchHeatScore({ gradeScope: "PSA-9", ...plain }));
  assert.ok(batchHeatScore({ gradeScope: "PSA-9", ...plain, watchCount: 5 }) > batchHeatScore({ gradeScope: "PSA-9", ...plain }));
  assert.equal(
    batchHeatScore({ gradeScope: "PSA-9", ...plain, wiisAccelerating: true }) - batchHeatScore({ gradeScope: "PSA-9", ...plain, wiisRiser: true }),
    5,
  );
});

test("seriesDue: never refreshed is due; the tier interval gates the rest", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  assert.equal(seriesDue({ seriesKey: "a::normal::PSA-9", tier: "hot", lastRefreshedAt: null }, now), true);
  assert.equal(seriesDue({ seriesKey: "a::normal::PSA-9", tier: "hot", lastRefreshedAt: "2026-12-26T11:00:00.000Z" }, now), false);
  assert.equal(seriesDue({ seriesKey: "a::normal::PSA-9", tier: "hot", lastRefreshedAt: "2026-12-25T11:00:00.000Z" }, now), true);
  assert.equal(seriesDue({ seriesKey: "a::normal::PSA-9", tier: "warm", lastRefreshedAt: "2026-12-23T12:00:00.000Z" }, now), false);
  assert.equal(seriesDue({ seriesKey: "a::normal::PSA-9", tier: "warm", lastRefreshedAt: "2026-12-19T11:00:00.000Z" }, now), true);
  assert.equal(seriesDue({ seriesKey: "a::normal::PSA-9", tier: "hot", lastRefreshedAt: "not a date" }, now), true);
});

test("seriesDue: a tail series past its interval is due only in its sampled month slice", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const key = "fossil-4::normal::PSA-8";
  const sampled = tailSeriesDueThisPass(key, now);
  assert.equal(seriesDue({ seriesKey: key, tier: "tail", lastRefreshedAt: "2026-10-01T00:00:00.000Z" }, now), sampled);
  assert.equal(seriesDue({ seriesKey: key, tier: "tail", lastRefreshedAt: "2026-12-20T00:00:00.000Z" }, now), false);
});

test("tailSeriesDueThisPass is deterministic per series + month and spreads the tail", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const key = "fossil-4::normal::PSA-8";
  assert.equal(tailSeriesDueThisPass(key, now), tailSeriesDueThisPass(key, now));
  const due = Array.from({ length: 100 }, (_, i) => tailSeriesDueThisPass(`card-${i}::normal::PSA-8`, now)).filter(Boolean).length;
  assert.ok(due > 0 && due < 100, `expected a spread of due tail series, got ${due}/100`);
});

test("seriesKeyFor / parseSeriesKey round-trip, garbage returns null", () => {
  const key = seriesKeyFor("pop5-16::normal", "PSA-9");
  assert.equal(key, "pop5-16::normal::PSA-9");
  assert.deepEqual(parseSeriesKey(key), { printKey: "pop5-16::normal", gradeScope: "PSA-9" });
  assert.equal(parseSeriesKey("pop5-16::normal"), null);
  assert.equal(parseSeriesKey(""), null);
});

test("gradeFromScope reads graded scopes and nulls raw/sealed/junk", () => {
  assert.deepEqual(gradeFromScope("PSA-8"), { company: "PSA", grade: "8" });
  assert.deepEqual(gradeFromScope("BGS-9.5"), { company: "BGS", grade: "9.5" });
  assert.equal(gradeFromScope("raw"), null);
  assert.equal(gradeFromScope("sealed"), null);
  assert.equal(gradeFromScope("junk"), null);
});

test("newestSoldAtSeen takes the max date and ignores nulls and garbage", () => {
  assert.equal(newestSoldAtSeen(["2026-12-01T00:00:00.000Z", "2026-12-20T00:00:00.000Z", null]), "2026-12-20T00:00:00.000Z");
  assert.equal(newestSoldAtSeen([null, "not a date"]), null);
  assert.equal(newestSoldAtSeen([]), null);
});

test("orderQueuedSeries: seed first, then heat, then stalest — era is not a sort key", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const vintageCold = queued({ key: "fossil-4::normal", cardId: "fossil-4", setId: "fossil", seed: false, medianCents: 5_000, heat: 60, lastRefreshedAt: "2026-12-26T00:00:00.000Z" });
  const modernHot = queued({ key: "sv3pt5-151::normal", cardId: "sv3pt5-151", setId: "sv3pt5", seed: false, medianCents: 500_000, heat: 150, lastRefreshedAt: "2026-12-26T00:00:00.000Z" });
  const seed = queued({ heat: 100 });
  const ordered = orderQueuedSeries([vintageCold, modernHot, seed]);
  // Seed first despite lower heat; then the hot modern card beats the cold vintage one at the same grade.
  assert.deepEqual(
    ordered.map((series) => series.cardId),
    ["pop5-16", "sv3pt5-151", "fossil-4"],
  );
  assert.equal(nextDueSeries(ordered)?.cardId, "pop5-16");
  void now;
});

test("buildBatchQueue: favorites-only baseline keeps the seed pinned, velocity adds series, watches and risers boost", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const setIdByCard = new Map([
    ["pop5-16", "pop5"],
    ["fossil-4", "fossil"],
    ["ex8-22", "ex8"],
    ["new-card", "sv1"],
  ]);
  const velocity: SeriesVelocity[] = [
    { key: "ex8-22::reverse-holo", cardId: "ex8-22", printSlug: "reverse-holo", gradeScope: "PSA-9", velocity30d: 6, median30dCents: 500_000, latestSoldAt: "2026-12-20T00:00:00.000Z" },
  ];
  const queue = buildBatchQueue({
    favorites: [
      favorite(),
      favorite({ key: "fossil-4::normal", cardId: "fossil-4", printSlug: "normal", grade: { company: "PSA", grade: "8" }, gradeScope: "PSA-8" }),
    ],
    velocity,
    watchCounts: new Map([
      ["pop5-16", 3],
      ["fossil-4", 0],
    ]),
    risers: [
      { name: "New Card", number: "1", setName: "Set", rawPriceCents: 1_000, move1dPct: 50, move7dPct: 60, move30dPct: 70, volumePerYear: 200, accelerating: false, cardId: "new-card" },
    ],
    states: new Map(),
    setIdByCard,
    now,
  });
  // Four series: two favorites + one velocity-only + one riser-only raw series.
  assert.equal(queue.length, 4);
  // Both seed series (pop5-16, ex8-22) outrank the rest; ex8-22's velocity + value put it first.
  // Then the cold vintage favorite outranks the riser-only raw series on grade + value.
  assert.deepEqual(
    queue.map((series) => series.cardId),
    ["ex8-22", "pop5-16", "fossil-4", "new-card"],
  );
  assert.equal(queue[0]?.tier, "hot");
  assert.equal(queue[0]?.velocity30d, 6);
  assert.equal(queue[1]?.watchCount, 3);
  // The riser-only card entered as its raw series.
  const riserSeries = queue.find((series) => series.cardId === "new-card");
  assert.equal(riserSeries?.gradeScope, "raw");
  assert.equal(riserSeries?.wiisRiser, true);
  assert.equal(riserSeries?.tier, "warm");
  // The cold favorite is the tail: no value, no velocity, no watches.
  assert.equal(queue[2]?.tier, "tail");
  assert.ok(queue.every((series) => series.due));
});

test("buildBatchQueue: the watermark gates due-ness per tier", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const setIdByCard = new Map([["pop5-16", "pop5"]]);
  const queue = buildBatchQueue({
    favorites: [favorite()],
    velocity: [],
    watchCounts: new Map(),
    risers: [],
    states: new Map([
      [
        "pop5-16::normal::PSA-9",
        { seriesKey: "pop5-16::normal::PSA-9", lastRefreshedAt: "2026-12-26T11:00:00.000Z", lastSoldAtSeen: "2026-12-20T00:00:00.000Z", tier: "warm", refreshCount: 2, updatedAt: "2026-12-26T11:00:00.000Z" },
      ],
    ]),
    setIdByCard,
    now,
  });
  assert.equal(queue.length, 1);
  assert.equal(queue[0]?.due, false);
  assert.equal(queue[0]?.refreshCount, 2);
  assert.equal(nextDueSeries(queue), undefined);
});

test("buildBatchQueue: a series in favorites and velocity is one series, signals merged", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const queue = buildBatchQueue({
    favorites: [favorite()],
    velocity: [
      { key: "pop5-16::normal", cardId: "pop5-16", printSlug: "normal", gradeScope: "PSA-9", velocity30d: 3, median30dCents: 800_000, latestSoldAt: "2026-12-21T00:00:00.000Z" },
    ],
    watchCounts: new Map([["pop5-16", 1]]),
    risers: [],
    states: new Map(),
    setIdByCard: new Map([["pop5-16", "pop5"]]),
    now,
  });
  assert.equal(queue.length, 1);
  assert.equal(queue[0]?.velocity30d, 3);
  assert.equal(queue[0]?.medianCents, 800_000);
  assert.equal(queue[0]?.tier, "hot");
});

function dbNotSetupError(): Error {
  const error = new Error("relation does not exist");
  (error as { code?: string }).code = "42P01";
  return error;
}

test("getSeriesRefreshStates reads rows and degrades to empty on a missing table", async () => {
  const rows = [
    { series_key: "pop5-16::normal::PSA-9", last_refreshed_at: "2026-12-26T11:00:00.000Z", last_sold_at_seen: "2026-12-20T00:00:00.000Z", tier: "hot", refresh_count: 3, updated_at: "2026-12-26T11:00:00.000Z" },
    { series_key: "fossil-4::normal::PSA-8", last_refreshed_at: null, last_sold_at_seen: null, tier: "bogus", refresh_count: null, updated_at: null },
  ];
  const states = await getSeriesRefreshStates((async () => rows) as never);
  assert.equal(states.size, 2);
  assert.equal(states.get("pop5-16::normal::PSA-9")?.tier, "hot");
  assert.equal(states.get("pop5-16::normal::PSA-9")?.refreshCount, 3);
  // An unknown tier reads as cold, never throws.
  assert.equal(states.get("fossil-4::normal::PSA-8")?.tier, "cold");
  const missing = await getSeriesRefreshStates((async () => {
    throw dbNotSetupError();
  }) as never);
  assert.equal(missing.size, 0);
});

test("recordSeriesRefresh upserts and never rewinds coverage, and no-ops on a missing table", async () => {
  const seen: { sql: string; params: unknown[] }[] = [];
  const query = (async (sql: string, params: unknown[] = []) => {
    seen.push({ sql, params });
    if (sql.includes("SELECT last_sold_at_seen")) return [{ last_sold_at_seen: "2026-12-10T00:00:00.000Z" }];
    return [];
  }) as never;
  await recordSeriesRefresh("pop5-16::normal::PSA-9", { tier: "hot", lastSoldAtSeen: "2026-12-01T00:00:00.000Z" }, query);
  const insert = seen.find((call) => call.sql.includes("INSERT INTO series_refresh_state"));
  assert.ok(insert);
  assert.ok(insert?.sql.includes("ON CONFLICT (series_key)"));
  // The older coverage date did not rewind the watermark.
  assert.equal(insert?.params[2], "2026-12-10T00:00:00.000Z");
  assert.equal(insert?.params[3], "hot");
  // A newer date advances it.
  seen.length = 0;
  const queryNewer = (async (sql: string, params: unknown[] = []) => {
    seen.push({ sql, params });
    if (sql.includes("SELECT last_sold_at_seen")) return [{ last_sold_at_seen: "2026-12-10T00:00:00.000Z" }];
    return [];
  }) as never;
  await recordSeriesRefresh("pop5-16::normal::PSA-9", { tier: "hot", lastSoldAtSeen: "2026-12-20T00:00:00.000Z" }, queryNewer);
  assert.equal(seen.find((call) => call.sql.includes("INSERT INTO series_refresh_state"))?.params[2], "2026-12-20T00:00:00.000Z");
  // Missing table: silent no-op, never throws.
  await recordSeriesRefresh(
    "pop5-16::normal::PSA-9",
    { tier: "hot" },
    (async () => {
      throw dbNotSetupError();
    }) as never,
  );
});

test("loadBatchQueueInputs merges favorites, velocity, watches, and risers — and degrades when tables are missing", async () => {
  const catalog = {
    cards: [
      { id: "pop5-16", name: "Espeon ☆", num: "16", set: "pop5" },
      { id: "fossil-4", name: "Dragonite", num: "4", set: "fossil" },
    ],
    sets: new Map([
      ["pop5", { id: "pop5", name: "POP Series 5" }],
      ["fossil", { id: "fossil", name: "Fossil" }],
    ]),
    aliases: [],
    tokenIndex: new Map(),
    dictionary: new Map(),
    setIndex: new Map(),
  } as unknown as IndexedCatalog;
  const entries = [
    { cardId: "pop5-16", printing: "normal", kind: "graded", company: "PSA", grade: "9" },
    { cardId: "pop5-16", printing: "normal", kind: "graded", company: "PSA", grade: "9" },
    { cardId: "fossil-4", printing: "normal", kind: "graded", company: "PSA", grade: "8" },
  ] as never;
  const query = (async (sql: string) => {
    if (sql.includes("FROM price_sales")) {
      return [{ print_key: "pop5-16::normal", grade_scope: "PSA-9", card_id: "pop5-16", velocity_30d: 3, median_30d_cents: 800_000, latest_sold_at: "2026-12-21T00:00:00.000Z" }];
    }
    if (sql.includes("FROM saved_searches")) return [{ card_id: "pop5-16", n: 2 }];
    if (sql.includes("FROM series_refresh_state")) return [];
    throw new Error(`unexpected query: ${sql}`);
  }) as never;
  const input = await loadBatchQueueInputs({
    query,
    catalog,
    listWishlists: async () => [{ userId: "u1", entries }],
    fetchRisers: async () => [
      { name: "Dragonite", number: "4", setName: "Fossil", rawPriceCents: 50_000, move1dPct: 40, move7dPct: 50, move30dPct: 60, volumePerYear: 300, accelerating: false, cardId: "fossil-4" },
    ],
    now: new Date("2026-12-26T12:00:00.000Z"),
  });
  assert.equal(input.favorites.length, 2);
  assert.equal(input.velocity.length, 1);
  // Wishlist entries (2 for Espeon) + saved searches (2) = 4 watches.
  assert.equal(input.watchCounts.get("pop5-16"), 4);
  assert.equal(input.risers.length, 1);
  assert.equal(input.setIdByCard.get("pop5-16"), "pop5");
  // Missing tables degrade to empty instead of failing the tick.
  const degraded = await loadBatchQueueInputs({
    query: (async () => {
      throw dbNotSetupError();
    }) as never,
    catalog,
    listWishlists: async () => [{ userId: "u1", entries }],
    fetchRisers: async () => [],
    now: new Date("2026-12-26T12:00:00.000Z"),
  });
  assert.equal(degraded.favorites.length, 2);
  assert.deepEqual(degraded.velocity, []);
  assert.equal(degraded.watchCounts.get("pop5-16"), 2);
});

function ebaySale(overrides: Partial<CanonicalSale> = {}): CanonicalSale {
  return {
    itemId: "ebay:123456789012",
    source: "ebay",
    saleType: null,
    hammerPriceCents: 850_000,
    buyerPremiumCents: null,
    allInPriceCents: 850_000,
    isGraded: true,
    grader: "PSA",
    grade: "9",
    conditionRaw: null,
    certNumber: null,
    certMissing: true,
    bidCount: null,
    soldAt: "2026-12-20T00:00:00.000Z",
    sourceUrl: "https://www.ebay.com/itm/123456789012",
    listingTitleRaw: "Espeon Gold Star PSA 9",
    flags: [],
    tier: null,
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
    provenance: "collector",
    ...overrides,
  };
}

function twoSeriesQueue(now: Date): QueuedSeries[] {
  return buildBatchQueue({
    favorites: [
      favorite(),
      favorite({ key: "fossil-4::normal", cardId: "fossil-4", printSlug: "normal", grade: { company: "PSA", grade: "8" }, gradeScope: "PSA-8" }),
    ],
    velocity: [],
    watchCounts: new Map(),
    risers: [],
    states: new Map(),
    setIdByCard: new Map([
      ["pop5-16", "pop5"],
      ["fossil-4", "fossil"],
    ]),
    now,
  });
}

test("refreshFreeLaneSalesForFavorites fetches the hottest due series and stamps the watermark", async () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const queue = twoSeriesQueue(now);
  const fetchedCards: string[] = [];
  const stored: CanonicalSale[] = [];
  const summary = await refreshFreeLaneSalesForFavorites({
    queue,
    fetchFreeLane: (async (card: { id: string }) => {
      fetchedCards.push(card.id);
      return { sales: [ebaySale()], perSource: [], walled: false };
    }) as never,
    certDeps: { delayMs: 0, fetchPage: async () => ({ ok: false, status: 0, text: async () => "" }) },
    store: (async (_key: string, _scope: string, _cardId: string, sales: CanonicalSale[]) => {
      stored.push(...sales);
      return { stored: sales.length, dropped: 0, perSource: { ebay: sales.length } };
    }) as never,
  });
  assert.equal(summary.refreshed, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.seriesKey, "pop5-16::normal::PSA-9");
  assert.deepEqual(fetchedCards, ["pop5-16"]);
  assert.equal(summary.counts.stored, 1);
  assert.equal(summary.counts.newestSoldAt, "2026-12-20T00:00:00.000Z");
});

test("refreshFreeLaneSalesForFavorites refreshes nothing when nothing is due", async () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const queue = buildBatchQueue({
    favorites: [favorite()],
    velocity: [],
    watchCounts: new Map(),
    risers: [],
    states: new Map([
      [
        "pop5-16::normal::PSA-9",
        { seriesKey: "pop5-16::normal::PSA-9", lastRefreshedAt: "2026-12-26T11:00:00.000Z", lastSoldAtSeen: null, tier: "warm", refreshCount: 1, updatedAt: "2026-12-26T11:00:00.000Z" },
      ],
    ]),
    setIdByCard: new Map([["pop5-16", "pop5"]]),
    now,
  });
  let fetched = 0;
  const summary = await refreshFreeLaneSalesForFavorites({
    queue,
    fetchFreeLane: (async () => {
      fetched++;
      return { sales: [], perSource: [], walled: false };
    }) as never,
  });
  assert.equal(summary.refreshed, 0);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.seriesKey, null);
  assert.equal(fetched, 0);
});

test("refreshEbaySalesForFavorites spends the slot on the hottest due series (no budget probe — SoldComps is 2,000/mo, one search/day is inside it)", async () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const queue = twoSeriesQueue(now);
  const fetchedQueries: string[] = [];
  const summary = await refreshEbaySalesForFavorites({
    queue,
    fetchSold: (async (query: string) => {
      fetchedQueries.push(query);
      return {
        configured: true,
        medianCents: 850_000,
        p25Cents: null,
        p75Cents: null,
        count: 1,
        items: [{ itemId: "123456789012", title: "Espeon Gold Star PSA 9", priceCents: 850_000, soldAt: "2026-12-20T00:00:00.000Z", url: "https://www.ebay.com/itm/123456789012", flags: [], bestOfferAccepted: false }],
      };
    }) as never,
    certDeps: { delayMs: 0, fetchPage: async () => ({ ok: false, status: 0, text: async () => "" }) },
    store: (async () => ({ stored: 1, dropped: 0, perSource: { soldcomps: 1 } })) as never,
  });
  assert.equal(summary.refreshed, 1);
  assert.equal(summary.seriesKey, "pop5-16::normal::PSA-9");
  assert.equal(fetchedQueries.length, 1);
  assert.ok(fetchedQueries[0]?.includes("Espeon"));
});

test("refreshHouseSalesForFavorites stays off with no keys and spends nothing", async () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const queue = twoSeriesQueue(now);
  const summary = await refreshHouseSalesForFavorites({
    queue,
    houseKeysConfigured: () => false,
    fetchCompsApi: (async () => {
      throw new Error("must not be called with no keys");
    }) as never,
    fetchReefApi: (async () => {
      throw new Error("must not be called with no keys");
    }) as never,
  });
  assert.equal(summary.refreshed, 0);
  assert.equal(summary.skipped, 2);
  assert.equal(summary.houseKeys, "missing");
  assert.equal(summary.seriesKey, null);
});

test("refreshHouseSalesForFavorites uses the queue when keys are configured", async () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const queue = twoSeriesQueue(now);
  const summary = await refreshHouseSalesForFavorites({
    queue,
    houseKeysConfigured: () => true,
    fetchCompsApi: (async () => ({ items: [] })) as never,
    fetchReefApi: (async () => ({ ok: true, data: { items: [] } })) as never,
  });
  assert.equal(summary.refreshed, 1);
  assert.equal(summary.houseKeys, "configured");
  assert.equal(summary.seriesKey, "pop5-16::normal::PSA-9");
});
