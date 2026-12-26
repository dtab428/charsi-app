import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { GET } from "./route";
import type { CatalogFile } from "@/lib/catalog-sync";

process.env.CRON_SECRET = "test-cron-secret";

const CATALOG_DIR = path.join(process.cwd(), "data/catalog");

function authedRequest(url: string): Request {
  return new Request(url, { headers: { authorization: "Bearer test-cron-secret" } });
}

/** Upstream lists that exactly match the local catalog — nothing new anywhere. */
function matchingUpstreamFetch(): typeof fetch {
  const en = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "pokemon.json"), "utf8")) as CatalogFile;
  const jaSets: unknown[] = [];
  const jaCards: unknown[] = [];
  const chunkNames = fs
    .readdirSync(CATALOG_DIR)
    .filter((name) => /^pokemon-ja-\d+\.json$/.test(name))
    .sort();
  for (const name of chunkNames) {
    const chunk = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, name), "utf8")) as CatalogFile;
    for (const set of chunk.sets) {
      if (set.id.startsWith("ja-")) {
        jaSets.push({ id: set.id.slice(3), name: set.name, cardCount: { official: set.printed, total: set.total } });
      }
    }
    for (const card of chunk.cards) {
      jaCards.push({ id: card.id.slice(3), localId: card.num, name: card.name });
    }
  }
  const enSets = en.sets.map((set) => ({
    id: set.id,
    name: set.name,
    series: set.series,
    ptcgoCode: set.code,
    printedTotal: set.printed,
    total: set.total,
    releaseDate: set.released,
    images: { symbol: set.symbol },
  }));
  return (async (url: unknown) => {
    const href = String(url);
    let body: unknown = [];
    if (href.endsWith("/sets/en.json")) body = enSets;
    else if (href === "https://api.tcgdex.net/v2/ja/sets") body = jaSets;
    else if (href === "https://api.tcgdex.net/v2/ja/cards") body = jaCards;
    else throw new Error(`unexpected fetch in route test: ${href}`);
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  }) as typeof fetch;
}

describe("GET /api/cron/catalog-sync", () => {
  before(() => {
    globalThis.fetch = matchingUpstreamFetch();
  });

  afterEach(() => {
    globalThis.fetch = matchingUpstreamFetch();
  });

  it("answers 503 when CRON_SECRET is not set", async () => {
    delete process.env.CRON_SECRET;
    try {
      const response = await GET(authedRequest("http://localhost/api/cron/catalog-sync?dryRun=1"));
      assert.equal(response.status, 503);
    } finally {
      process.env.CRON_SECRET = "test-cron-secret";
    }
  });

  it("answers 401 on a wrong bearer token", async () => {
    const response = await GET(new Request("http://localhost/api/cron/catalog-sync?dryRun=1", { headers: { authorization: "Bearer wrong" } }));
    assert.equal(response.status, 401);
  });

  it("dry-run against the real catalog with matching upstream reports nothing to do", async () => {
    const response = await GET(authedRequest("http://localhost/api/cron/catalog-sync?dryRun=1"));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; checked: number; newSets: unknown[]; cardsAdded: number; pr: string };
    assert.equal(body.ok, true);
    assert.equal(body.checked, 177 + 205); // 177 EN sets + 205 JA sets (204 upstream + the curated ja-corocoro)
    assert.deepEqual(body.newSets, []);
    assert.equal(body.cardsAdded, 0);
    assert.equal(body.pr, "none");
  });
});
