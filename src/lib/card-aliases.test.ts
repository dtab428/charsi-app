import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { aliasesForCard, findAlias, findGoldStarAlias, SEEDED_ALIASES } from "./card-aliases";
import { getCatalog } from "./catalog";

describe("card aliases — seed integrity (Dec 25)", () => {
  test("every seeded nickname maps to a real catalog card, exactly one print", () => {
    const catalog = getCatalog();
    const seen = new Set<string>();
    for (const entry of SEEDED_ALIASES) {
      assert.ok(entry.verified, `${entry.alias} must be verified`);
      assert.ok(!seen.has(entry.aliasNormalized), `${entry.aliasNormalized} seeded twice`);
      seen.add(entry.aliasNormalized);
      const card = catalog.cards.find((candidate) => candidate.id === entry.cardId);
      assert.ok(card, `${entry.alias} → ${entry.cardId} is not in the catalog`);
    }
  });

  test("one card can have several nicknames; one nickname maps to one card", () => {
    assert.deepEqual(aliasesForCard("svp-85"), ["Van Gogh Pikachu", "Grey Felt Hat Pikachu"]);
    assert.deepEqual(aliasesForCard("swsh7-215"), ["Moonbreon"]);
    assert.deepEqual(aliasesForCard("ja-VS1-091"), []);
  });

  test("Chonkachu is deliberately NOT seeded — it names two prints", () => {
    assert.equal(findAlias(SEEDED_ALIASES, "chonkachu"), null);
  });
});

describe("findAlias — exact and typo-tolerant matching", () => {
  test("exact, case-insensitive, punctuation-insensitive", () => {
    assert.equal(findAlias(SEEDED_ALIASES, "Moonbreon")?.alias.cardId, "swsh7-215");
    assert.equal(findAlias(SEEDED_ALIASES, "MOONBREON")?.alias.cardId, "swsh7-215");
    assert.equal(findAlias(SEEDED_ALIASES, "Bubble Mew")?.alias.cardId, "sv4pt5-232");
    assert.equal(findAlias(SEEDED_ALIASES, "bubble mew")?.alias.cardId, "sv4pt5-232");
    assert.equal(findAlias(SEEDED_ALIASES, "Lovebirds")?.alias.cardId, "sm9-170");
    assert.equal(findAlias(SEEDED_ALIASES, "Rainbow Charizard")?.alias.cardId, "swsh35-74");
    assert.equal(findAlias(SEEDED_ALIASES, "Van Gogh Pikachu")?.alias.cardId, "svp-85");
  });

  test("exact matches are not fuzzy and carry no correction", () => {
    const hit = findAlias(SEEDED_ALIASES, "moonbreon");
    assert.equal(hit?.fuzzy, false);
    assert.equal(hit?.correction, undefined);
  });

  test("one-letter typo still resolves, with a correction", () => {
    const hit = findAlias(SEEDED_ALIASES, "moonbrean");
    assert.equal(hit?.alias.cardId, "swsh7-215");
    assert.equal(hit?.fuzzy, true);
    assert.equal(hit?.correction, "moonbrean → moonbreon");
  });

  test("a two-letter typo on a long nickname still resolves", () => {
    const hit = findAlias(SEEDED_ALIASES, "rainbow charizrd");
    assert.equal(hit?.alias.cardId, "swsh35-74");
    assert.equal(hit?.fuzzy, true);
  });

  test("unrelated names do not match", () => {
    assert.equal(findAlias(SEEDED_ALIASES, "charizard"), null);
    assert.equal(findAlias(SEEDED_ALIASES, "umbreon vmax"), null);
    assert.equal(findAlias(SEEDED_ALIASES, "pikachu"), null);
    assert.equal(findAlias(SEEDED_ALIASES, "mew"), null);
    assert.equal(findAlias(SEEDED_ALIASES, ""), null);
  });
});

describe("findGoldStarAlias — 'Gold Star' names the whole ★ class (Dec 25)", () => {
  const catalog = getCatalog();

  test("every ★ card resolves by name — no per-card list", () => {
    const cases: [string, string][] = [
      ["Gold Star Espeon", "pop5-16"],
      ["Gold Star Charizard", "ex15-100"],
      ["Gold Star Alakazam", "ex14-99"],
      ["Gold Star Rayquaza", "ex8-107"],
      ["Gold Star Pikachu", "ex13-104"],
      ["Gold Star Mew", "ex15-101"],
      ["Gold Star Gyarados", "ex13-102"],
      ["Gold Star Flareon", "ex16-100"],
      ["Gold Star Jolteon", "ex16-101"],
      ["Gold Star Vaporeon", "ex16-102"],
      ["Gold Star Mewtwo", "ex13-103"],
      ["Gold Star Entei", "ex10-113"],
      ["Gold Star Raikou", "ex10-114"],
      ["Gold Star Suicune", "ex10-115"],
      ["Gold Star Groudon", "ex11-111"],
      ["Gold Star Kyogre", "ex11-112"],
      ["Gold Star Metagross", "ex11-113"],
      ["Gold Star Celebi", "ex14-100"],
      ["Gold Star Latias", "ex8-105"],
      ["Gold Star Latios", "ex8-106"],
      ["Gold Star Mudkip", "ex7-107"],
      ["Gold Star Torchic", "ex7-108"],
      ["Gold Star Treecko", "ex7-109"],
      ["Gold Star Greninja", "swshp-SWSH144"],
    ];
    for (const [query, cardId] of cases) {
      const hit = findGoldStarAlias(catalog.cards, catalog.sets, query);
      assert.ok(hit, query);
      assert.equal(hit.cardId, cardId, query);
      assert.equal(hit.source, "community");
      assert.equal(hit.verified, true);
    }
  });

  test("Umbreon ★ means the original POP Series 5 print, not the Celebrations reprint", () => {
    const hit = findGoldStarAlias(catalog.cards, catalog.sets, "Gold Star Umbreon");
    assert.ok(hit);
    assert.equal(hit.cardId, "pop5-17");
    assert.equal(hit.alias, "Gold Star Umbreon");
  });

  test("nickname last, one word, and the glyph itself all mean the same", () => {
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "espeon gold star")?.cardId, "pop5-16");
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "goldstar espeon")?.cardId, "pop5-16");
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "Espeon ★")?.cardId, "pop5-16");
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "gold star charizard ex")?.cardId, "ex15-100");
  });

  test("no name, no star card, or a partial name is no match", () => {
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "gold star"), null);
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "gold star charizardx"), null);
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "gold star espe"), null);
    // A trailing stage word is stripped, like the seeded nicknames.
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "gold star pikachu vmax")?.cardId, "ex13-104");
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, "moonbreon"), null);
    assert.equal(findGoldStarAlias(catalog.cards, catalog.sets, ""), null);
  });
});
