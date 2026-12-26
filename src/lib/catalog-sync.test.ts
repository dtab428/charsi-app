import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  applyEnIngest,
  applyJaIngest,
  buildEnCardRow,
  buildEnSetRow,
  buildJaCardRow,
  buildJaSetRow,
  diffBackfillSets,
  diffNewSets,
  jaSetSymbol,
  loadLocalCatalogs,
  mergeJaShards,
  normPhrase,
  parseEnSet,
  parseJaSet,
  romajiJa,
  runCatalogSync,
  shardJaCatalog,
  speciesMapFromEnCards,
  type CatalogFile,
  type JaCardBuildContext,
} from "./catalog-sync";
import type { CatalogCard, CatalogSet } from "./types";

const CATALOG_DIR = path.join(process.cwd(), "data/catalog");

function emptyCurated(): JaCardBuildContext["curated"] {
  return { cards: {}, sets: {}, trainers: {}, adjectives: {}, images: {} };
}

function jaCtx(species: Map<number, string>, enSetIds: string[] = []): JaCardBuildContext {
  return { species, curated: emptyCurated(), enSetIds: new Set(enSetIds) };
}

describe("diffNewSets", () => {
  it("returns only genuinely new set ids", () => {
    assert.deepEqual(diffNewSets(["base1", "me6", "me7"], new Set(["base1", "me6"])), ["me7"]);
  });

  it("never re-ingests a set that is already present", () => {
    assert.deepEqual(diffNewSets(["me6"], new Set(["me6"])), []);
    assert.deepEqual(diffNewSets([], new Set(["me6"])), []);
  });
});

describe("diffBackfillSets", () => {
  it("flags a listed set with zero local cards that now has upstream cards", () => {
    const found = diffBackfillSets(new Map([["ja-ADV2", 53]]), [{ id: "ja-ADV2", cardCount: 0 }]);
    assert.deepEqual(found, [{ setId: "ja-ADV2", cardCount: 53 }]);
  });

  it("ignores sets that already have cards and sets with no upstream cards", () => {
    const found = diffBackfillSets(new Map([["ja-ADV2", 0]]), [
      { id: "ja-ADV2", cardCount: 0 },
      { id: "ja-M6a", cardCount: 176 },
    ]);
    assert.deepEqual(found, []);
  });
});

describe("romajiJa", () => {
  it("matches the Python builder on real names (verified against scripts/build-catalog-ja.py)", () => {
    assert.equal(romajiJa("カレンのウンブレオン"), "karen unbureon");
    assert.equal(romajiJa("ひかるミュウ"), "hikarumyuu");
    assert.equal(romajiJa("ニンジャスピナー"), "ninjasupinaa");
    assert.equal(romajiJa("ストームエメラルダ"), "sutoomuemeraruda");
    assert.equal(romajiJa("30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー"), "30th celebration puremiamudekkisetto eefi burakkii");
  });
});

describe("speciesMapFromEnCards", () => {
  it("votes the most common base species name per dex and skips trainer's Pokemon", () => {
    const cards = [
      { dex: 197, name: "Umbreon" },
      { dex: 197, name: "Umbreon ex" },
      { dex: 197, name: "Karen's Umbreon" },
      { dex: 25, name: "Pikachu" },
      { dex: 25, name: "Pikachu & Zekrom-GX" },
    ] as CatalogCard[];
    const map = speciesMapFromEnCards(cards);
    assert.equal(map.get(197), "Umbreon");
    assert.equal(map.get(25), "Pikachu");
  });
});

// Real upstream fixtures, fetched Dec 26 2026.
const ME6_CARD = {
  id: "me6-1",
  name: "Heracross",
  supertype: "Pokémon",
  subtypes: ["Basic"],
  hp: "130",
  types: ["Grass"],
  attacks: [{ name: "Spike Draw" }, { name: "High Horsepower" }],
  number: "1",
  artist: "Satoshi Ito",
  rarity: "Common",
  nationalPokedexNumbers: [214],
  legalities: { standard: "Legal", unlimited: "Legal", expanded: "Legal" },
  regulationMark: "J",
  images: { small: "https://images.scrydex.com/pokemon/me6-1/small", large: "https://images.scrydex.com/pokemon/me6-1/large" },
};

