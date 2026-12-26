import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BACKFILL_MAX_PAGES_PER_RUN,
  backfillSummary,
  isBackfillTerminalError,
  runBackfillChunk,
  type BackfillRun,
} from "./discord-backfill";
import type { DiscordMessage } from "./discord-scrape";
import type { IndexedCatalog } from "./catalog";

// Onboarding backfill — the chunk runner. No Discord, no Postgres:
// the fetch, the import runner and the store are all stubbed.

const GUILD = "1169678288780804176";
const CHANNEL = "1584680973507891260";
const ORIGIN = "https://charsi-app.vercel.app";

function message(overrides: Partial<DiscordMessage> = {}): DiscordMessage {
  return {
    id: "120000000000000001",
    content: "WTS Karen's Umbreon PSA 8 $2000",
    author: { id: "111111111111111111", username: "dtab428", global_name: "Dan", avatar: "abcdef" },
    timestamp: "2026-12-20T10:00:00.000+00:00",
    attachments: [],
    embeds: [],
    ...overrides,
  };
}

function run(overrides: Partial<BackfillRun> = {}): BackfillRun {
  return {
    id: "run-1",
    guildId: GUILD,
    channelId: CHANNEL,
    windowDays: 7,
    cutoff: "2026-12-18T01:30:00.000Z",
    status: "queued",
    cursorBefore: null,
    pagesFetched: 0,
    scanned: 0,
    drafted: 0,
    skipped: 0,
    alreadyImported: 0,
    failed: 0,
    incompleteReason: null,
    error: null,
    createdBy: "148966559056920577",
    createdAt: "2026-12-25T01:30:00.000Z",
    updatedAt: "2026-12-25T01:30:00.000Z",
    finishedAt: null,
    ...overrides,
  };
}

const catalog = { cards: [] } as unknown as IndexedCatalog;

