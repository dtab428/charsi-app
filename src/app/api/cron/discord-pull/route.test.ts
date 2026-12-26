import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { buildPullRunStats } from "@/lib/discord-scrape-store";

// Discord pull route — per-run stats (spec §15.1, migration 028).
//
// The route runs for real (real buildPullRunStats, real
// startPullRun/finishPullRun call sites); only the edges are stubbed, via require-cache injection
// before the route module is first loaded — `mock.module` is ESM-only
// and tsx compiles these tests to CJS, and the compiled module
// exports are non-configurable getters, so injection is the way the
// stubs get in. No Discord, no Postgres, no live service is ever
// touched.
//
// Dec 24: the per-message work moved into the shared runner
// (`@/lib/discord-import-run`, used by the pull and the gateway), so
// this test stubs that runner's outcomes instead of the old
// parseImportPost/createListing seam. The runner itself is tested in
// `src/lib/discord-import-run.test.ts`.

const GUILD = "1169678288780804176";
const CHANNEL = "1584680973507891260";

process.env.CRON_SECRET = "test-cron-secret";

type FetchBehavior = "messages" | "throw" | "not-ok";
let fetchBehavior: FetchBehavior = "messages";

type PresenceBehavior = "in" | "not-in" | "unknown";
let presenceBehavior: PresenceBehavior = "unknown";
/** Guild ids the route marked bot-removed, in call order. */
const markedBotRemoved: string[] = [];

type ImportBehavior = "priced" | "no-price" | "no-match" | "failed";
let importBehavior: ImportBehavior = "priced";

/** Stats objects the route handed to finishPullRun, in call order. */
const recordedRuns: unknown[] = [];
/** Ids the route opened with startPullRun, in call order. */
const startedRuns: unknown[] = [];
/** { id, stats } pairs the route handed to finishPullRun, in call order. */
const finishedRuns: { id: unknown; stats: unknown }[] = [];

const message = {
  id: "120000000000000001",
  content: "WTS Karen's Umbreon PSA 8 $2000",
  author: { id: "111111111111111111", username: "dtab428", global_name: "Dan" },
  timestamp: "2026-12-22T10:00:00.000Z",
  attachments: [],
  embeds: [],
};

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

let GET: (request: Request) => Promise<Response>;

before(async () => {
  inject("@/lib/discord-scrape-store", {
    listEnabledChannels: async () => [{ guildId: GUILD, channelId: CHANNEL, kind: "both", lastMessageId: null }],
    listImportedMessageIds: async () => new Set<string>(),
    markChannelSeen: async () => undefined,
    // The real buildPullRunStats — the fold under test stays real;
    // only the DB writes are captured. startPullRun opens row 7;
    // finishPullRun closes it with the final stats.
    buildPullRunStats,
    startPullRun: async () => {
      startedRuns.push(7);
      return 7;
    },
    finishPullRun: async (id: unknown, stats: unknown) => {
      finishedRuns.push({ id, stats });
      recordedRuns.push(stats);
    },
  });
  inject("@/lib/discord-scrape", {
    discordScrapeConfigured: () => true,
    fetchChannelMessages: async () => {
      if (fetchBehavior === "throw") throw new Error("socket hang up");
      if (fetchBehavior === "not-ok") {
        return { configured: true, ok: false, error: "Discord did not return the channel history.", messages: [], contentEmpty: false };
      }
      return { configured: true, ok: true, messages: [message], contentEmpty: false };
    },
    newestMessageId: (ids: string[]) => ids[0] ?? null,
  });
  inject("@/lib/catalog", { getCatalog: () => ({ cards: [] }) });
  inject("@/lib/discord-import-run", {
    importDiscordPost: async () => {
      if (importBehavior === "no-match") {
        return { outcome: "skipped", drafted: 0, skipped: 1, skippedNoPrice: 0, failed: 0, reposted: 0, collectionMatched: 0, draftedListings: [] };
      }
      if (importBehavior === "failed") {
        return {
          outcome: "failed",
          drafted: 0,
          skipped: 0,
          skippedNoPrice: 0,
          failed: 1,
          reposted: 0,
          collectionMatched: 0,
          draftedListings: [],
          error: 'null value in column "price_cents" of relation "listings" violates not-null constraint',
        };
      }
      const priced = importBehavior === "priced";
      return {
        outcome: "drafted",
        drafted: 1,
        skipped: 0,
        skippedNoPrice: 0,
        failed: 0,
        reposted: 0,
        collectionMatched: 0,
        draftedListings: [
          {
            id: "listing-1",
            cardId: "ja-VS1-091",
            printSlug: "holo",
            priceCents: priced ? 200000 : null,
            sellerName: "Dan",
            sellerId: "111111111111111111",
            company: "PSA",
            grade: "8",
            createdAt: new Date().toISOString(),
            authorId: "111111111111111111",
          },
        ],
      };
    },
    sendWishlistDMsForDrafts: async () => ({ sent: 0, failed: 0 }),
  });
  // The backfill step is stubbed to no pending runs — the real
  // runner is tested in src/lib/discord-backfill.test.ts.
  inject("@/lib/discord-backfill", { processPendingBackfills: async () => [] });
  // Bot-kicked detection (Dec 25): the guild probe and the stamp are
  // stubbed — the real fetchGuildPresence only marks on a 404, never
  // on a stale token, and the real markBotRemoved is tested in
  // src/lib/guild-config.test.ts.
  inject("@/lib/discord-guild", { fetchGuildPresence: async () => presenceBehavior });
  inject("@/lib/guild-config", {
    markBotRemoved: async (guildId: string) => {
      markedBotRemoved.push(guildId);
      return true;
    },
  });
  ({ GET } = await import("./route"));
});

