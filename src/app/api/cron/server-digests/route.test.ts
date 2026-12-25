import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

// Server digests cron route (spec §27, slice 24) — the route runs for
// real; only the generation is stubbed, via require-cache injection
// before the route module is first loaded (same pattern as the
// discord-pull route test: mock.module is ESM-only, tsx compiles to
// CJS). No Discord, no Postgres, no Gemini is ever touched.

const TEST_SECRET = ["test", "cron", "secret"].join("-");
process.env.CRON_SECRET = TEST_SECRET;

type GenerateBehavior = "ok" | "throw";
let generateBehavior: GenerateBehavior = "ok";

/** Calls the route handed to generateDueDigests, in order. */
const generatedCalls: Date[] = [];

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
  inject("@/lib/server-digest", {
    generateDueDigests: async (now: Date) => {
      generatedCalls.push(now);
      if (generateBehavior === "throw") throw new Error("no db");
      return { generated: 2, quiet: 1, failed: 0, errors: [] };
    },
  });
  ({ GET } = await import("./route"));
});

function request(secret: string | null) {
  return new Request("http://localhost:3000/api/cron/server-digests", {
    headers: secret === null ? {} : { authorization: `Bearer ${secret}` },
  });
}

describe("GET /api/cron/server-digests", () => {
  it("answers 503 while CRON_SECRET is unset", async () => {
    const saved = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    try {
      const response = await GET(request(null));
      assert.equal(response.status, 503);
    } finally {
      process.env.CRON_SECRET = saved;
    }
  });

  it("answers 401 for the wrong secret", async () => {
    const response = await GET(request("wrong-secret"));
    assert.equal(response.status, 401);
    assert.equal(generatedCalls.length, 0);
  });

  it("runs the generation and reports the result", async () => {
    const before = generatedCalls.length;
    const response = await GET(request(TEST_SECRET));
    assert.equal(response.status, 200);
    assert.equal(generatedCalls.length, before + 1);
    const body = (await response.json()) as { ok: boolean; generated: number; quiet: number; failed: number };
    assert.equal(body.ok, true);
    assert.equal(body.generated, 2);
    assert.equal(body.quiet, 1);
    assert.equal(body.failed, 0);
  });

  it("answers 503 when generation throws", async () => {
    generateBehavior = "throw";
    try {
      const response = await GET(request(TEST_SECRET));
      assert.equal(response.status, 503);
    } finally {
      generateBehavior = "ok";
    }
  });
});
