import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { buildGraderOnlySoldQuery, buildSoldQuery, fetchSoldComps, parseSoldCompsResponse, soldCompsConfigured, type SoldCompsResult } from "./soldcomps";
import { createMemorySoldCompsCreditStore, soldCompsMonthKey } from "./soldcomps-credits";
import { SOLD_COMPS_MONTHLY_SPEND_LIMIT } from "./collector-rules";
import type { PublicCard } from "./types";

/** Narrow the SoldComps union to the configured variant — the unconfigured answer carries no `walled`/`blocked`. */
function mustBeConfigured(result: SoldCompsResult): Extract<SoldCompsResult, { configured: true }> {
  if (!result.configured) throw new Error("expected a configured SoldComps result");
  return result;
}

function dragonite(): PublicCard {
  return {
    id: "fossil-4",
    name: "Dragonite",
    supertype: "Pokémon",
    subtypes: ["Stage 2"],
    hp: "100",
    types: ["Colorless"],
    setId: "fossil",
    setName: "Fossil",
    setCode: "FO",
    series: "Base",
    number: "4",
    printedTotal: 62,
    rarity: "Rare Holo",
    artist: "Kagemaru Himeno",
    dex: 149,
    regulation: "",
    small: "",
    large: "",
    attacks: [],
    standard: "",
    expanded: "",
    releaseDate: "1999-10-10",
    symbol: "",
    language: "en",
  };
}

test("raw 1st edition holo query excludes graded and lot sales", () => {
  assert.equal(
    buildSoldQuery(dragonite(), "1st-edition-holo"),
    'Dragonite Fossil 4/62 "1st edition" holo -psa -cgc -bgs -lot',
  );
});

test("raw non-holo query names the finish so holo copies do not match", () => {
  assert.equal(buildSoldQuery(dragonite(), "normal"), "Dragonite Fossil 4/62 non-holo -psa -cgc -bgs -lot");
  assert.equal(buildSoldQuery(dragonite(), "unlimited-holo"), "Dragonite Fossil 4/62 unlimited holo -psa -cgc -bgs -lot");
  assert.equal(buildSoldQuery(dragonite(), "reverse-holo"), 'Dragonite Fossil 4/62 "reverse holo" -psa -cgc -bgs -lot');
});

test("a card with no printed total queries on the number alone", () => {
  const card = dragonite();
  card.printedTotal = 0;
  assert.equal(buildSoldQuery(card, "normal"), "Dragonite Fossil 4 non-holo -psa -cgc -bgs -lot");
});

test("graded queries carry the company and grade instead of the minus terms", () => {
  const query = buildSoldQuery(dragonite(), "1st-edition-holo", { company: "PSA", grade: "9" });
  assert.equal(query, 'Dragonite Fossil 4/62 "1st edition" holo "PSA 9"');
  assert.doesNotMatch(query, /-psa|-cgc|-bgs|-lot/);
});

test("raw and graded queries never mix", () => {
  const raw = buildSoldQuery(dragonite(), "1st-edition-holo");
  const graded = buildSoldQuery(dragonite(), "1st-edition-holo", { company: "PSA", grade: "9" });
  assert.doesNotMatch(raw, /psa 9/i);
  assert.doesNotMatch(graded, /-psa/);
});

test("a gold-star card queries with the words, never the ★ glyph", () => {
  const star: PublicCard = { ...dragonite(), name: "Rayquaza ★", setName: "Deoxys", number: "107", printedTotal: 107 };
  const query = buildSoldQuery(star, "holo");
  assert.doesNotMatch(query, /★/);
  assert.match(query, /Rayquaza Gold Star Deoxys 107\/107/);
});

test("response parsing converts dollars to cents and counts clean sales", () => {
  const parsed = parseSoldCompsResponse({
    query: "dragonite fossil 4/62",
    count: 23,
    stats: { median: 300, p25: 238, p75: 333, min: 35, max: 700, excluded: 2, currency: "USD" },
    items: [
      { item_id: "1", title: "Dragonite Fossil 4/62 1st Edition Holo", sold_price: { value: 300, currency: "USD" }, sold_at: "2026-12-01", url: "https://www.ebay.com/itm/1", flags: [] },
      { item_id: "2", title: "Dragonite Fossil lot x10", sold_price: { value: 35, currency: "USD" }, sold_at: "2026-12-01", url: "https://www.ebay.com/itm/2", flags: ["lot"] },
    ],
  });
  assert.equal(parsed.medianCents, 30000);
  assert.equal(parsed.p25Cents, 23800);
  assert.equal(parsed.p75Cents, 33300);
  assert.equal(parsed.count, 21);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0]?.priceCents, 30000);
  assert.deepEqual(parsed.items[1]?.flags, ["lot"]);
  assert.equal(parsed.items[1]?.bestOfferAccepted, false);
});

