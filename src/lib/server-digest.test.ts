import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDigestPrompt,
  buildFallbackSummary,
  describeListing,
  formatPeriodRange,
  generateDigest,
  generateDueDigests,
  getOrGenerateDigest,
  parseDigestResponse,
  periodLabel,
  periodWindow,
  type DigestDeps,
} from "./server-digest";
import type { DigestListing, DigestMessage, DigestPeriod, DigestStats, ServerDigest } from "./server-digest-store";

// Server digests (spec §27, slice 24) — pure logic + generation with
// injected stores. No Discord, no Postgres, no Gemini is ever touched:
// the summarizer is a stub, the stores are in-memory fakes.

const GUILD = "1169678288780804176";

function message(overrides: Partial<DigestMessage> = {}): DigestMessage {
  return {
    messageId: "120000000000000001",
    channelId: "1584680973507891260",
    authorId: "111111111111111111",
    authorName: "Dan",
    listingId: null,
    status: "skipped",
    messageText: "WTS Gold Star Espeon $50",
    createdAt: "2026-12-23T10:00:00.000Z",
    ...overrides,
  };
}

function listing(overrides: Partial<DigestListing> = {}): DigestListing {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    cardId: "espeon-gold-star",
    printSlug: "pop5-16",
    kind: "graded",
    company: "PSA",
    grade: "8",
    priceCents: 5000,
    status: "active",
    sellerName: "Dan",
    sourceMessageId: "120000000000000001",
    createdAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T10:00:00.000Z",
    ...overrides,
  };
}

function digest(overrides: Partial<ServerDigest> = {}): ServerDigest {
  return {
    id: 1,
    guildId: GUILD,
    period: "weekly",
    periodStart: "2026-12-14",
    periodEnd: "2026-12-21",
    summary: "A quiet week.",
    highlights: [],
    notes: [],
    stats: { messages: 2, channels: 1, newListings: 1, soldListings: 0 },
    generatedAt: "2026-12-21T07:00:00.000Z",
    ...overrides,
  };
}

const cardName = (cardId: string): string => (cardId === "espeon-gold-star" ? "Espeon Gold Star" : cardId);

describe("periodWindow", () => {
  it("daily is yesterday, UTC midnight to midnight", () => {
    const window = periodWindow("daily", new Date("2026-12-24T15:00:00Z"));
    assert.equal(window.periodStart, "2026-12-23");
    assert.equal(window.periodEnd, "2026-12-24");
  });

  it("weekly is last Monday to this Monday", () => {
    const window = periodWindow("weekly", new Date("2026-12-24T15:00:00Z"));
    assert.equal(window.periodStart, "2026-12-14");
    assert.equal(window.periodEnd, "2026-12-21");
  });

  it("weekly on a Monday still covers last week, not today", () => {
    const window = periodWindow("weekly", new Date("2026-12-21T09:00:00Z"));
    assert.equal(window.periodStart, "2026-12-14");
    assert.equal(window.periodEnd, "2026-12-21");
  });

  it("monthly is last calendar month, across the year boundary", () => {
    const december = periodWindow("monthly", new Date("2026-12-24T15:00:00Z"));
    assert.equal(december.periodStart, "2026-11-01");
    assert.equal(december.periodEnd, "2026-12-01");
    const january = periodWindow("monthly", new Date("2027-01-01T07:00:00Z"));
    assert.equal(january.periodStart, "2026-12-01");
    assert.equal(january.periodEnd, "2027-01-01");
  });
});

describe("formatPeriodRange", () => {
  it("shows the last included day, not the exclusive end", () => {
    assert.equal(formatPeriodRange("2026-12-14", "2026-12-21"), "Dec 14 – Dec 20, 2026");
    assert.equal(formatPeriodRange("2026-12-23", "2026-12-24"), "Dec 23 – Dec 23, 2026");
    assert.equal(formatPeriodRange("2026-11-01", "2026-12-01"), "Nov 1 – Nov 30, 2026");
    assert.equal(formatPeriodRange("2026-12-28", "2027-01-04"), "Dec 28, 2026 – Jan 3, 2027");
  });
});

describe("describeListing", () => {
  it("reads card, print, grade, and price", () => {
    assert.equal(describeListing(listing(), cardName), "Espeon Gold Star · Pop5 16 — PSA 8 — $50.00");
  });

  it("raw listings show Raw, not a grade", () => {
    assert.equal(
      describeListing(listing({ kind: "raw", company: null, grade: null, priceCents: 2500 }), cardName),
      "Espeon Gold Star · Pop5 16 — Raw — $25.00",
    );
  });
});

