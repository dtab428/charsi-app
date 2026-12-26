import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseUnavailableError } from "./db";
import { fetchFreeLaneSeries, type FreeLaneDeps } from "./free-lane-ebay";
import {
  claimNextOnDemandEntry,
  enqueueOnDemandSales,
  exactSingleCardMatch,
  failOnDemandAttempt,
  getOnDemandLastAttempts,
  isWithinCooldown,
  markOnDemandFailed,
  maxInstant,
  ON_DEMAND_COOLDOWN_HOURS,
  ON_DEMAND_QUEUE_CAP,
  ON_DEMAND_SOURCES,
  onDemandSources,
  quartileStats,
  recordOnDemandAttempt,
  soldGradeFromScope,
  type OnDemandDeps,
  type OnDemandQueueRow,
} from "./sales-ondemand";
import { drainOnDemandQueue, refreshFreeLaneSalesForFavorites } from "./sales-ingest";
import type { SoldGrade } from "./soldcomps";
import type { CanonicalSale } from "./sales-adapters";
import type { QueuedSeries } from "./batch-queue";
import type { PublicCard } from "./types";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();

type MemRow = {
  printKey: string;
  gradeScope: string;
  cardId: string;
  printSlug: string;
  source: string;
  status: string;
  requestedAt: string;
  lastAttemptAt: string | null;
  attempts: number;
  gap: boolean;
};

/**
 * A memory-backed sales_ondemand_queue behind the same `{ query, tx }`
 * seam the module uses against Neon: the fake dispatches on the SQL
 * the module actually sends, so the tests prove the SQL does what the
 * callers expect — upsert, claim with SKIP LOCKED, done/gap, retry
 * counting, last-attempt reads, and the price_history upsert.
 */
