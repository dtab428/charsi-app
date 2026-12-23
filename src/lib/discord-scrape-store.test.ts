import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
  buildPullRunStats,
  recordPullRun,
  type PullRunChannel,
  type PullRunStats,
} from "./discord-scrape-store";

// Per-run stats — the capacity trail (spec §15.1, migration 028).
// recordPullRun is tested against an injected insert: no Discord, no
// Postgres is ever touched. The route half is covered by
// src/app/api/cron/discord-pull/route.test.ts.

function channel(overrides: Partial<PullRunChannel> = {}): PullRunChannel {
  return {
    guildId: "1169678288780804176",
    channelId: "1584680973507891260",
    fetched: 0,
    drafted: 0,
    skipped: 0,
    skippedNoPrice: 0,
    failed: 0,
    ...overrides,
  };
}

function stats(overrides: Partial<PullRunStats> = {}): PullRunStats {
  return {
    serversPulled: 1,
    channelsPulled: 1,
    messagesFetched: 10,
    draftsCreated: 2,
    skipped: 3,
    failed: 0,
    durationMs: 1234,
    errors: [],
    ...overrides,
  };
}

describe("buildPullRunStats", () => {
  it("folds per-channel counts into one run row", () => {
    const row = buildPullRunStats(
      [
        channel({ fetched: 10, drafted: 2, skipped: 1, skippedNoPrice: 1, failed: 0 }),
        channel({ guildId: "222222222222222222", channelId: "222222222222222222", fetched: 5, drafted: 1, skipped: 2, failed: 1 }),
      ],
      1500,
    );
    assert.equal(row.serversPulled, 2);
    assert.equal(row.channelsPulled, 2);
    assert.equal(row.messagesFetched, 15);
    assert.equal(row.draftsCreated, 3);
    // skipped combines every skip reason, including no-price skips.
    assert.equal(row.skipped, 4);
    assert.equal(row.failed, 1);
    assert.equal(row.durationMs, 1500);
    assert.deepEqual(row.errors, []);
  });

  it("counts distinct servers, not channels", () => {
    const row = buildPullRunStats(
      [
        channel({ fetched: 1 }),
        channel({ channelId: "999999999999999999", fetched: 1 }),
      ],
      10,
    );
    assert.equal(row.serversPulled, 1);
    assert.equal(row.channelsPulled, 2);
  });

  it("records one error entry per problem channel, with the timeout flag", () => {
    const row = buildPullRunStats(
      [
        channel({ error: "Discord did not answer in time.", timeout: true }),
        channel({ guildId: "222222222222222222", channelId: "222222222222222222", error: "Discord did not return the channel history." }),
        channel({ channelId: "333333333333333333" }),
      ],
      10,
    );
    assert.deepEqual(row.errors, [
      { guild_id: "1169678288780804176", channel_id: "1584680973507891260", error: "Discord did not answer in time.", timeout: true },
      { guild_id: "222222222222222222", channel_id: "222222222222222222", error: "Discord did not return the channel history.", timeout: false },
    ]);
  });

  it("an empty run is all zeros", () => {
    assert.deepEqual(buildPullRunStats([], 42), {
      serversPulled: 0,
      channelsPulled: 0,
      messagesFetched: 0,
      draftsCreated: 0,
      skipped: 0,
      failed: 0,
      durationMs: 42,
      errors: [],
    });
  });
});

describe("recordPullRun", () => {
  const realError = console.error;
  let logged: unknown[][] = [];
  after(() => {
    console.error = realError;
  });

  it("inserts the row with the right columns, in order", async () => {
    const calls: { text: string; params: unknown[] }[] = [];
    await recordPullRun(stats({ errors: [{ guild_id: "1169678288780804176", channel_id: "1584680973507891260", error: "boom", timeout: false }] }), {
      insert: async (text, params) => {
        calls.push({ text, params });
      },
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /INSERT INTO discord_pull_runs/);
    assert.match(calls[0].text, /servers_pulled, channels_pulled, messages_fetched, drafts_created, skipped, failed, duration_ms, errors/);
    assert.match(calls[0].text, /\$8::jsonb/);
    assert.deepEqual(calls[0].params, [
      1,
      1,
      10,
      2,
      3,
      0,
      1234,
      JSON.stringify([{ guild_id: "1169678288780804176", channel_id: "1584680973507891260", error: "boom", timeout: false }]),
    ]);
  });

  it("swallows a missing table (migration 028 not applied yet) silently", async () => {
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    logged = [];
    const missingTable = Object.assign(new Error('relation "discord_pull_runs" does not exist'), { code: "42P01" });
    await recordPullRun(stats(), {
      insert: async () => {
        throw missingTable;
      },
    });
    assert.deepEqual(logged, []);
  });

  it("swallows any other insert failure after logging it — the pull is unaffected", async () => {
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    logged = [];
    await recordPullRun(stats(), {
      insert: async () => {
        throw new Error("connection reset");
      },
    });
    assert.equal(logged.length, 1);
    assert.match(String(logged[0][0]), /failed to record pull run stats/);
  });
});
