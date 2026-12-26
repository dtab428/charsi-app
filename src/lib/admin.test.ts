import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_PER_SALE_BPS, adminUserId, cronStatus, getAdminUsers, getCronHealth, getDeliveryWatchPanel, isAdminUser, isAdminUserId, pullRunHistory } from "./admin";

// Admin panel gate + cron health rules (spec §37). The gate is Dan's
// Discord user id in ADMIN_DISCORD_USER_ID — never an invented id, and
// a missing/invalid value means nobody is admin.

test("gate reads ADMIN_DISCORD_USER_ID, nothing else", () => {
  const saved = process.env.ADMIN_DISCORD_USER_ID;
  try {
    process.env.ADMIN_DISCORD_USER_ID = "148966559056920577";
    assert.equal(adminUserId(), "148966559056920577");
    assert.equal(isAdminUser({ id: "148966559056920577", name: "Dan", avatar: null, provider: "discord" }), true);
    assert.equal(isAdminUser({ id: "999", name: "Someone", avatar: null, provider: "discord" }), false);
    assert.equal(isAdminUser(null), false);
    process.env.ADMIN_DISCORD_USER_ID = "not-a-snowflake";
    assert.equal(adminUserId(), null);
    assert.equal(isAdminUser({ id: "not-a-snowflake", name: "Dan", avatar: null, provider: "discord" }), false);
    delete process.env.ADMIN_DISCORD_USER_ID;
    assert.equal(adminUserId(), null);
    assert.equal(isAdminUser({ id: "148966559056920577", name: "Dan", avatar: null, provider: "discord" }), false);
  } finally {
    if (saved !== undefined) process.env.ADMIN_DISCORD_USER_ID = saved;
    else delete process.env.ADMIN_DISCORD_USER_ID;
  }
});

test("per-sale take reported by the panel is the decided 2%", () => {
  assert.equal(ADMIN_PER_SALE_BPS, 200);
});

test("id-only gate matches the session gate, and fails closed", () => {
  const saved = process.env.ADMIN_DISCORD_USER_ID;
  try {
    process.env.ADMIN_DISCORD_USER_ID = "148966559056920577";
    assert.equal(isAdminUserId("148966559056920577"), true);
    assert.equal(isAdminUserId("999"), false);
    assert.equal(isAdminUserId(null), false);
    assert.equal(isAdminUserId(undefined), false);
    delete process.env.ADMIN_DISCORD_USER_ID;
    assert.equal(isAdminUserId("148966559056920577"), false);
  } finally {
    if (saved !== undefined) process.env.ADMIN_DISCORD_USER_ID = saved;
    else delete process.env.ADMIN_DISCORD_USER_ID;
  }
});

test("cron status: errors always fail, no activity is never ok", () => {
  const now = new Date("2026-12-25T12:00:00Z");
  const fiveMinAgo = new Date("2026-12-25T11:55:00Z");
  assert.equal(cronStatus(fiveMinAgo, 15, 0, now), "ok");
  assert.equal(cronStatus(fiveMinAgo, 15, 2, now), "failing");
  assert.equal(cronStatus(null, 15, 0, now), "unknown");
  assert.equal(cronStatus(null, 1440, 0, now), "unknown");
});

test("cron status: stale past twice the interval", () => {
  const now = new Date("2026-12-25T12:00:00Z");
  // 15-min pull: 31 minutes since the last run is stale.
  assert.equal(cronStatus(new Date("2026-12-25T11:29:00Z"), 15, 0, now), "stale");
  // Daily cron: 36 hours since the last activity is stale.
  assert.equal(cronStatus(new Date("2026-12-23T23:00:00Z"), 1440, 0, now), "stale");
  assert.equal(cronStatus(new Date("2026-12-24T12:00:00Z"), 1440, 0, now), "ok");
});

test("pull run history: streak, failing-since, and last error", () => {
  // Newest first: 3 erroring runs, then an ok run, then older errors.
  // The streak is 3 — the older errors don't extend it, the ok run breaks it.
  const rows = [
    { run_at: "2026-12-25T06:00:00Z", errors: [{ guild_id: "1", channel_id: "2", error: "Discord rejected the bot token (HTTP 401).", timeout: false }], messages_fetched: 0, drafts_created: 0 },
    { run_at: "2026-12-25T05:45:00Z", errors: ["Discord did not return the channel history."], messages_fetched: 0, drafts_created: 0 },
    { run_at: "2026-12-25T05:30:00Z", errors: [{ guild_id: "1", channel_id: "2", error: "Discord did not return the channel history.", timeout: false }], messages_fetched: 0, drafts_created: 0 },
    { run_at: "2026-12-25T05:15:00Z", errors: [], messages_fetched: 4, drafts_created: 1 },
    { run_at: "2026-12-25T05:00:00Z", errors: ["old boom"], messages_fetched: 0, drafts_created: 0 },
  ];
  const parsed = pullRunHistory(rows);
  assert.equal(parsed.history.length, 5);
  assert.equal(parsed.consecutiveFailures, 3);
  assert.equal(parsed.failingSince, "2026-12-25T05:30:00Z");
  assert.equal(parsed.lastError, "Discord rejected the bot token (HTTP 401).");
  assert.equal(parsed.history[0]?.ok, false);
  assert.equal(parsed.history[3]?.ok, true);
});

test("pull run history: latest run ok means no streak, no failing-since", () => {
  const parsed = pullRunHistory([
    { run_at: "2026-12-25T06:00:00Z", errors: [], messages_fetched: 2, drafts_created: 1 },
    { run_at: "2026-12-25T05:45:00Z", errors: ["boom"], messages_fetched: 0, drafts_created: 0 },
  ]);
  assert.equal(parsed.consecutiveFailures, 0);
  assert.equal(parsed.failingSince, null);
  assert.equal(parsed.lastError, null);
});

test("pull run history: empty rows read empty, never throws", () => {
  const parsed = pullRunHistory([]);
  assert.deepEqual(parsed.history, []);
  assert.equal(parsed.consecutiveFailures, 0);
  assert.equal(parsed.failingSince, null);
  assert.equal(parsed.lastError, null);
});

test("cron health degrades to unknown with empty pull history without a database", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const crons = await getCronHealth(new Date("2026-12-25T12:00:00Z"));
    const pull = crons.find((cron) => cron.id === "discord-pull");
    assert.equal(pull?.status, "unknown");
    assert.deepEqual(pull?.history, []);
    assert.equal(pull?.failingSince, null);
    assert.equal(pull?.lastError, null);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});

test("delivery watch panel degrades to empty without a database — never throws", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.deepEqual(await getDeliveryWatchPanel(), { atRisk: [], lastFlaggedAt: null, openFlags: 0 });
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});

test("user list degrades to empty without a database — never throws", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.deepEqual(await getAdminUsers(), []);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});