const ME6_SET = {
  id: "me6",
  name: "Delta Reign",
  series: "Mega Evolution",
  printedTotal: 103,
  total: 141,
  legalities: { unlimited: "Legal", standard: "Legal", expanded: "Legal" },
  ptcgoCode: "DLR",
  releaseDate: "2026/11/06",
  updatedAt: "2026/11/06 15:00:00",
  images: { symbol: "https://images.scrydex.com/pokemon/me6-symbol/symbol", logo: "https://images.scrydex.com/pokemon/me6-logo/logo" },
};

describe("EN row builders", () => {
  it("builds the same card row the Python builder wrote for me6-1", () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "pokemon.json"), "utf8")) as CatalogFile;
    const expected = catalog.cards.find((card) => card.id === "me6-1");
    assert.ok(expected, "me6-1 is in the catalog");
    assert.deepEqual(buildEnCardRow(ME6_CARD, "me6"), expected);
  });

  it("builds the same set row the Python builder wrote for me6", () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "pokemon.json"), "utf8")) as CatalogFile;
    const expected = catalog.sets.find((set) => set.id === "me6");
    assert.ok(expected, "me6 is in the catalog");
    assert.deepEqual(buildEnSetRow(parseEnSet(ME6_SET)!), expected);
  });

  it("keeps the EN set symbol from pokemon-tcg-data", () => {
    assert.equal(buildEnSetRow(parseEnSet(ME6_SET)!).symbol, "https://images.scrydex.com/pokemon/me6-symbol/symbol");
  });
});

const M6A_CARD_DETAIL = {
  category: "Pokemon",
  id: "M6a-001",
  illustrator: "Nelnal",
  localId: "001",
  name: "タマタマ",
  rarity: "None",
  dexId: [102],
  hp: 60,
  types: ["Grass"],
  stage: "Basic",
  attacks: [{ cost: ["Colorless"], name: "さいみんじゅつ" }],
  regulationMark: "J",
  legal: { standard: true, expanded: false },
};

const M6A_SET_DETAIL = {
  cardCount: { firstEd: 0, holo: 75, normal: 101, official: 103, reverse: 0, total: 176 },
  id: "M6a",
  legal: { expanded: false, standard: false },
  name: "30th CELEBRATION",
  releaseDate: "2026-09-16",
  serie: { id: "M", name: "ポケモンカードゲーム MEGA" },
};

describe("JA row builders", () => {
  it("builds a JA card row: species alias, None rarity dropped, imageless stays imageless", () => {
    const ctx = jaCtx(new Map([[102, "Exeggcute"]]));
    const row = buildJaCardRow({ id: "M6a-001", localId: "001", name: "タマタマ" }, M6A_CARD_DETAIL, ctx);
    assert.equal(row?.id, "ja-M6a-001");
    assert.equal(row?.name, "タマタマ");
    assert.equal(row?.alias, "Exeggcute");
    assert.equal(row?.rarity, "");
    assert.equal(row?.small, "");
    assert.equal(row?.large, "");
    assert.equal(row?.dex, 102);
    assert.equal(row?.reg, "J");
    assert.equal(row?.standard, "Legal");
    assert.equal(row?.expanded, "");
    assert.equal(row?.set, "ja-M6a");
    assert.equal(row?.num, "001");
    assert.ok(row?.search?.includes("exeggcute"));
    assert.ok(row?.search?.includes("tamatama"));
  });

  it("builds a trainer's Pokemon alias from the trainer map", () => {
    const ctx = jaCtx(new Map([[197, "Umbreon"]]));
    ctx.curated.trainers = { カレン: "Karen" };
    const row = buildJaCardRow(
      { id: "VS1-091", localId: "091", name: "カレンのウンブレオン" },
      { category: "Pokemon", name: "カレンのウンブレオン", dexId: [197], hp: 70, types: ["Darkness"], legal: {} },
      ctx,
    );
    assert.equal(row?.alias, "Karen's Umbreon");
  });

  it("builds the JA set row with symbol blank when TCGdex carries none", () => {
    const row = buildJaSetRow(parseJaSet(M6A_SET_DETAIL)!, M6A_SET_DETAIL, emptyCurated());
    assert.deepEqual(row, {
      id: "ja-M6a",
      name: "30th CELEBRATION",
      series: "ポケモンカードゲーム MEGA",
      code: "M6a",
      printed: 103,
      total: 176,
      released: "2026-09-16",
      symbol: "",
      lang: "ja",
    });
  });

  it("takes a logo/symbol from the TCGdex set detail when one exists, never invents one", () => {
    assert.equal(jaSetSymbol({ images: { logo: "https://example.test/logo.png" } }), "https://example.test/logo.png");
    assert.equal(jaSetSymbol({ symbol: "https://example.test/symbol.png" }), "https://example.test/symbol.png");
    assert.equal(jaSetSymbol(M6A_SET_DETAIL), "");
    assert.equal(jaSetSymbol({}), "");
  });
});