function createMemoryQueueDb() {
  const rows = new Map<string, MemRow>();
  const priceHistory: unknown[][] = [];
  const seen: string[] = [];
  const key = (printKey: string, scope: string): string => `${printKey}::${scope}`;
  const toDbRow = (row: MemRow): Record<string, unknown> => ({
    print_key: row.printKey,
    grade_scope: row.gradeScope,
    card_id: row.cardId,
    print_slug: row.printSlug,
    source: row.source,
    status: row.status,
    requested_at: row.requestedAt,
    last_attempt_at: row.lastAttemptAt,
    attempts: row.attempts,
    gap: row.gap,
  });
  const query = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
    seen.push(sql);
    if (sql.includes("FOR UPDATE SKIP LOCKED")) {
      const pending = [...rows.values()]
        .filter((row) => row.status === "pending" && row.attempts < 3)
        .sort((a, b) => (a.requestedAt < b.requestedAt ? -1 : a.requestedAt > b.requestedAt ? 1 : 0));
      return (pending[0] ? [toDbRow(pending[0])] : []) as T[];
    }
    if (sql.includes("FROM sales_ondemand_queue WHERE print_key")) {
      const row = rows.get(key(String(params[0]), String(params[1])));
      return (row ? [toDbRow(row)] : []) as T[];
    }
    if (sql.includes("COUNT(*)")) {
      return [{ count: String([...rows.values()].filter((row) => row.status === "pending").length) }] as T[];
    }
    if (sql.includes("INSERT INTO sales_ondemand_queue")) {
      const [printKey, scope, cardId, printSlug, source, requestedAt] = params as [string, string, string, string, string, string];
      const k = key(printKey, scope);
      const existing = rows.get(k);
      if (existing) {
        existing.requestedAt = requestedAt;
        existing.source = source;
        existing.cardId = cardId;
        existing.printSlug = printSlug;
        existing.gap = false;
        if (existing.status === "done" || existing.status === "failed") existing.attempts = 0;
        if (existing.status !== "fetching") existing.status = "pending";
      } else {
        rows.set(k, {
          printKey,
          gradeScope: scope,
          cardId,
          printSlug,
          source,
          status: "pending",
          requestedAt,
          lastAttemptAt: null,
          attempts: 0,
          gap: false,
        });
      }
      return [] as T[];
    }
    if (sql.includes("SET status = 'done'")) {
      const row = rows.get(key(String(params[0]), String(params[1])));
      if (row) {
        row.status = "done";
        row.lastAttemptAt = NOW_ISO;
        row.attempts += 1;
        row.gap = Boolean(params[2]);
      }
      return [] as T[];
    }
    if (sql.includes("SET status = 'fetching'")) {
      const row = rows.get(key(String(params[0]), String(params[1])));
      if (row) row.status = "fetching";
      return [] as T[];
    }
    if (sql.includes("CASE WHEN attempts + 1 >= 3")) {
      const row = rows.get(key(String(params[0]), String(params[1])));
      if (row) {
        row.attempts += 1;
        row.lastAttemptAt = NOW_ISO;
        row.status = row.attempts >= 3 ? "failed" : "pending";
      }
      return [] as T[];
    }
    if (sql.includes("SET status = 'failed'")) {
      const row = rows.get(key(String(params[0]), String(params[1])));
      if (row) {
        row.status = "failed";
        row.lastAttemptAt = NOW_ISO;
        row.attempts += 1;
      }
      return [] as T[];
    }
    if (sql.includes("last_attempt_at FROM sales_ondemand_queue")) {
      const out: Record<string, unknown>[] = [];
      for (let i = 0; i + 1 < params.length; i += 2) {
        const row = rows.get(key(String(params[i]), String(params[i + 1])));
        if (row?.lastAttemptAt) {
          out.push({ print_key: row.printKey, grade_scope: row.gradeScope, last_attempt_at: row.lastAttemptAt });
        }
      }
      return out as T[];
    }
    if (sql.includes("INSERT INTO price_history")) {
      priceHistory.push(params);
      return [] as T[];
    }
    throw new Error(`unexpected SQL in memory queue db: ${sql.slice(0, 80)}`);
  };
  const tx = async <T>(work: (q: <R>(text: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> => {
    return work(query as <R>(text: string, params?: unknown[]) => Promise<R[]>);
  };
  return {
    query: query as never,
    tx: tx as never,
    rows,
    priceHistory,
    seen,
    seed(row: MemRow): void {
      rows.set(key(row.printKey, row.gradeScope), row);
    },
    row(printKey: string, scope: string): MemRow | undefined {
      return rows.get(key(printKey, scope));
    },
  };
}

function pendingRow(overrides: Partial<MemRow> = {}): MemRow {
  return {
    printKey: "pop5-16::normal",
    gradeScope: "PSA-8",
    cardId: "pop5-16",
    printSlug: "normal",
    source: "card-page",
    status: "pending",
    requestedAt: hoursAgo(1),
    lastAttemptAt: null,
    attempts: 0,
    gap: false,
    ...overrides,
  };
}

function depsFor(db: ReturnType<typeof createMemoryQueueDb>, extra: Partial<OnDemandDeps> = {}): OnDemandDeps {
  return {
    now: () => NOW,
    query: db.query,
    tx: db.tx,
    getLatestFetchedAt: async () => null,
    getStoredPrices: async () => [],
    ...extra,
  };
}

function espeonCard(overrides: Partial<PublicCard> = {}): PublicCard {
  return {
    id: "pop5-16",
    name: "Espeon ☆",
    supertype: "Pokémon",
    subtypes: [],
    hp: "70",
    types: [],
    setId: "pop5",
    setName: "POP Series 5",
    setCode: "pop5",
    series: "POP",
    number: "16",
    printedTotal: 17,
    rarity: "Rare Holo Star",
    artist: "Masakazu Fukuda",
    dex: null,
    regulation: "",
    small: "",
    large: "",
    attacks: [],
    standard: "",
    expanded: "",
    releaseDate: "2007-03-01",
    symbol: "",
    language: "en",
    ...overrides,
  };
}

function canonicalSale(overrides: Partial<CanonicalSale> = {}): CanonicalSale {
  return {
    itemId: "cardtrack:test:1",
    source: "ebay",
    saleType: "FIXED_PRICE",
    hammerPriceCents: null,
    buyerPremiumCents: null,
    allInPriceCents: 189100,
    isGraded: true,
    grader: "PSA",
    grade: "8",
    conditionRaw: null,
    certNumber: null,
    certMissing: true,
    bidCount: null,
    soldAt: "2026-12-20T12:00:00Z",
    sourceUrl: "https://cardtrack.example/sale/1",
    listingTitleRaw: "Espeon Gold Star PSA 8",
    flags: [],
    tier: null,
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
    ...overrides,
  };
}

test("on-demand cooldown is 12 hours", () => {
  assert.equal(ON_DEMAND_COOLDOWN_HOURS, 12);
  assert.equal(ON_DEMAND_QUEUE_CAP, 200);
});

test("isWithinCooldown: 11h59m in, 12h01m out, null never, exactly 12h out", () => {
  assert.equal(isWithinCooldown(new Date(NOW.getTime() - (11 * 60 + 59) * 60 * 1000).toISOString(), NOW), true);
  assert.equal(isWithinCooldown(new Date(NOW.getTime() - (12 * 60 + 1) * 60 * 1000).toISOString(), NOW), false);
  assert.equal(isWithinCooldown(null, NOW), false);
  assert.equal(isWithinCooldown(new Date(NOW.getTime() - 12 * 60 * 60 * 1000).toISOString(), NOW), false);
  assert.equal(isWithinCooldown("not a date", NOW), false);
});

test("maxInstant picks the later instant, null-safe", () => {
  assert.equal(maxInstant("2026-12-26T10:00:00.000Z", "2026-12-26T11:00:00.000Z"), "2026-12-26T11:00:00.000Z");
  assert.equal(maxInstant("2026-12-26T11:00:00.000Z", "2026-12-26T10:00:00.000Z"), "2026-12-26T11:00:00.000Z");
  assert.equal(maxInstant(null, "2026-12-26T10:00:00.000Z"), "2026-12-26T10:00:00.000Z");
  assert.equal(maxInstant(null, null), null);
});

test("on-demand sources are the aggregators only — no direct eBay lane", () => {
  assert.deepEqual([...ON_DEMAND_SOURCES], ["cardtrack", "pokedealfinder", "hoshino", "tcgparty", "gempire"]);
  assert.ok(!ON_DEMAND_SOURCES.includes("ebay" as never));
  assert.deepEqual([...onDemandSources()], [...ON_DEMAND_SOURCES]);
});

test("soldGradeFromScope round-trips gradeScope, including qualifiers", () => {
  assert.equal(soldGradeFromScope("raw"), null);
  assert.deepEqual(soldGradeFromScope("PSA-8"), { company: "PSA", grade: "8" });
  assert.deepEqual(soldGradeFromScope("BGS-9.5"), { company: "BGS", grade: "9.5" });
  assert.deepEqual(soldGradeFromScope("PSA-9 (OC)"), { company: "PSA", grade: "9 (OC)" });
  assert.equal(soldGradeFromScope("banana"), null);
});

test("quartileStats: median + quartiles, single value, empty, junk filtered", () => {
  assert.deepEqual(quartileStats([100, 200, 300, 400]), { median: 250, p25: 175, p75: 325, count: 4 });
  assert.deepEqual(quartileStats([500]), { median: 500, p25: 500, p75: 500, count: 1 });
  assert.equal(quartileStats([]), null);
  assert.deepEqual(quartileStats([0, -5, 200]), { median: 200, p25: 200, p75: 200, count: 1 });
});

test("exactSingleCardMatch: one card only, or an exact name — never many cards", () => {
  const card = { kind: "card", id: "pop5-16", name: "Espeon ☆" };
  assert.deepEqual(exactSingleCardMatch([card], "espeon"), { cardId: "pop5-16" });
  assert.deepEqual(
    exactSingleCardMatch([card, { kind: "sealed", id: "sealed-x", name: "Evolving Skies Booster Box" }], "Espeon ☆"),
    { cardId: "pop5-16" },
  );
  // The ☆ glyph squashes away, so the plain name still matches — but
  // a nickname ("espeon gold star") is not the card's name, so it
  // does not enqueue from search; the card page and bot cover it.
  assert.equal(
    exactSingleCardMatch([card, { kind: "sealed", id: "sealed-x", name: "Evolving Skies Booster Box" }], "espeon gold star"),
    null,
  );
  assert.equal(
    exactSingleCardMatch([card, { kind: "sealed", id: "sealed-x", name: "Evolving Skies Booster Box" }], "umbreon"),
    null,
  );
  assert.equal(
    exactSingleCardMatch([card, { kind: "card", id: "pop5-17", name: "Umbreon ☆" }], "espeon"),
    null,
  );
  assert.equal(exactSingleCardMatch([], "espeon"), null);
});

test("enqueue: a series fetched 2h ago answers fresh and inserts nothing", async () => {
  const db = createMemoryQueueDb();
  const deps = depsFor(db, { getLatestFetchedAt: async () => hoursAgo(2) });
  const result = await enqueueOnDemandSales(
    { printKey: "pop5-16::normal", scope: "PSA-8", cardId: "pop5-16", printSlug: "normal", source: "card-page" },
    deps,
  );
  assert.deepEqual(result, { status: "fresh", printKey: "pop5-16::normal", scope: "PSA-8" });
  assert.equal(db.seen.some((sql) => sql.includes("INSERT INTO sales_ondemand_queue")), false);
  assert.equal(db.rows.size, 0);
});

test("enqueue: a queue row attempted 1h ago is fresh too — empty fetches still cool down", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow({ status: "done", lastAttemptAt: hoursAgo(1) }));
  const result = await enqueueOnDemandSales(
    { printKey: "pop5-16::normal", scope: "PSA-8", cardId: "pop5-16", printSlug: "normal", source: "card-page" },
    depsFor(db),
  );
  assert.equal(result.status, "fresh");
});

