import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

// POST /api/fake-watch — Dan-only add path (single + batch seed).
//
// The route runs for real (real validation); only the edges are
// stubbed, via require-cache injection before the route module is
// first loaded — `mock.module` is ESM-only and tsx compiles these
// tests to CJS, so injection is the way the stubs get in. No
// Postgres, no live service is ever touched.

const ADMIN_ID = "148966559056920577";
const OTHER_ID = "111111111111111111";

process.env.ADMIN_DISCORD_USER_ID = ADMIN_ID;

let currentUserId: string | null = ADMIN_ID;

const createdSingles: unknown[] = [];
const createdBatches: unknown[][] = [];

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

let POST: (request: Request) => Promise<Response>;

before(async () => {
  inject("@/lib/session", {
    currentUser: async () => (currentUserId ? { id: currentUserId, name: "Dan", avatar: null, provider: "discord" } : null),
  });
  inject("@/lib/fake-watch-store", {
    createFakeWatchEntry: async (input: unknown) => {
      createdSingles.push(input);
      return { id: 1, ...(input as object) };
    },
    createFakeWatchEntries: async (inputs: unknown[]) => {
      createdBatches.push(inputs);
      return { created: inputs.map((input, i) => ({ id: i + 1, ...(input as object) })), skipped: 0 };
    },
  });
  ({ POST } = await import("./route"));
});

function post(body: unknown): Promise<Response> {
  return POST(
    new Request("http://localhost/api/fake-watch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("POST /api/fake-watch", () => {
  it("adds one entry for Dan", async () => {
    currentUserId = ADMIN_ID;
    createdSingles.length = 0;
    const response = await post({
      ebayItemId: "123456789012",
      cardName: "Charizard Base Set",
      signals: ["holo-dark"],
    });
    assert.equal(response.status, 201);
    const payload = (await response.json()) as { ok: boolean };
    assert.equal(payload.ok, true);
    assert.equal(createdSingles.length, 1);
  });

  it("rejects a non-admin with 403 and writes nothing", async () => {
    currentUserId = OTHER_ID;
    createdSingles.length = 0;
    const response = await post({ ebayItemId: "123456789012", cardName: "Charizard Base Set" });
    assert.equal(response.status, 403);
    assert.equal(createdSingles.length, 0);
  });

  it("rejects a signed-out caller with 401", async () => {
    currentUserId = null;
    const response = await post({ ebayItemId: "123456789012", cardName: "Charizard Base Set" });
    assert.equal(response.status, 401);
  });

  it("rejects an invalid entry with 400", async () => {
    currentUserId = ADMIN_ID;
    const response = await post({ ebayItemId: "abc", cardName: "Charizard" });
    assert.equal(response.status, 400);
  });

  it("accepts a batch seed and reports created/skipped", async () => {
    currentUserId = ADMIN_ID;
    createdBatches.length = 0;
    const response = await post({
      entries: [
        { ebayItemId: "123456789012", cardName: "Charizard Base Set" },
        { cardName: "Card not named in post", source: "discord-fakes-channel", sourceMessageId: "120000000000000002" },
      ],
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { ok: boolean; created: number; skipped: number };
    assert.equal(payload.ok, true);
    assert.equal(payload.created, 2);
    assert.equal(payload.skipped, 0);
    assert.equal(createdBatches.length, 1);
  });
});