describe("parseDigestResponse", () => {
  const ids = new Set(["120000000000000001", "120000000000000002"]);

  it("accepts valid JSON and drops citations outside the window", () => {
    const parsed = parseDigestResponse(
      JSON.stringify({
        summary: "A big week.",
        highlights: [
          { title: "Gold Star!", detail: "Espeon posted.", messageId: "120000000000000001" },
          { title: "Invented", detail: "Not in the window.", messageId: "999999999999999999" },
        ],
        notes: [{ text: "Price looks off.", messageId: "120000000000000002" }],
      }),
      ids,
    );
    assert.ok(parsed);
    assert.equal(parsed.summary, "A big week.");
    assert.equal(parsed.highlights.length, 1);
    assert.equal(parsed.highlights[0]?.title, "Gold Star!");
    assert.equal(parsed.notes.length, 1);
  });

  it("rejects bad JSON and an empty summary", () => {
    assert.equal(parseDigestResponse("not json", ids), null);
    assert.equal(parseDigestResponse(JSON.stringify({ summary: "   ", highlights: [] }), ids), null);
    assert.equal(parseDigestResponse(JSON.stringify({ highlights: [] }), ids), null);
  });

  it("caps highlights and notes at five", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      title: `H${i}`,
      detail: "d",
      messageId: "120000000000000001",
    }));
    const parsed = parseDigestResponse(JSON.stringify({ summary: "S", highlights: many, notes: many.map((h) => ({ text: "n", messageId: h.messageId })) }), ids);
    assert.ok(parsed);
    assert.equal(parsed.highlights.length, 5);
    assert.equal(parsed.notes.length, 5);
  });
});

describe("buildFallbackSummary", () => {
  it("states counts and top rows, nothing invented", () => {
    const stats: DigestStats = { messages: 4, channels: 2, newListings: 2, soldListings: 1 };
    const summary = buildFallbackSummary(
      stats,
      [listing(), listing({ priceCents: 1000, id: "00000000-0000-0000-0000-000000000002" })],
      [listing({ status: "sold", priceCents: 9000 })],
      cardName,
    );
    assert.equal(
      summary,
      "4 messages across 2 channels, 2 new listings, 1 sold. Top new listing: Espeon Gold Star · Pop5 16 — PSA 8 — $50.00. Top sale: Espeon Gold Star · Pop5 16 — PSA 8 — $90.00.",
    );
  });
});