test("enqueue: a stale series queues, and re-queueing a done row resets it to pending", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow({ status: "done", lastAttemptAt: hoursAgo(13), attempts: 2 }));
  const deps = depsFor(db);
  const result = await enqueueOnDemandSales(
    { printKey: "pop5-16::normal", scope: "PSA-8", cardId: "pop5-16", printSlug: "normal", source: "card-page" },
    deps,
  );
  assert.equal(result.status, "queued");
  assert.equal(result.queuedAt, NOW_ISO);
  const row = db.row("pop5-16::normal", "PSA-8");
  assert.equal(row?.status, "pending");
  assert.equal(row?.attempts, 0);
  assert.equal(row?.gap, false);
});

test("enqueue: 200 pending answers queue-full with no insert; 199 queues", async () => {
  const db = createMemoryQueueDb();
  for (let i = 0; i < 200; i += 1) {
    db.seed(pendingRow({ printKey: `card-${i}::normal`, cardId: `card-${i}`, requestedAt: hoursAgo(2) }));
  }
  const deps = depsFor(db);
  const input = { printKey: "pop5-16::normal", scope: "PSA-8", cardId: "pop5-16", printSlug: "normal", source: "card-page" as const };
  assert.equal((await enqueueOnDemandSales(input, deps)).status, "queue-full");
  assert.equal(db.row("pop5-16::normal", "PSA-8"), undefined);
  db.rows.delete("card-199::normal::PSA-8");
  assert.equal((await enqueueOnDemandSales(input, deps)).status, "queued");
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.status, "pending");
});