describe("shardJaCatalog", () => {
  it("re-sharding the committed JA catalog reproduces the committed chunks byte for byte", () => {
    const local = loadLocalCatalogs(CATALOG_DIR);
    const shards = shardJaCatalog(local.jaMerged);
    assert.equal(shards.length, local.jaChunks.length);
    for (let i = 0; i < shards.length; i++) {
      assert.equal(shards[i].name, local.jaChunks[i].name);
      assert.equal(shards[i].content, local.jaChunks[i].raw, `${shards[i].name} differs from the committed chunk`);
    }
  });
});

function fixtureEnFile(): CatalogFile {
  const sets: CatalogSet[] = [
    { id: "me6", name: "Delta Reign", series: "Mega Evolution", code: "DLR", printed: 103, total: 141, released: "2026/11/06", symbol: "https://images.scrydex.com/pokemon/me6-symbol/symbol" },
  ];
  const cards: CatalogCard[] = [
    {
      id: "me6-1", name: "Heracross", super: "Pokémon", subs: ["Basic"], hp: "130", types: ["Grass"], set: "me6",
      num: "1", rarity: "Common", artist: "Satoshi Ito", dex: 214, reg: "J",
      small: "https://images.scrydex.com/pokemon/me6-1/small", large: "https://images.scrydex.com/pokemon/me6-1/large",
      attacks: ["Spike Draw", "High Horsepower"], standard: "Legal", expanded: "Legal",
    },
  ];
  return { game: "pokemon", generatedFrom: "PokemonTCG/pokemon-tcg-data", cardCount: 1, sets, aliases: [{ phrase: "delta reign", sets: ["me6"] }], cards };
}

describe("applyEnIngest", () => {
  it("appends the set and its cards, updates cardCount, merges aliases — and never re-adds them", () => {
    const file = fixtureEnFile();
    const setRow: CatalogSet = {
      id: "me7", name: "Test Set", series: "Mega Evolution", code: "TST", printed: 2, total: 2,
      released: "2027/01/30", symbol: "https://example.test/me7-symbol",
    };
    const card: CatalogCard = {
      id: "me7-1", name: "Testmon", super: "Pokémon", subs: ["Basic"], hp: "60", types: ["Grass"], set: "me7",
      num: "1", rarity: "Common", artist: "Tester", dex: 1, reg: "J", small: "", large: "",
      attacks: [], standard: "Legal", expanded: "",
    };
    const first = applyEnIngest(file, [{ set: setRow, aliases: [{ phrase: "test set", sets: ["me7"] }], cards: [card] }]);
    assert.equal(first.setsAdded, 1);
    assert.equal(first.cardsAdded, 1);
    assert.equal(first.file.cardCount, 2);
    assert.equal(first.file.sets.length, 2);
    assert.ok(first.file.aliases.some((alias) => alias.phrase === "test set"));
    const second = applyEnIngest(first.file, [{ set: setRow, aliases: [{ phrase: "test set", sets: ["me7"] }], cards: [card] }]);
    assert.equal(second.setsAdded, 0);
    assert.equal(second.cardsAdded, 0);
    assert.equal(second.file.cardCount, 2);
  });
});

