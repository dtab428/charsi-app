import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { buildGraderOnlySoldQuery, buildSoldQuery, fetchSoldComps, parseSoldCompsResponse, soldCompsConfigured } from "./soldcomps";
import type { PublicCard } from "./types";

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
    const result = await fetchSoldComps("dragonite fossil psa 9", 10);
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
    assert.deepEqual(await fetchSoldComps("dragonite fossil"), {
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
    assert.deepEqual(await fetchSoldComps("dragonite fossil"), {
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
    const result = await fetchSoldComps("dragonite fossil");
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