test("enqueue: a dead database answers unavailable, never throws", async () => {
  const throwing = async <T>(): Promise<T[]> => {
    throw new DatabaseUnavailableError();
  };
  const result = await enqueueOnDemandSales(
    { printKey: "pop5-16::normal", scope: "PSA-8", cardId: "pop5-16", printSlug: "normal", source: "card-page" },
    { now: () => NOW, query: throwing as never, getLatestFetchedAt: async () => null },
  );
  assert.equal(result.status, "unavailable");
});

test("claim: oldest pending first, three strikes and it is never claimed again", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow({ printKey: "pop5-17::normal", cardId: "pop5-17", requestedAt: hoursAgo(3) }));
  db.seed(pendingRow({ requestedAt: hoursAgo(1) }));
  db.seed(pendingRow({ printKey: "pop5-18::normal", cardId: "pop5-18", requestedAt: hoursAgo(2), attempts: 3 }));
  const deps = depsFor(db);
  const first = await claimNextOnDemandEntry(deps);
  assert.equal(first?.cardId, "pop5-17");
  assert.equal(first?.status, "fetching");
  assert.equal(db.row("pop5-17::normal", "PSA-8")?.status, "fetching");
  const second = await claimNextOnDemandEntry(deps);
  assert.equal(second?.cardId, "pop5-16");
  assert.equal(await claimNextOnDemandEntry(deps), null);
});