describe("applyJaIngest + shardJaCatalog", () => {
  it("appends a new JA set and re-shards it into the last chunk", () => {
    const local = loadLocalCatalogs(CATALOG_DIR);
    const setRow: CatalogSet = {
      id: "ja-MX", name: "テスト", series: "テスト", code: "MX", printed: 1, total: 1,
      released: "2027-01-30", symbol: "", lang: "ja",
    };
    const card: CatalogCard = {
      id: "ja-MX-001", name: "テストモン", super: "Pokémon", subs: ["Basic"], hp: "60", types: ["Grass"], set: "ja-MX",
      num: "001", rarity: "", artist: "", dex: null, reg: "", small: "", large: "",
      attacks: [], standard: "", expanded: "", lang: "ja",
    };
    const updated = applyJaIngest(local.jaMerged, [{ set: setRow, aliases: [], cards: [card] }]);
    assert.equal(updated.setsAdded, 1);
    assert.equal(updated.cardsAdded, 1);
    const shards = shardJaCatalog(updated.payload);
    const merged = mergeJaShards(shards.map((shard) => JSON.parse(shard.content) as CatalogFile));
    assert.ok(merged.cards.some((c) => c.id === "ja-MX-001"));
    assert.ok(merged.sets.some((s) => s.id === "ja-MX"));
    assert.equal(merged.cards.length, local.jaMerged.cards.length + 1);
  });
});

describe("normPhrase", () => {
  it("matches the Python builder's normalization", () => {
    assert.equal(normPhrase("Pokémon  —  Évoli's"), "pokemon evolis");
  });
});

// ---------------------------------------------------------------- runCatalogSync (stubbed fetch)

type StubRoute = { match: (url: string) => boolean; body: unknown; status?: number };

function stubFetch(routes: StubRoute[], calls: string[]): typeof fetch {
  return (async (url: unknown) => {
    const href = String(url);
    calls.push(href);
    const route = routes.find((r) => r.match(href));
    if (!route) throw new Error(`unexpected fetch: ${href}`);
    const status = route.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => route.body,
    } as unknown as Response;
  }) as typeof fetch;
}

function writeFixtureCatalog(dir: string): void {
  fs.writeFileSync(path.join(dir, "pokemon.json"), JSON.stringify(fixtureEnFile()));
  const jaFile: CatalogFile = {
    game: "pokemon",
    generatedFrom: "TCGdex /v2/ja (api.tcgdex.net)",
    cardCount: 1,
    sets: [{ id: "ja-M6a", name: "30th CELEBRATION", series: "MEGA", code: "M6a", printed: 103, total: 176, released: "2026-09-16", symbol: "", lang: "ja" }],
    aliases: [{ phrase: "30th celebration", sets: ["ja-M6a"] }],
    cards: [
      {
        id: "ja-M6a-001", name: "タマタマ", super: "Pokémon", subs: ["Basic"], hp: "60", types: ["Grass"], set: "ja-M6a",
        num: "001", rarity: "", artist: "Nelnal", dex: 102, reg: "J", small: "", large: "",
        attacks: [], standard: "Legal", expanded: "", lang: "ja", alias: "Exeggcute", search: ["exeggcute", "tamatama"],
      },
    ],
  };
  fs.writeFileSync(path.join(dir, "pokemon-ja-01.json"), JSON.stringify(jaFile));
  fs.writeFileSync(
    path.join(dir, "ja-aliases.json"),
    JSON.stringify({ cards: {}, sets: {}, trainers: {}, adjectives: {}, images: {} }),
  );
}