describe("runBackfillChunk", () => {
  it("imports only in-window messages, oldest first, and completes at the cutoff", async () => {
    const calls: string[] = [];
    const updates: unknown[] = [];
    const fetched = [
      message({ id: "120000000000000003", timestamp: "2026-12-20T10:00:00.000+00:00" }),
      message({ id: "120000000000000002", timestamp: "2026-12-19T10:00:00.000+00:00" }),
      message({ id: "120000000000000001", timestamp: "2026-12-10T10:00:00.000+00:00" }),
    ];
    const result = await runBackfillChunk(
      run(),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async () => ({ configured: true, ok: true, messages: fetched, contentEmpty: false }),
        importFn: async (input) => {
          calls.push(input.message.id);
          return {
            outcome: "drafted",
            drafted: 1,
            skipped: 0,
            skippedNoPrice: 0,
            failed: 0,
            reposted: 0,
            collectionMatched: 0,
            draftedListings: [],
          };
        },
        listImportedFn: async () => new Set<string>(),
        updateFn: async (_id, patch) => {
          updates.push(patch);
        },
      },
    );
    // Only the two in-window messages import, oldest first; the
    // Dec 10 message is out of the 7-day window and ends the run.
    assert.deepEqual(calls, ["120000000000000002", "120000000000000003"]);
    assert.equal(result.status, "complete");
    assert.equal(result.scanned, 2);
    assert.equal(result.drafted, 2);
    assert.equal(result.reachedCutoff, true);
    assert.equal((updates[0] as { status: string }).status, "complete");
  });

  it("completes when history is exhausted (short page, no cutoff hit)", async () => {
    const result = await runBackfillChunk(
      run(),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async () => ({
          configured: true,
          ok: true,
          messages: [message({ id: "120000000000000002", timestamp: "2026-12-20T10:00:00.000+00:00" })],
          contentEmpty: false,
        }),
        importFn: async () => ({
          outcome: "drafted",
          drafted: 1,
          skipped: 0,
          skippedNoPrice: 0,
          failed: 0,
          reposted: 0,
          collectionMatched: 0,
          draftedListings: [],
        }),
        listImportedFn: async () => new Set<string>(),
        updateFn: async () => undefined,
      },
    );
    assert.equal(result.status, "complete");
    assert.equal(result.scanned, 1);
    assert.equal(result.drafted, 1);
  });

  it("stays running after a full page inside the window, and pages before the oldest fetched", async () => {
    const seenBefore: (string | undefined)[] = [];
    const saved: { cursorBefore?: string | null; status?: string }[] = [];
    const page = Array.from({ length: 100 }, (_, index) =>
      message({ id: `120000000000000${String(100 + index).padStart(3, "0")}`, timestamp: "2026-12-20T10:00:00.000+00:00" }),
    );
    const result = await runBackfillChunk(
      run(),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async (_channelId, opts) => {
          seenBefore.push(opts?.before);
          return { configured: true, ok: true, messages: page, contentEmpty: false };
        },
        importFn: async () => ({
          outcome: "drafted",
          drafted: 1,
          skipped: 0,
          skippedNoPrice: 0,
          failed: 0,
          reposted: 0,
          collectionMatched: 0,
          draftedListings: [],
        }),
        listImportedFn: async () => new Set<string>(),
        updateFn: async (_id, patch) => {
          saved.push(patch);
        },
      },
    );
    assert.equal(result.status, "running");
    assert.equal(result.scanned, 100);
    assert.equal(seenBefore[0], undefined);
    assert.equal(saved[0]?.cursorBefore, page[page.length - 1]?.id);
  });

  it("counts already-imported messages instead of re-drafting them", async () => {
    const result = await runBackfillChunk(
      run(),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async () => ({
          configured: true,
          ok: true,
          messages: [message({ id: "120000000000000002", timestamp: "2026-12-20T10:00:00.000+00:00" })],
          contentEmpty: false,
        }),
        importFn: async () => ({
          outcome: "already-imported",
          drafted: 0,
          skipped: 0,
          skippedNoPrice: 0,
          failed: 0,
          reposted: 0,
          collectionMatched: 0,
          draftedListings: [],
        }),
        listImportedFn: async () => new Set<string>(["120000000000000002"]),
        updateFn: async () => undefined,
      },
    );
    assert.equal(result.status, "complete");
    assert.equal(result.alreadyImported, 1);
    assert.equal(result.drafted, 0);
  });

  it("a dead token fails the run for good; a timeout keeps it running for the next pull", async () => {
    const failed = await runBackfillChunk(
      run(),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async () => ({
          configured: true,
          ok: false,
          error: "Discord rejected the bot token (HTTP 401). The DISCORD_BOT_TOKEN in Vercel is no longer valid.",
          messages: [],
          contentEmpty: false,
        }),
        updateFn: async () => undefined,
      },
    );
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /401/);

    const retrying = await runBackfillChunk(
      run(),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async () => {
          throw new Error("socket hang up");
        },
        updateFn: async () => undefined,
      },
    );
    assert.equal(retrying.status, "running");
  });

  it("stops at the page budget and reports partial with the reason", async () => {
    const page = Array.from({ length: 100 }, (_, index) =>
      message({ id: `120000000000000${String(100 + index).padStart(3, "0")}`, timestamp: "2026-12-20T10:00:00.000+00:00" }),
    );
    const saved: { status?: string; incompleteReason?: string | null }[] = [];
    const result = await runBackfillChunk(
      run({ pagesFetched: BACKFILL_MAX_PAGES_PER_RUN - 1 }),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async () => ({ configured: true, ok: true, messages: page, contentEmpty: false }),
        importFn: async () => ({
          outcome: "drafted",
          drafted: 1,
          skipped: 0,
          skippedNoPrice: 0,
          failed: 0,
          reposted: 0,
          collectionMatched: 0,
          draftedListings: [],
        }),
        listImportedFn: async () => new Set<string>(),
        updateFn: async (_id, patch) => {
          saved.push(patch);
        },
      },
    );
    assert.equal(result.status, "partial");
    assert.match(result.incompleteReason ?? "", /Stopped after/);
    assert.equal(saved[0]?.status, "partial");
  });

  it("never throws — a failing import is counted, not fatal", async () => {
    const result = await runBackfillChunk(
      run(),
      { catalog, origin: ORIGIN },
      {
        fetchFn: async () => ({
          configured: true,
          ok: true,
          messages: [message({ id: "120000000000000002", timestamp: "2026-12-20T10:00:00.000+00:00" })],
          contentEmpty: false,
        }),
        importFn: async () => {
          throw new Error("boom");
        },
        listImportedFn: async () => new Set<string>(),
        updateFn: async () => undefined,
      },
    );
    assert.equal(result.status, "complete");
    assert.equal(result.failed, 1);
    assert.equal(result.drafted, 0);
  });
});

describe("isBackfillTerminalError", () => {
  it("treats 401/403 as terminal and anything else as retryable", () => {
    assert.equal(isBackfillTerminalError("Discord rejected the bot token (HTTP 401)."), true);
    assert.equal(isBackfillTerminalError("Forbidden (HTTP 403)."), true);
    assert.equal(isBackfillTerminalError("Discord did not answer in time."), false);
    assert.equal(isBackfillTerminalError("Discord is rate-limiting reads (HTTP 429)."), false);
  });
});

describe("backfillSummary", () => {
  it("says what happened in plain words for every status", () => {
    const base = run({ scanned: 12, drafted: 5 });
    assert.match(backfillSummary({ ...base, status: "complete" }), /Done — 12 posts scanned, 5 drafts/);
    assert.match(backfillSummary({ ...base, status: "running" }), /Importing… 12 posts scanned, 5 drafts so far/);
    assert.match(
      backfillSummary({ ...base, status: "partial", incompleteReason: "Stopped after 10,000 messages." }),
      /Partly done — 12 posts scanned, 5 drafts\. Stopped after 10,000 messages\./,
    );
    assert.match(backfillSummary({ ...base, status: "failed", error: "Discord rejected the bot token (HTTP 401)." }), /Couldn't read/);
  });
});