test("record: a storing drain marks done, clears the gap, and upserts today's price_history row", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow());
  const deps = depsFor(db, { getStoredPrices: async () => [100000, 200000] });
  const claimed = await claimNextOnDemandEntry(deps);
  assert.ok(claimed);
  await recordOnDemandAttempt(
    claimed,
    { stored: 2, medianCents: 150000, p25Cents: 125000, p75Cents: 175000, saleCount: 2 },
    deps,
  );
  const row = db.row("pop5-16::normal", "PSA-8");
  assert.equal(row?.status, "done");
  assert.equal(row?.gap, false);
  assert.equal(row?.attempts, 1);
  assert.equal(db.priceHistory.length, 1);
  const params = db.priceHistory[0] as unknown[];
  assert.equal(params[0], "pop5-16::normal");
  assert.equal(params[1], "PSA-8");
  assert.equal(params[2], new Date().toISOString().slice(0, 10));
  assert.equal(params[3], 150000);
  assert.equal(params[6], 2);
  assert.match(db.seen.find((sql) => sql.includes("INSERT INTO price_history")) ?? "", /'free-lane'/);
});

test("record: an empty drain marks done with gap=true and writes no price_history row", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow());
  const deps = depsFor(db, { getStoredPrices: async () => [] });
  const claimed = await claimNextOnDemandEntry(deps);
  assert.ok(claimed);
  await recordOnDemandAttempt(claimed, { stored: 0, medianCents: null, p25Cents: null, p75Cents: null, saleCount: 0 }, deps);
  const row = db.row("pop5-16::normal", "PSA-8");
  assert.equal(row?.status, "done");
  assert.equal(row?.gap, true);
  assert.equal(db.priceHistory.length, 0);
});

test("record: an empty drain for a series that already has stored rows is not a gap", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow());
  const deps = depsFor(db, { getStoredPrices: async () => [189100] });
  const claimed = await claimNextOnDemandEntry(deps);
  assert.ok(claimed);
  await recordOnDemandAttempt(claimed, { stored: 0, medianCents: 189100, p25Cents: 189100, p75Cents: 189100, saleCount: 1 }, deps);
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.gap, false);
  assert.equal(db.priceHistory.length, 1);
});

test("fail: a throwing drain retries twice, then fails the row for good", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow({ attempts: 1 }));
  const deps = depsFor(db);
  const claimed = (await claimNextOnDemandEntry(deps)) as OnDemandQueueRow;
  await failOnDemandAttempt(claimed, deps);
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.status, "pending");
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.attempts, 2);
  const claimedAgain = (await claimNextOnDemandEntry(deps)) as OnDemandQueueRow;
  await failOnDemandAttempt(claimedAgain, deps);
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.status, "failed");
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.attempts, 3);
  assert.equal(await claimNextOnDemandEntry(deps), null);
});

test("markOnDemandFailed: an undrainable row fails at once", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow({ cardId: "no-such-card", printKey: "no-such-card::normal" }));
  await markOnDemandFailed(pendingRow({ cardId: "no-such-card", printKey: "no-such-card::normal" }) as OnDemandQueueRow, depsFor(db));
  assert.equal(db.row("no-such-card::normal", "PSA-8")?.status, "failed");
});

test("getOnDemandLastAttempts: per-series instants, keyed printKey::scope", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow({ status: "done", lastAttemptAt: hoursAgo(2) }));
  db.seed(pendingRow({ printKey: "pop5-17::normal", cardId: "pop5-17", status: "done", lastAttemptAt: hoursAgo(5) }));
  db.seed(pendingRow({ printKey: "pop5-18::normal", cardId: "pop5-18", status: "pending", lastAttemptAt: null }));
  const attempts = await getOnDemandLastAttempts(
    ["pop5-16::normal::PSA-8", "pop5-17::normal::PSA-8", "pop5-18::normal::PSA-8", "bogus"],
    depsFor(db),
  );
  assert.equal(attempts.get("pop5-16::normal::PSA-8"), hoursAgo(2));
  assert.equal(attempts.get("pop5-17::normal::PSA-8"), hoursAgo(5));
  assert.equal(attempts.has("pop5-18::normal::PSA-8"), false);
  assert.deepEqual([...(await getOnDemandLastAttempts([], depsFor(db))).keys()], []);
});