function upstreamStubs(newEn = true, newJa = true): StubRoute[] {
  const enSets: Record<string, unknown>[] = [ME6_SET];
  if (newEn) {
    enSets.push({
      id: "me7", name: "Test Set", series: "Mega Evolution", printedTotal: 2, total: 2,
      ptcgoCode: "TST", releaseDate: "2027/01/30", images: { symbol: "https://example.test/me7-symbol", logo: "https://example.test/me7-logo" },
    });
  }
  const jaSets = [{ id: "M6a", name: "30th CELEBRATION", cardCount: { official: 103, total: 176 } }];
  if (newJa) {
    jaSets.push({ id: "MX", name: "テスト", cardCount: { official: 2, total: 2 } });
  }
  return [
    { match: (u) => u.endsWith("/sets/en.json"), body: enSets },
    {
      match: (u) => u.endsWith("/cards/en/me7.json"),
      body: [
        { ...ME6_CARD, id: "me7-1", name: "Testmon", number: "1", nationalPokedexNumbers: [1], images: { small: "", large: "" } },
        { ...ME6_CARD, id: "me7-2", name: "Testmon2", number: "2", nationalPokedexNumbers: [2], images: { small: "", large: "" } },
      ],
    },
    { match: (u) => u === "https://api.tcgdex.net/v2/ja/sets", body: jaSets },
    {
      match: (u) => u === "https://api.tcgdex.net/v2/ja/cards",
      body: [
        { id: "M6a-001", localId: "001", name: "タマタマ" },
        { id: "MX-001", localId: "001", name: "テストモン" },
        { id: "MX-002", localId: "002", name: "テストモン2" },
      ],
    },
    { match: (u) => u === "https://api.tcgdex.net/v2/ja/sets/MX", body: { id: "MX", name: "テスト", releaseDate: "2027-01-30", serie: { id: "T", name: "テスト" } } },
    {
      match: (u) => u === "https://api.tcgdex.net/v2/ja/cards/MX-001",
      body: { category: "Pokemon", id: "MX-001", name: "テストモン", dexId: [1], hp: 60, types: ["Grass"], stage: "Basic", attacks: [], legal: { standard: true } },
    },
    {
      match: (u) => u === "https://api.tcgdex.net/v2/ja/cards/MX-002",
      body: { category: "Pokemon", id: "MX-002", name: "テストモン2", dexId: [2], hp: 60, types: ["Grass"], stage: "Basic", attacks: [], legal: { standard: true } },
    },
  ];
}

