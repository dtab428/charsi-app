import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { buildPullRunStats } from "@/lib/discord-scrape-store";

// Discord pull route — per-run stats (spec §15.1, migration 028).
//
// The route runs for real (real buildPullRunStats, real recordPullRun
// call site); only the edges are stubbed, via require-cache injection
// before the route module is first loaded — `mock.module` is ESM-only
// and tsx compiles these tests to CJS, and the compiled module
// exports are non-configurable getters, so injection is the way the
// stubs get in. No Discord, no Postgres, no live service is ever
// touched.

const GUILD = "1169678288780804176";
const CHANNEL = "1584680973507891260";

process.env.CRON_SECRET = "test-cron-secret";

type FetchBehavior = "messages" | "throw" | "not-ok";
let fetchBehavior: FetchBehavior = "messages";

type ParseBehavior = "priced" | "no-price" | "no-match";
let parseBehavior: ParseBehavior = "priced";

/** Stats objects the route handed to recordPullRun, in call order. */
const recordedRuns: unknown[] = [];

/** The last input the route handed to createListing, so tests can see the draft it built. */
let createdListing: { priceCents?: unknown; notes?: string } | null = null;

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
    recordImport: async () => true,
    // The real buildPullRunStats — the fold under test stays real;
    // only the DB write is captured.
    buildPullRunStats,
    recordPullRun: async (stats: unknown) => {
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
    messageToTradePost: (msg: typeof message) => ({
      post: {
        id: msg.id,
        title: msg.content.slice(0, 300),
        author: "Dan",
        permalink: `https://discord.com/channels/${GUILD}/${CHANNEL}/${msg.id}`,
        created: 0,
        pictures: [],
        selftext: msg.content.slice(0, 500),
      },
      authorId: msg.author.id,
      authorName: "Dan",
      authorAvatar: null,
      messageUrl: `https://discord.com/channels/${GUILD}/${CHANNEL}/${msg.id}`,
      isBot: false,
    }),
    newestMessageId: (ids: string[]) => ids[0] ?? null,
  });
  inject("@/lib/catalog", { getCatalog: () => ({ cards: [] }) });
  inject("@/lib/reddit-import", {
    parseImportPost: () => {
      if (parseBehavior === "no-match") {
        return {
          matches: [],
          priceCents: 200000,
          note: "",
          attributes: { wear: null, company: null, grade: null, certNumber: null, shippingNotes: null, openToOffers: false },
        };
      }
      return {
        matches: [
          {
            cardId: "karens-umbreon",
            name: "Karen's Umbreon",
            setName: "VS",
            number: "90",
            printedTotal: 0,
            printSlug: "holo",
            kind: "graded",
            company: "PSA",
            grade: "8",
          },
        ],
        priceCents: parseBehavior === "no-price" ? null : 200000,
        note: "",
        attributes: { wear: null, company: "PSA", grade: "8", certNumber: null, shippingNotes: null, openToOffers: false },
      };
    },
  });
  inject("@/lib/marketplace-store", {
    createListing: async (input: { priceCents?: unknown; notes?: string }) => {
      createdListing = input;
      return { id: "listing-1" };
    },
  });
  inject("@/lib/collection-store", { listCollection: async () => [], listAllInBucket: async () => [] });
  inject("@/lib/comps-snapshot", { buildCompsSnapshot: async () => null });
  inject("@/lib/discord", {
    discordConfigured: () => false,
    buildAlertDMEmbeds: () => [],
    sendDiscordDM: async () => ({ ok: false as const }),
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
  parseBehavior = "priced";
  recordedRuns.length = 0;
  createdListing = null;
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

  it("records the run with a timeout error when the channel fetch throws", async () => {
    reset();
    fetchBehavior = "throw";
    const response = await GET(request());
    const body = (await response.json()) as { ok: boolean; channels: { error?: string }[] };
    // One bad channel never fails the whole pull.
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.channels[0].error, "Discord did not answer in time.");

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

  it("drafts a priceless (Best Offer) listing when a card matches with no price — never skips for no-price", async () => {
    reset();
    parseBehavior = "no-price";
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
    // The draft carries no price: the listing is Best Offer, and the
    // note flags it awaiting a price.
    assert.equal(createdListing?.priceCents, null);
    assert.match(createdListing?.notes ?? "", /Awaiting price/);
  });
});