test("no-direct-eBay: the real free-lane fetch over on-demand sources never requests ebay.com", async () => {
  const seen: string[] = [];
  const result = await fetchFreeLaneSeries(espeonCard(), "normal", null, {
    sources: ON_DEMAND_SOURCES,
    delayMs: 0,
    fetchPage: async (url: string) => {
      seen.push(url);
      return { ok: false, status: 404, text: async () => "" };
    },
  });
  assert.equal(result.sales.length, 0);
  assert.ok(seen.length > 0);
  assert.equal(seen.some((url) => url.includes("ebay.com")), false);
});

test("drain: a pending row stores through the stubbed store with exactly the aggregator sources, then marks done", async () => {
  const db = createMemoryQueueDb();
  const deps = depsFor(db, { getStoredPrices: async () => [100000, 300000] });
  await enqueueOnDemandSales(
    { printKey: "pop5-16::normal", scope: "PSA-8", cardId: "pop5-16", printSlug: "normal", source: "card-page" },
    deps,
  );
  const fetched: { cardId: string; printSlug: string | null; grade: unknown; sources: readonly string[] | undefined }[] = [];
  const stored: { key: string; scope: string; sales: CanonicalSale[] }[] = [];
  const result = await drainOnDemandQueue({
    onDemand: deps,
    fetchFreeLane: (async (card: PublicCard, printSlug: string | null, grade: SoldGrade, freeLaneDeps?: FreeLaneDeps) => {
      fetched.push({ cardId: card.id, printSlug, grade, sources: freeLaneDeps?.sources });
      return { sales: [canonicalSale()], perSource: [], walled: false };
    }) as never,
    store: (async (key: string, scope: string, _cardId: string, sales: CanonicalSale[]) => {
      stored.push({ key, scope, sales });
      return { stored: sales.length, dropped: 0, perSource: { cardtrack: sales.length } };
    }) as never,
  });
  assert.deepEqual(result, { drained: 1, stored: 1, gap: false });
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0]?.cardId, "pop5-16");
  assert.equal(fetched[0]?.printSlug, "normal");
  assert.deepEqual(fetched[0]?.grade, { company: "PSA", grade: "8" });
  assert.deepEqual([...(fetched[0]?.sources ?? [])], [...ON_DEMAND_SOURCES]);
  assert.deepEqual(stored, [{ key: "pop5-16::normal", scope: "PSA-8", sales: [canonicalSale()] }]);
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.status, "done");
  assert.equal(db.priceHistory.length, 1);
  const params = db.priceHistory[0] as unknown[];
  assert.equal(params[3], 200000);
  assert.equal(params[4], 150000);
  assert.equal(params[5], 250000);
  assert.equal(params[6], 2);
  // The queue is empty now — a second drain does nothing.
  assert.deepEqual(await drainOnDemandQueue({ onDemand: deps }), { drained: 0 });
});

test("drain: an empty fetch marks done with gap=true and never writes price_history", async () => {
  const db = createMemoryQueueDb();
  const deps = depsFor(db);
  await enqueueOnDemandSales(
    { printKey: "pop5-16::normal", scope: "PSA-8", cardId: "pop5-16", printSlug: "normal", source: "bot" },
    deps,
  );
  const result = await drainOnDemandQueue({
    onDemand: deps,
    fetchFreeLane: (async () => ({ sales: [], perSource: [], walled: false })) as never,
    store: (async () => ({ stored: 0, dropped: 0, perSource: {} })) as never,
  });
  assert.deepEqual(result, { drained: 1, stored: 0, gap: true });
  assert.equal(db.row("pop5-16::normal", "PSA-8")?.gap, true);
  assert.equal(db.priceHistory.length, 0);
});