describe("buildDigestPrompt", () => {
  it("carries the window data and the citation rules, nothing else", () => {
    const prompt = buildDigestPrompt({
      serverName: "dan's server 2",
      period: "weekly",
      window: periodWindow("weekly", new Date("2026-12-24T15:00:00Z")),
      messages: [message()],
      authorNames: new Map([["111111111111111111", "Dan"]]),
      newListings: [listing()],
      soldListings: [],
      cardName,
    });
    assert.match(prompt, /dan's server 2/);
    assert.match(prompt, /120000000000000001/);
    assert.match(prompt, /Espeon Gold Star/);
    assert.match(prompt, /MUST cite a messageId/);
    assert.match(prompt, /never verdicts/);
  });
});

describe("generateDigest", () => {
  function deps(overrides: Partial<DigestDeps> = {}): DigestDeps {
    return {
      now: new Date("2026-12-24T15:00:00Z"),
      listImports: async () => [message()],
      listListings: async () => [listing()],
      hasEarlier: async () => false,
      save: async (input) => digest({ ...input, id: 7 }),
      resolveUsernames: async () => new Map(),
      summarize: async () =>
        Promise.resolve({
          ok: true,
          text: JSON.stringify({
            summary: "Espeon week.",
            highlights: [{ title: "Gold Star posted", detail: "Dan posted it.", messageId: "120000000000000001" }],
            notes: [],
          }),
        }),
      cardName,
      ...overrides,
    };
  }

  it("returns null for a quiet window and stores nothing", async () => {
    let saved = 0;
    const result = await generateDigest(
      GUILD,
      "weekly",
      "dan's server 2",
      deps({
        listImports: async () => [],
        listListings: async () => [],
        save: async () => {
          saved += 1;
          return null;
        },
      }),
    );
    assert.equal(result, null);
    assert.equal(saved, 0);
  });

  it("flags a first-ever and merges Gemini highlights without doubling a message", async () => {
    const result = await generateDigest(GUILD, "weekly", "dan's server 2", deps());
    assert.ok(result);
    assert.equal(result.summary, "Espeon week.");
    // The Gemini highlight cites the same message as the first-ever:
    // only the first-ever survives for that message.
    assert.equal(result.highlights.length, 1);
    assert.equal(result.highlights[0]?.kind, "first-ever");
    assert.match(result.highlights[0]?.title ?? "", /Espeon Gold Star/);
    assert.equal(result.stats.messages, 1);
    assert.equal(result.stats.newListings, 1);
  });

  it("skips the first-ever flag when the card was posted before", async () => {
    const result = await generateDigest(
      GUILD,
      "weekly",
      "dan's server 2",
      deps({ hasEarlier: async () => true }),
    );
    assert.ok(result);
    assert.equal(result.highlights.length, 1);
    assert.equal(result.highlights[0]?.kind, "most-discussed");
  });

  it("falls back to the rule-based summary when Gemini fails", async () => {
    const result = await generateDigest(
      GUILD,
      "weekly",
      "dan's server 2",
      deps({ summarize: async () => Promise.resolve({ ok: false, reason: "rate-limited" }) }),
    );
    assert.ok(result);
    assert.match(result.summary, /1 message across 1 channel, 1 new listing, 0 sold/);
    assert.match(result.summary, /Top new listing: Espeon Gold Star/);
  });

  it("falls back when Gemini returns unusable JSON", async () => {
    const result = await generateDigest(
      GUILD,
      "weekly",
      "dan's server 2",
      deps({ summarize: async () => Promise.resolve({ ok: true, text: "not json" }) }),
    );
    assert.ok(result);
    assert.match(result.summary, /1 message across 1 channel/);
  });

  it("still returns the built digest when the migration is not applied", async () => {
    const result = await generateDigest(
      GUILD,
      "weekly",
      "dan's server 2",
      deps({ save: async () => null }),
    );
    assert.ok(result);
    assert.equal(result.id, 0);
    assert.equal(result.summary, "Espeon week.");
  });
});

describe("getOrGenerateDigest", () => {
  it("returns the stored digest when it covers the due window", async () => {
    const stored = digest({ periodStart: "2026-12-14", periodEnd: "2026-12-21" });
    let generated = 0;
    const result = await getOrGenerateDigest(GUILD, "weekly", "dan's server 2", {
      now: new Date("2026-12-24T15:00:00Z"),
      getLatest: async () => stored,
      listImports: async () => {
        generated += 1;
        return [];
      },
      listListings: async () => [],
    });
    assert.equal(result, stored);
    assert.equal(generated, 0);
  });

  it("generates when the stored digest is for an older window", async () => {
    const stored = digest({ periodStart: "2026-12-07", periodEnd: "2026-12-14" });
    const result = await getOrGenerateDigest(GUILD, "weekly", "dan's server 2", {
      now: new Date("2026-12-24T15:00:00Z"),
      getLatest: async () => stored,
      listImports: async () => [message()],
      listListings: async () => [],
      hasEarlier: async () => true,
      save: async (input) => digest({ ...input, id: 9 }),
      resolveUsernames: async () => new Map(),
      summarize: async () => Promise.resolve({ ok: true, text: JSON.stringify({ summary: "Fresh.", highlights: [], notes: [] }) }),
      cardName,
    });
    assert.ok(result);
    assert.equal(result.periodStart, "2026-12-14");
    assert.equal(result.summary, "Fresh.");
  });
});

describe("generateDueDigests", () => {
  function driverDeps(periods: DigestPeriod[]): DigestDeps {
    return {
      listServers: async () => [{ guildId: GUILD, name: "dan's server 2" }],
      listImports: async () => [message()],
      listListings: async () => [],
      hasEarlier: async () => true,
      save: async (input) => {
        periods.push(input.period);
        return digest({ ...input, id: 1 });
      },
      resolveUsernames: async () => new Map(),
      summarize: async () => Promise.resolve({ ok: true, text: JSON.stringify({ summary: "S.", highlights: [], notes: [] }) }),
      cardName,
    };
  }

  it("runs daily always, weekly on Mondays, monthly on the 1st", async () => {
    // Thursday Dec 24: daily only.
    const thursday: DigestPeriod[] = [];
    const thursdayResult = await generateDueDigests(new Date("2026-12-24T07:00:00Z"), driverDeps(thursday));
    assert.deepEqual(thursday, ["daily"]);
    assert.equal(thursdayResult.generated, 1);
    assert.equal(thursdayResult.failed, 0);

    // Monday Dec 28: daily + weekly.
    const monday: DigestPeriod[] = [];
    const mondayResult = await generateDueDigests(new Date("2026-12-28T07:00:00Z"), driverDeps(monday));
    assert.deepEqual(monday, ["daily", "weekly"]);
    assert.equal(mondayResult.generated, 2);

    // Tuesday Dec 1: daily + monthly.
    const first: DigestPeriod[] = [];
    const firstResult = await generateDueDigests(new Date("2026-12-01T07:00:00Z"), driverDeps(first));
    assert.deepEqual(first, ["daily", "monthly"]);
    assert.equal(firstResult.generated, 2);
  });

  it("one bad server never fails the run", async () => {
    const result = await generateDueDigests(new Date("2026-12-24T07:00:00Z"), {
      listServers: async () => [{ guildId: GUILD, name: "dan's server 2" }],
      listImports: async () => {
        throw new Error("boom");
      },
      listListings: async () => [],
    });
    assert.equal(result.generated, 0);
    assert.equal(result.failed, 1);
    assert.equal(result.errors.length, 1);
  });

  it("a server it cannot list is one failed run, not a crash", async () => {
    const result = await generateDueDigests(new Date("2026-12-24T07:00:00Z"), {
      listServers: async () => {
        throw new Error("no db");
      },
    });
    assert.equal(result.generated, 0);
    assert.equal(result.failed, 1);
  });

  it("labels periods", () => {
    assert.equal(periodLabel("daily"), "Daily");
    assert.equal(periodLabel("weekly"), "Weekly");
    assert.equal(periodLabel("monthly"), "Monthly");
  });
});