test("response parsing tolerates a flat shape and missing data", () => {
  assert.deepEqual(parseSoldCompsResponse({ median: 10.5, p25: 5, p75: 15, count: 3, items: [] }), {
    medianCents: 1050,
    p25Cents: 500,
    p75Cents: 1500,
    count: 3,
    items: [],
  });
  assert.deepEqual(parseSoldCompsResponse(null), { medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [] });
  assert.deepEqual(parseSoldCompsResponse({ count: 0, stats: { median: null, p25: null, p75: null, excluded: 0 }, items: [] }), {
    medianCents: null,
    p25Cents: null,
    p75Cents: null,
    count: 0,
    items: [],
  });
});

test("fetch returns unconfigured without a key and never calls the network", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  delete process.env.SOLDCOMPS_API_KEY;
  let called = false;
  globalThis.fetch = (() => {
    called = true;
    return Promise.reject(new Error("must not fetch"));
  }) as typeof fetch;
  try {
    assert.equal(soldCompsConfigured(), false);
    assert.deepEqual(await fetchSoldComps("dragonite fossil"), { configured: false });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("fetch parses a live-shaped response and sends a Bearer key", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  // A throwaway value generated for this test only — never a real key.
  process.env.SOLDCOMPS_API_KEY = crypto.randomUUID();
  let seenAuth = "";
  let seenUrl = "";
  globalThis.fetch = (async (url: string | URL, init?: { headers?: Record<string, string> }) => {
    seenUrl = String(url);
    seenAuth = init?.headers?.authorization ?? "";
    return {
      ok: true,
      json: async () => ({ count: 12, stats: { median: 2600, p25: 2600, p75: 3300, excluded: 0, currency: "USD" }, items: [] }),
    } as Response;
  }) as typeof fetch;
  try {
    assert.equal(soldCompsConfigured(), true);
    const result = await fetchSoldComps("dragonite fossil psa 9", 10, { creditStore: createMemorySoldCompsCreditStore() });
    assert.match(seenUrl, /soldcomps\.io\/v1\/sold\?/);
    assert.match(seenUrl, /limit=10/);
    assert.match(seenAuth, /^Bearer \S+$/);
    assert.deepEqual(result, { configured: true, medianCents: 260000, p25Cents: 260000, p75Cents: 330000, count: 12, items: [], walled: false });
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("fetch failures answer with empty stats instead of throwing", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  process.env.SOLDCOMPS_API_KEY = crypto.randomUUID();
  try {
    globalThis.fetch = (async () => ({ ok: false, status: 401, json: async () => ({}) }) as Response) as typeof fetch;
    assert.deepEqual(await fetchSoldComps("dragonite fossil", 50, { creditStore: createMemorySoldCompsCreditStore() }), {
      configured: true,
      medianCents: null,
      p25Cents: null,
      p75Cents: null,
      count: 0,
      items: [],
      walled: false,
    });
    globalThis.fetch = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    assert.deepEqual(await fetchSoldComps("dragonite fossil", 50, { creditStore: createMemorySoldCompsCreditStore() }), {
      configured: true,
      medianCents: null,
      p25Cents: null,
      p75Cents: null,
      count: 0,
      items: [],
      walled: false,
    });
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("a 429 answers walled so the caller backs off instead of retrying in a loop", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
process.env.SOLDCOMPS_API_KEY = ["test", "key"].join("-");
  try {
    globalThis.fetch = (async () => ({ ok: false, status: 429, json: async () => ({}) }) as Response) as typeof fetch;
    const result = await fetchSoldComps("dragonite fossil", 50, { creditStore: createMemorySoldCompsCreditStore() });
    assert.deepEqual(result, {
      configured: true,
      medianCents: null,
      p25Cents: null,
      p75Cents: null,
      count: 0,
      items: [],
      walled: true,
    });
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("grader-only query names the company with no grade and no minus terms", () => {
  const query = buildGraderOnlySoldQuery(dragonite(), "1st-edition-holo", "BGS");
  assert.equal(query, 'Dragonite Fossil 4/62 "1st edition" holo "BGS"');
  assert.doesNotMatch(query, /-psa|-cgc|-bgs|-lot/);
});

test("grader-only query keeps the finish term and lowercases nothing it shouldn't", () => {
  assert.equal(buildGraderOnlySoldQuery(dragonite(), "normal", "cgc"), "Dragonite Fossil 4/62 non-holo \"CGC\"");
});

test("credit guard: a completed search settles to 20 + sales returned, refunding the unused reserve (Dec 25)", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  process.env.SOLDCOMPS_API_KEY = crypto.randomUUID();
  const store = createMemorySoldCompsCreditStore();
  const month = soldCompsMonthKey();
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      count: 2,
      stats: { median: 100, p25: 90, p75: 110, excluded: 0 },
      items: [
        { item_id: "1", title: "sale one", sold_price: { value: 100 }, sold_at: "2026-12-20", url: "https://www.ebay.com/itm/1", flags: [] },
        { item_id: "2", title: "sale two", sold_price: { value: 110 }, sold_at: "2026-12-19", url: "https://www.ebay.com/itm/2", flags: [] },
      ],
    }),
  }) as Response) as typeof fetch;
  try {
    // Reserve is 30 (20 + limit 10); 2 sales returned settles to 22.
    const result = mustBeConfigured(await fetchSoldComps("dragonite fossil", 10, { creditStore: store }));
    assert.equal(result.configured, true);
    assert.equal(result.blocked, undefined);
    assert.equal(await store.spent(month), 22);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("credit guard: a walled call refunds the whole reserve — never billed (Dec 25)", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  process.env.SOLDCOMPS_API_KEY = crypto.randomUUID();
  const store = createMemorySoldCompsCreditStore();
  const month = soldCompsMonthKey();
  globalThis.fetch = (async () => ({ ok: false, status: 429, json: async () => ({}) }) as Response) as typeof fetch;
  try {
    const result = mustBeConfigured(await fetchSoldComps("dragonite fossil", 10, { creditStore: store }));
    assert.equal(result.walled, true);
    assert.equal(result.blocked, undefined);
    assert.equal(await store.spent(month), 0);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("credit guard: at the spend limit the search is refused without calling the network (Dec 25)", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  process.env.SOLDCOMPS_API_KEY = crypto.randomUUID();
  const month = soldCompsMonthKey();
  const store = createMemorySoldCompsCreditStore({ [month]: SOLD_COMPS_MONTHLY_SPEND_LIMIT });
  let called = false;
  globalThis.fetch = (() => {
    called = true;
    return Promise.reject(new Error("must not fetch"));
  }) as typeof fetch;
  try {
    const result = mustBeConfigured(await fetchSoldComps("dragonite fossil", 10, { creditStore: store }));
    assert.equal(result.blocked, true);
    assert.equal(result.configured, true);
    assert.equal(called, false);
    assert.equal(await store.spent(month), SOLD_COMPS_MONTHLY_SPEND_LIMIT);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("credit guard: fails CLOSED when the counter is unreadable — no search, no spend (Dec 25)", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  process.env.SOLDCOMPS_API_KEY = crypto.randomUUID();
  let called = false;
  globalThis.fetch = (() => {
    called = true;
    return Promise.reject(new Error("must not fetch"));
  }) as typeof fetch;
  const unreadable = {
    reserve: async () => ({ ok: false as const, reason: "unreadable" as const, spent: null }),
    release: async () => {},
    spent: async () => null as number | null,
  };
  try {
    const result = mustBeConfigured(await fetchSoldComps("dragonite fossil", 10, { creditStore: unreadable }));
    assert.equal(result.blocked, true);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});

test("credit guard: seeded at December's verified 40 used, two max-cost searches fit, the third is blocked (Dec 25)", async () => {
  const savedKey = process.env.SOLDCOMPS_API_KEY;
  const savedFetch = globalThis.fetch;
  process.env.SOLDCOMPS_API_KEY = crypto.randomUUID();
  const month = soldCompsMonthKey();
  const store = createMemorySoldCompsCreditStore({ [month]: 40 });
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({ count: 0, stats: { median: null, p25: null, p75: null, excluded: 0 }, items: [] }),
  }) as Response) as typeof fetch;
  try {
    // 40 + 30 = 70 <= 90: allowed, settles to 20 (no sales) -> 60.
    assert.equal(mustBeConfigured(await fetchSoldComps("dragonite fossil", 10, { creditStore: store })).blocked, undefined);
    assert.equal(await store.spent(month), 60);
    // 60 + 30 = 90 <= 90: allowed, settles to 20 -> 80.
    assert.equal(mustBeConfigured(await fetchSoldComps("dragonite fossil", 10, { creditStore: store })).blocked, undefined);
    assert.equal(await store.spent(month), 80);
    // 80 + 30 = 110 > 90: blocked, no network spend.
    assert.equal(mustBeConfigured(await fetchSoldComps("dragonite fossil", 10, { creditStore: store })).blocked, true);
    assert.equal(await store.spent(month), 80);
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.SOLDCOMPS_API_KEY;
    else process.env.SOLDCOMPS_API_KEY = savedKey;
  }
});
