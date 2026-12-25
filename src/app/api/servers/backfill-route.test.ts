import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

// POST /api/servers/[guildId]/backfill — onboarding backfill queue.
// The route runs for real; only the edges are stubbed, via
// require-cache injection before the route module is first loaded
// (same pattern as the discord-pull route test). No Discord, no
// Postgres, no live service is ever touched.

const GUILD = "1169678288780804176";
const CHANNEL = "1584680973507891260";
const OWNER = "148966559056920577";

let signedIn: boolean = true;
let callerId: string = OWNER;
let isManager: boolean = true;
let enlisted: boolean = true;
let optedIn: string[] = [CHANNEL];
let createResult: "run" | "missing" = "run";
let created: { guildId: string; channelId: string; windowDays: number }[] = [];

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

let POST: (request: Request, ctx: { params: Promise<{ guildId: string }> }) => Promise<Response>;

before(async () => {
  inject("@/lib/session", {
    currentUser: async () => (signedIn ? { id: callerId, name: "Vexius" } : null),
  });
  inject("@/lib/discord-guild", {
    fetchGuildMember: async () => ({ roles: isManager ? ["staff-role"] : [] }),
  });
  inject("@/lib/guild-config", {
    getGuildConfig: async () => (enlisted ? { guildId: GUILD, enabled: true, ownerId: OWNER, roleGating: { staffRoleIds: ["staff-role"] } } : null),
    canManageServer: (userId: string, config: { ownerId: string }, memberRoles: string[] | null) => {
      if (config.ownerId === userId) return true;
      return (memberRoles ?? []).includes("staff-role");
    },
    listMonitoredChannels: async () => optedIn.map((channelId) => ({ channelId, kind: "both", enabled: true })),
  });
  inject("@/lib/discord-backfill", {
    BACKFILL_WINDOW_DAYS: [7, 30],
    isBackfillWindowDays: (value: unknown) => value === 7 || value === 30,
    createBackfillRun: async (input: { guildId: string; channelId: string; windowDays: number }) => {
      created.push(input);
      if (createResult === "missing") return null;
      return {
        id: `run-${input.channelId}`,
        guildId: input.guildId,
        channelId: input.channelId,
        windowDays: input.windowDays,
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
        createdBy: OWNER,
        createdAt: "2026-12-25T01:30:00.000Z",
        updatedAt: "2026-12-25T01:30:00.000Z",
        finishedAt: null,
      };
    },
    listBackfillRuns: async () => [],
    backfillSummary: (run: { status: string }) => `status ${run.status}`,
  });
  ({ POST } = await import("./[guildId]/backfill/route"));
});

function request(body: unknown) {
  return new Request("http://localhost:3000/api/servers/1169678288780804176/backfill", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
}

function ctx() {
  return { params: Promise.resolve({ guildId: GUILD }) };
}

function reset() {
  signedIn = true;
  callerId = OWNER;
  isManager = true;
  enlisted = true;
  optedIn = [CHANNEL];
  createResult = "run";
  created = [];
}

describe("POST /api/servers/[guildId]/backfill", () => {
  it("queues one run per opted-in channel for the chosen window", async () => {
    reset();
    const response = await POST(request({ channelIds: [CHANNEL], windowDays: 30 }), ctx());
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; runs: { channelId: string; windowDays: number }[] };
    assert.equal(body.ok, true);
    assert.equal(body.runs.length, 1);
    assert.equal(body.runs[0]?.channelId, CHANNEL);
    assert.equal(body.runs[0]?.windowDays, 30);
    assert.equal(created.length, 1);
  });

  it("needs a sign-in", async () => {
    reset();
    signedIn = false;
    const response = await POST(request({ channelIds: [CHANNEL], windowDays: 7 }), ctx());
    assert.equal(response.status, 401);
  });

  it("rejects a window that isn't 7 or 30 days", async () => {
    reset();
    const response = await POST(request({ channelIds: [CHANNEL], windowDays: 14 }), ctx());
    assert.equal(response.status, 400);
    assert.equal(created.length, 0);
  });

  it("rejects an empty channel list", async () => {
    reset();
    const response = await POST(request({ channelIds: [], windowDays: 7 }), ctx());
    assert.equal(response.status, 400);
  });

  it("404s when the server is not enlisted", async () => {
    reset();
    enlisted = false;
    const response = await POST(request({ channelIds: [CHANNEL], windowDays: 7 }), ctx());
    assert.equal(response.status, 404);
    assert.equal(created.length, 0);
  });

  it("403s when the caller can't manage the server", async () => {
    reset();
    callerId = "999999999999999999";
    isManager = false;
    const response = await POST(request({ channelIds: [CHANNEL], windowDays: 7 }), ctx());
    assert.equal(response.status, 403);
    assert.equal(created.length, 0);
  });

  it("rejects channels that aren't opted in", async () => {
    reset();
    optedIn = [];
    const response = await POST(request({ channelIds: [CHANNEL], windowDays: 7 }), ctx());
    assert.equal(response.status, 400);
    assert.equal(created.length, 0);
  });

  it("503s with the migration name when the table isn't there", async () => {
    reset();
    createResult = "missing";
    const response = await POST(request({ channelIds: [CHANNEL], windowDays: 7 }), ctx());
    assert.equal(response.status, 503);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /migration 038/);
  });
});
