import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

// GET /api/servers/[guildId]/bot-status — has the bot joined the
// server yet, and what channels can it see? The join page's
// channels checklist polls this route until the bot shows up, so
// the user never has to reload after authorizing. Read-only: no
// database is ever touched. Only the edges are stubbed, via
// require-cache injection before the route module is first loaded
// (same pattern as the discord-pull route test).

const GUILD = "1169678288780804176";
const OWNER = "148966559056920577";

let signedIn: boolean = true;
let guildIn: boolean = true;
let guildChannels: { id: string; name: string; type: number }[] = [
  { id: "111", name: "buy-graded", type: 0 },
  { id: "222", name: "general", type: 0 },
];

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

let GET: (request: Request, ctx: { params: Promise<{ guildId: string }> }) => Promise<Response>;

before(async () => {
  inject("@/lib/market-guard", {
    guardAuthed: async () =>
      signedIn
        ? { user: { id: OWNER, name: "Vexius" } }
        : { response: Response.json({ error: "Sign in with Discord first." }, { status: 401 }) },
  });
  inject("@/lib/discord-guild", {
    fetchGuild: async () =>
      guildIn ? { id: GUILD, name: "dan's server 2", icon: null, ownerId: OWNER } : null,
    fetchGuildChannels: async () => guildChannels,
  });
  ({ GET } = await import("./route"));
});

function request() {
  return new Request(`http://localhost:3000/api/servers/${GUILD}/bot-status`, {
    headers: { accept: "application/json" },
  });
}

function ctx() {
  return { params: Promise.resolve({ guildId: GUILD }) };
}

function reset() {
  signedIn = true;
  guildIn = true;
  guildChannels = [
    { id: "111", name: "buy-graded", type: 0 },
    { id: "222", name: "general", type: 0 },
  ];
}

describe("GET /api/servers/[guildId]/bot-status", () => {
  it("needs a sign-in", async () => {
    reset();
    signedIn = false;
    const response = await GET(request(), ctx());
    assert.equal(response.status, 401);
  });

  it("reports the bot as not in when Discord cannot see the guild", async () => {
    reset();
    guildIn = false;
    const response = await GET(request(), ctx());
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; botIn: boolean; channels: unknown[] };
    assert.equal(body.ok, true);
    assert.equal(body.botIn, false);
    assert.deepEqual(body.channels, []);
  });

  it("reports the bot in with its channels, id + name only", async () => {
    reset();
    const response = await GET(request(), ctx());
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      ok: boolean;
      botIn: boolean;
      channels: { id: string; name: string }[];
    };
    assert.equal(body.ok, true);
    assert.equal(body.botIn, true);
    assert.deepEqual(body.channels, [
      { id: "111", name: "buy-graded" },
      { id: "222", name: "general" },
    ]);
  });

  it("distinguishes bot-in-but-no-channels from bot-not-in", async () => {
    reset();
    guildChannels = [];
    const response = await GET(request(), ctx());
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; botIn: boolean; channels: unknown[] };
    assert.equal(body.botIn, true);
    assert.deepEqual(body.channels, []);
  });
});