describe("runCatalogSync", () => {
  it("dry-run ingests a fake new EN set and a fake new JA set without touching GitHub", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-sync-"));
    writeFixtureCatalog(dir);
    const calls: string[] = [];
    const result = await runCatalogSync({
      catalogDir: dir,
      fetchFn: stubFetch(upstreamStubs(), calls),
      dryRun: true,
      log: () => {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.checked, 4);
    assert.equal(result.newSets.length, 2);
    assert.equal(result.cardsAdded, 4);
    assert.equal(result.pr, "dry-run");
    assert.equal(result.dryRun, true);
    const en = result.newSets.find((set) => set.lang === "en");
    assert.equal(en?.id, "me7");
    assert.equal(en?.cards, 2);
    assert.equal(en?.symbolMissing, false);
    assert.equal(en?.sampleCards[0].id, "me7-1");
    const ja = result.newSets.find((set) => set.lang === "ja");
    assert.equal(ja?.id, "ja-MX");
    assert.equal(ja?.cards, 2);
    assert.equal(ja?.symbolMissing, true);
    assert.ok(!calls.some((url) => url.includes("api.github.com")));
    assert.ok(!fs.existsSync(path.join(dir, "pokemon-ja-02.json")));
  });

  it("reports nothing to do when every upstream set is already in the catalog", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-sync-"));
    writeFixtureCatalog(dir);
    const calls: string[] = [];
    const result = await runCatalogSync({
      catalogDir: dir,
      fetchFn: stubFetch(upstreamStubs(false, false), calls),
      dryRun: true,
      log: () => {},
    });
    assert.deepEqual(result.newSets, []);
    assert.equal(result.cardsAdded, 0);
    assert.equal(result.pr, "none");
    assert.ok(!calls.some((url) => url.includes("cards/en/")));
  });

  it("reports pr not-configured when dryRun is off and no token is set", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-sync-"));
    writeFixtureCatalog(dir);
    const result = await runCatalogSync({
      catalogDir: dir,
      fetchFn: stubFetch(upstreamStubs(), []),
      dryRun: false,
      githubToken: "",
      log: () => {},
    });
    assert.equal(result.pr, "not-configured");
    assert.equal(result.cardsAdded, 4);
  });

  it("opens a PR through the GitHub API when a token is set", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-sync-"));
    writeFixtureCatalog(dir);
    const githubCalls: { method: string; url: string; body?: unknown }[] = [];
    const fetchFn = (async (url: unknown, init?: { method?: string; body?: string }) => {
      const href = String(url);
      if (href.includes("api.github.com")) {
        githubCalls.push({ method: init?.method ?? "GET", url: href, body: init?.body ? JSON.parse(init.body) : undefined });
        if (href.includes("/pulls?state=open")) return { ok: true, status: 200, json: async () => [] } as unknown as Response;
        if (href.includes("/git/ref/heads/main")) return { ok: true, status: 200, json: async () => ({ object: { sha: "abc123" } }) } as unknown as Response;
        if (href.includes("/git/refs")) return { ok: true, status: 201, json: async () => ({}) } as unknown as Response;
        if (href.includes("/contents/") && (init?.method ?? "GET") === "GET") return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
        if (href.includes("/contents/")) return { ok: true, status: 201, json: async () => ({}) } as unknown as Response;
        if (href.endsWith("/pulls")) return { ok: true, status: 201, json: async () => ({ number: 999, html_url: "https://github.com/dtab428/charsi-app/pull/999" }) } as unknown as Response;
        throw new Error(`unexpected github call: ${href}`);
      }
      const calls: string[] = [];
      const stub = stubFetch(upstreamStubs(), calls);
      return stub(url as string, init as RequestInit);
    }) as typeof fetch;
    const result = await runCatalogSync({
      catalogDir: dir,
      fetchFn,
      dryRun: false,
      githubToken: "test-token",
      githubRepo: "dtab428/charsi-app",
      now: new Date("2026-12-26T14:00:00.000Z"),
      log: () => {},
    });
    assert.deepEqual(result.pr, { status: "created", number: 999, url: "https://github.com/dtab428/charsi-app/pull/999" });
    const prCall = githubCalls.find((call) => call.method === "POST" && call.url.endsWith("/pulls"));
    assert.ok(prCall);
    const prBody = prCall?.body as { title: string; head: string; body: string };
    assert.equal(prBody.head, "catalog-sync/me7-2026-12-26");
    assert.match(prBody.title, /me7/);
    assert.match(prBody.body, /Test Set/);
    const puts = githubCalls.filter((call) => call.method === "PUT");
    assert.equal(puts.length, 2);
    assert.ok(puts.some((call) => call.url.includes("data/catalog/pokemon.json")));
    assert.ok(puts.some((call) => call.url.includes("data/catalog/pokemon-ja-01.json")));
    const enPut = puts.find((call) => call.url.includes("pokemon.json"));
    const enContent = Buffer.from((enPut?.body as { content: string }).content, "base64").toString("utf8");
    assert.ok(enContent.includes('"me7-1"'));
    assert.ok(enContent.includes('"me7-2"'));
  });

  it("skips opening a duplicate PR when one already exists for the branch", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-sync-"));
    writeFixtureCatalog(dir);
    const fetchFn = (async (url: unknown) => {
      const href = String(url);
      if (href.includes("/pulls?state=open")) {
        return { ok: true, status: 200, json: async () => [{ number: 998, html_url: "https://github.com/dtab428/charsi-app/pull/998" }] } as unknown as Response;
      }
      const stub = stubFetch(upstreamStubs(), []);
      return stub(url as string);
    }) as typeof fetch;
    const result = await runCatalogSync({
      catalogDir: dir,
      fetchFn,
      dryRun: false,
      githubToken: "test-token",
      now: new Date("2026-12-26T14:00:00.000Z"),
      log: () => {},
    });
    assert.deepEqual(result.pr, { status: "exists", number: 998, url: "https://github.com/dtab428/charsi-app/pull/998" });
  });

  it("onlySet limits the run to one upstream set", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-sync-"));
    writeFixtureCatalog(dir);
    const result = await runCatalogSync({
      catalogDir: dir,
      fetchFn: stubFetch(upstreamStubs(), []),
      dryRun: true,
      onlySet: "me7",
      log: () => {},
    });
    assert.equal(result.newSets.length, 1);
    assert.equal(result.newSets[0].id, "me7");
    assert.equal(result.cardsAdded, 2);
  });
});