test("drain: a missing card fails the row with no fetch call; a sealed card fails the same way", async () => {
  const db = createMemoryQueueDb();
  db.seed(pendingRow({ printKey: "no-such-card::normal", cardId: "no-such-card" }));
  db.seed(pendingRow({ printKey: "sealed-swsh7-booster-box::sealed", gradeScope: "sealed", cardId: "sealed-swsh7-booster-box", printSlug: "sealed" }));
  let fetchCalls = 0;
  const drainDeps = {
    onDemand: depsFor(db),
    fetchFreeLane: (async () => {
      fetchCalls += 1;
      return { sales: [], perSource: [], walled: false };
    }) as never,
  };
  assert.deepEqual(await drainOnDemandQueue(drainDeps), { drained: 1, failed: true, reason: "unknown-card" });
  assert.equal(fetchCalls, 0);
  assert.equal(db.row("no-such-card::normal", "PSA-8")?.status, "failed");
  assert.deepEqual(await drainOnDemandQueue(drainDeps), { drained: 1, failed: true, reason: "sealed" });
  assert.equal(fetchCalls, 0);
  assert.equal(db.row("sealed-swsh7-booster-box::sealed", "sealed")?.status, "failed");
});

test("drain: a throwing fetch degrades to an empty drain, not a failed row (slice-2 fail-soft ingest)", async () => {
  const db = createMemoryQueueDb();
  const deps = depsFor(db);
  await enqueueOnDemandSales(
    { printKey: "pop5-16::normal", scope: "raw", cardId: "pop5-16", printSlug: "normal", source: "search" },
    deps,
  );
  const result = await drainOnDemandQueue({
    onDemand: deps,
    fetchFreeLane: (async () => {
      throw new Error("aggregator down");
    }) as never,
    store: (async () => ({ stored: 0, dropped: 0, perSource: {} })) as never,
  });
  // ingestFreeLaneSalesForCard catches a throwing fetch and reports an
  // empty result — the drain records that honestly (done, gap) instead
  // of burning a retry on a fetch the lane already swallowed.
  assert.deepEqual(result, { drained: 1, stored: 0, gap: true });
  assert.equal(db.row("pop5-16::normal", "raw")?.status, "done");
  assert.equal(db.row("pop5-16::normal", "raw")?.gap, true);
  assert.equal(db.row("pop5-16::normal", "raw")?.attempts, 1);
});

// Queue-model rows for the shared batch-cooldown tests: the
// batch worker reads the heat-ranked queue (slice 3c), not the
// wishlist lists the on-demand slice was built on — the cooldown
// keys are `${key}::${gradeScope}` either way.
function queued(overrides: Partial<QueuedSeries> = {}): QueuedSeries {
  return {
    key: "pop5-16::normal",
    cardId: "pop5-16",
    printSlug: "normal",
    grade: { company: "PSA", grade: "9" },
    gradeScope: "raw",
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

test("shared batch cooldown: a series fetched on-demand 2h ago is not the tick's target", async () => {
  const fetchedCards: string[] = [];
  const queue = [
    queued({ key: "pop5-16::normal", cardId: "pop5-16", gradeScope: "raw", heat: 100 }),
    queued({ key: "pop5-17::normal", cardId: "pop5-17", gradeScope: "raw", heat: 90 }),
  ];
  const summary = await refreshFreeLaneSalesForFavorites({
    queue,
    now: () => NOW,
    onDemandAttempts: async () => new Map([["pop5-16::normal::raw", hoursAgo(2)]]),
    fetchFreeLane: (async (card: PublicCard) => {
      fetchedCards.push(card.id);
      return { sales: [], perSource: [], walled: false };
    }) as never,
    store: (async () => ({ stored: 0, dropped: 0, perSource: {} })) as never,
  });
  assert.equal(summary.refreshed, 1);
  assert.deepEqual(fetchedCards, ["pop5-17"]);
});

test("shared batch cooldown: a series fetched on-demand 13h ago is due again", async () => {
  const fetchedCards: string[] = [];
  const queue = [
    queued({ key: "pop5-16::normal", cardId: "pop5-16", gradeScope: "raw", heat: 100 }),
    queued({ key: "pop5-17::normal", cardId: "pop5-17", gradeScope: "raw", heat: 90 }),
  ];
  const summary = await refreshFreeLaneSalesForFavorites({
    queue,
    now: () => NOW,
    onDemandAttempts: async () => new Map([["pop5-16::normal::raw", hoursAgo(13)]]),
    fetchFreeLane: (async (card: PublicCard) => {
      fetchedCards.push(card.id);
      return { sales: [], perSource: [], walled: false };
    }) as never,
    store: (async () => ({ stored: 0, dropped: 0, perSource: {} })) as never,
  });
  assert.equal(summary.refreshed, 1);
  assert.deepEqual(fetchedCards, ["pop5-16"]);
});