function request() {
  return new Request("http://localhost:3000/api/cron/discord-pull", {
    headers: { authorization: "Bearer test-cron-secret" },
  });
}

function reset() {
  fetchBehavior = "messages";
  importBehavior = "priced";
  presenceBehavior = "unknown";
  markedBotRemoved.length = 0;
  recordedRuns.length = 0;
  startedRuns.length = 0;
  finishedRuns.length = 0;
}

describe("GET /api/cron/discord-pull — per-run stats", () => {
  it("records one run row with the run's counts on success", async () => {
    reset();
    const response = await GET(request());
    const body = (await response.json()) as { ok: boolean; drafted: number; fetched: number };
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.drafted, 1);
    assert.equal(body.fetched, 1);

    assert.equal(recordedRuns.length, 1);
    const run = recordedRuns[0] as { serversPulled: number; channelsPulled: number; messagesFetched: number; draftsCreated: number; skipped: number; failed: number; durationMs: number; errors: unknown[] };
    assert.equal(run.serversPulled, 1);
    assert.equal(run.channelsPulled, 1);
    assert.equal(run.messagesFetched, 1);
    assert.equal(run.draftsCreated, 1);
    assert.equal(run.skipped, 0);
    assert.equal(run.failed, 0);
    assert.equal(typeof run.durationMs, "number");
    assert.equal(run.durationMs >= 0, true);
    assert.deepEqual(run.errors, []);
  });

  it("opens the run row before any work and finishes the same row", async () => {
    reset();
    const response = await GET(request());
    assert.equal(response.status, 200);

    // One row per run: opened at the start, finished at the end with
    // the final stats — never two inserts, never a vanished run.
    assert.deepEqual(startedRuns, [7]);
    assert.equal(finishedRuns.length, 1);
    assert.equal(finishedRuns[0].id, 7);
    assert.equal(finishedRuns[0].stats, recordedRuns[0]);
    const run = recordedRuns[0] as { messagesFetched: number; draftsCreated: number };
    assert.equal(run.messagesFetched, 1);
    assert.equal(run.draftsCreated, 1);
  });

  it("records the run with a timeout error when the channel fetch throws", async () => {
    reset();
    fetchBehavior = "throw";
    const response = await GET(request());
    const body = (await response.json()) as { ok: boolean; channels: { error?: string }[] };
    // One bad channel never fails the whole pull.
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.channels[0].error, "Discord did not answer in time.");

    // Even a failed run opens and finishes its row.
    assert.deepEqual(startedRuns, [7]);
    assert.equal(finishedRuns.length, 1);
    assert.equal(finishedRuns[0].id, 7);

    assert.equal(recordedRuns.length, 1);
    const run = recordedRuns[0] as { messagesFetched: number; draftsCreated: number; errors: unknown[] };
    assert.equal(run.messagesFetched, 0);
    assert.equal(run.draftsCreated, 0);
    assert.deepEqual(run.errors, [
      { guild_id: GUILD, channel_id: CHANNEL, error: "Discord did not answer in time.", timeout: true },
    ]);
  });

  it("records a non-timeout error without the timeout flag", async () => {
    reset();
    fetchBehavior = "not-ok";
    const response = await GET(request());
    assert.equal(response.status, 200);
    assert.equal(recordedRuns.length, 1);
    const run = recordedRuns[0] as { errors: unknown[] };
    assert.deepEqual(run.errors, [
      { guild_id: GUILD, channel_id: CHANNEL, error: "Discord did not return the channel history.", timeout: false },
    ]);
  });

  it("marks the server bot-removed when the channel read fails and the guild probe says not-in (Dec 25)", async () => {
    reset();
    fetchBehavior = "not-ok";
    presenceBehavior = "not-in";
    const response = await GET(request());
    assert.equal(response.status, 200);
    assert.deepEqual(markedBotRemoved, [GUILD]);
    assert.equal(recordedRuns.length, 1);
    const run = recordedRuns[0] as { errors: unknown[] };
    assert.deepEqual(run.errors, [
      {
        guild_id: GUILD,
        channel_id: CHANNEL,
        error: "The Charsi bot was removed from this server in Discord — re-add it to resume reading.",
        timeout: false,
      },
    ]);
  });

  it("does not mark the server when the guild probe is unknown — a stale token is not a kick (Dec 25)", async () => {
    reset();
    fetchBehavior = "not-ok";
    presenceBehavior = "unknown";
    const response = await GET(request());
    assert.equal(response.status, 200);
    assert.deepEqual(markedBotRemoved, []);
    const run = recordedRuns[0] as { errors: unknown[] };
    assert.deepEqual(run.errors, [
      { guild_id: GUILD, channel_id: CHANNEL, error: "Discord did not return the channel history.", timeout: false },
    ]);
  });

  it("a no-price post drafts as Best Offer — drafted, never skipped", async () => {
    reset();
    importBehavior = "no-price";
    const response = await GET(request());
    const body = (await response.json()) as { ok: boolean; drafted: number; skippedNoPrice: number };
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.drafted, 1);
    assert.equal(body.skippedNoPrice, 0);

    assert.equal(recordedRuns.length, 1);
    const run = recordedRuns[0] as { skipped: number; draftsCreated: number };
    assert.equal(run.skipped, 0);
    assert.equal(run.draftsCreated, 1);
  });

  it("a no-match post is skipped and counted, not drafted", async () => {
    reset();
    importBehavior = "no-match";
    const response = await GET(request());
    const body = (await response.json()) as { ok: boolean; drafted: number; skipped: number };
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.drafted, 0);
    assert.equal(body.skipped, 1);

    assert.equal(recordedRuns.length, 1);
    const run = recordedRuns[0] as { skipped: number; draftsCreated: number };
    assert.equal(run.skipped, 1);
    assert.equal(run.draftsCreated, 0);
  });

  it("a failed draft carries its reason in the run row — never failed>0 with errors=[] (Dec 25)", async () => {
    reset();
    importBehavior = "failed";
    const response = await GET(request());
    const body = (await response.json()) as { ok: boolean; drafted: number; failed: number };
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.drafted, 0);
    assert.equal(body.failed, 1);

    assert.equal(recordedRuns.length, 1);
    const run = recordedRuns[0] as { failed: number; errors: unknown[] };
    assert.equal(run.failed, 1);
    assert.deepEqual(run.errors, [
      {
        guild_id: GUILD,
        channel_id: CHANNEL,
        error: 'null value in column "price_cents" of relation "listings" violates not-null constraint',
        timeout: false,
      },
    ]);
  });

  it("a budget-stopped run finishes its row as partial instead of vanishing (Dec 25 04:11 pull)", async () => {
    reset();
    // Date.now returns the base time for the route's startedAt, then
    // jumps past the budget — the run must stop before the first
    // message and still finish its row.
    const realNow = Date.now;
    const base = realNow();
    let calls = 0;
    Date.now = () => {
      calls += 1;
      return calls === 1 ? base : base + 241_000;
    };
    try {
      const response = await GET(request());
      const body = (await response.json()) as { ok: boolean; budgetHit: boolean; fetched: number };
      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.budgetHit, true);
      assert.equal(body.fetched, 0);

      assert.equal(recordedRuns.length, 1);
      const run = recordedRuns[0] as { errors: unknown[] };
      assert.deepEqual(run.errors, [
        { guild_id: "", channel_id: "", error: "Time budget reached — stopped early; unprocessed messages retry on the next run.", timeout: false },
      ]);
    } finally {
      Date.now = realNow;
    }
  });
});

describe("pullBudgetExceeded", () => {
  it("is false inside the budget and true past it", async () => {
    const { pullBudgetExceeded } = await import("@/lib/discord-pull-budget");
    assert.equal(pullBudgetExceeded(1000, 1000), false);
    assert.equal(pullBudgetExceeded(1000, 1000 + 239_999), false);
    assert.equal(pullBudgetExceeded(1000, 1000 + 240_001), true);
  });
});

describe("route module exports", () => {
  it("exports only handlers and segment config — anything else breaks the generated route types (Dec 25)", async () => {
    // pullBudgetExceeded used to live here; its export made
    // .next/types fail with TS2344 and the production build's type
    // check failed. Helpers belong in a lib module, never in route.ts.
    const mod = await import("./route");
    const allowed = new Set([
      "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS",
      "dynamic", "runtime", "revalidate", "fetchCache", "preferredRegion", "maxDuration",
    ]);
    for (const key of Object.keys(mod)) assert.ok(allowed.has(key), `route.ts must not export ${key}`);
  });
});
