import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { aliasesForCard, findAlias, SEEDED_ALIASES } from "./card-aliases";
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
