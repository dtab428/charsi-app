import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getCatalog } from "./catalog";
import { suggestItems } from "./searchable";

const catalog = getCatalog();

describe("suggestItems — Desk autocomplete (Dec 25)", () => {
  test("moonbreon suggests Umbreon VMAX, with the nickname shown", () => {
    const [first] = suggestItems(catalog, "moonbreon");
    assert.ok(first);
    assert.equal(first.kind, "card");
    assert.equal(first.id, "swsh7-215");
    assert.equal(first.name, "Umbreon VMAX");
    assert.equal(first.aliasMatched, "Moonbreon");
  });

  test("a typo of the nickname still suggests the card", () => {
    const [first] = suggestItems(catalog, "moonbrean");
    assert.ok(first);
    assert.equal(first.id, "swsh7-215");
    assert.equal(first.aliasMatched, "Moonbreon");
  });

  test("bubble mew suggests the Paldean Fates Mew ex", () => {
    const [first] = suggestItems(catalog, "bubble mew");
    assert.ok(first);
    assert.equal(first.id, "sv4pt5-232");
    assert.equal(first.aliasMatched, "Bubble Mew");
  });

  test("qualifiers are stripped before matching: PSA 8 Karen's Umbreon", () => {
    const [first] = suggestItems(catalog, "PSA 8 Karen's Umbreon");
    assert.ok(first);
    assert.equal(first.id, "ja-VS1-091");
    assert.equal(first.name, "Karen's Umbreon");
  });

  test("near mint charizard suggests Charizards, with set and number", () => {
    const results = suggestItems(catalog, "near mint charizard");
    assert.ok(results.length > 0);
    assert.ok(results.length <= 8);
    for (const result of results) {
      assert.match(result.name, /Charizard/);
      assert.ok(result.setName.length > 0);
      assert.ok(result.number.length > 0);
    }
  });

  test("partial typing still finds the card: 'chari' → Charizard", () => {
    const results = suggestItems(catalog, "chari");
    assert.ok(results.length > 0);
    assert.ok(results.some((result) => result.name.includes("Charizard")));
  });

  test("a set word disambiguates: umbreon evolving skies lifts the Evolving Skies prints to the top", () => {
    const results = suggestItems(catalog, "umbreon evolving skies");
    assert.ok(results.length > 0);
    // The set words lift the six Evolving Skies Umbreons (V 94/188/189,
    // VMAX 95/214/215) above every other Umbreon — the user picks the
    // print (V, VMAX, or the Moonbreon).
    const top = results.slice(0, 6);
    assert.ok(top.every((result) => result.setName === "Evolving Skies"));
    assert.ok(top.some((result) => result.id === "swsh7-215"));
  });

  test("Deoxys Rayquaza 22 reverse ranks ex8-22 first (Dec 25, Dan on voice)", () => {
    const results = suggestItems(catalog, "Deoxys Rayquaza 22 reverse");
    assert.ok(results.length > 0);
    const [first] = results;
    assert.ok(first);
    assert.equal(first.id, "ex8-22");
    assert.equal(first.name, "Rayquaza");
    assert.equal(first.number, "22");
    // The LEGEND 89/90 share the name words but not the number — they
    // used to outrank ex8-22 before the number lift.
    assert.ok(!results.slice(0, 1).some((result) => result.id.startsWith("hgss3-")));
  });

  test("gold star espeon ranks the Espeon ★ first — even mid-typing (Dec 25, Dan on phone)", () => {
    // The bug: while typing, every ★ card tied (gold + star matched,
    // the species token not yet exact) and the alphabetical tie-break
    // put Alakazam ★ first until the very last letter landed. Prefix
    // matching on the species token must break the tie as soon as the
    // user has typed enough of it to tell the cards apart.
    for (const query of ["gold star espeon", "gold star espe", "gold star esp", "gold star es"]) {
      const results = suggestItems(catalog, query);
      assert.ok(results.length > 0);
      assert.equal(results[0]?.id, "pop5-16", `for query ${JSON.stringify(query)}`);
      assert.equal(results[0]?.name, "Espeon ★");
    }
    // The mirror case: typing "alak" must already lift Alakazam ★.
    const alak = suggestItems(catalog, "gold star alak");
    assert.equal(alak[0]?.id, "ex14-99");
    // With no species at all the tie is genuine — every ★ card scores
    // the same and the order is alphabetical. That is fine.
    const bare = suggestItems(catalog, "gold star");
    assert.ok(bare.length > 0);
    assert.ok(bare.every((result) => result.name.includes("★")));
  });

  test("a card number in the query lifts the exact print", () => {
    const results = suggestItems(catalog, "karen's umbreon 091");
    assert.ok(results.length > 0);
    assert.equal(results[0]?.id, "ja-VS1-091");
  });

  test("nothing matches gibberish, a bare grade, or an empty query", () => {
    assert.deepEqual(suggestItems(catalog, "xyzqqq"), []);
    assert.deepEqual(suggestItems(catalog, "psa 8"), []);
    assert.deepEqual(suggestItems(catalog, ""), []);
    assert.deepEqual(suggestItems(catalog, "   "), []);
  });

  // December 25, 2026 — Dan on his phone: the messy-sample line
  // "charzard base set 4" suggested nothing at all. The typo fallback
  // only ran for a one-word query, and a one-edit token scored zero
  // even when it was collected — so a misspelling inside a longer line
  // never surfaced. The fallback now runs per token, a one-edit token
  // counts as a match, and the leftover words spelling the set's own
  // alias phrase ("base set" IS Base) outrank a longer set name that
  // merely contains both words.
  test("a one-letter typo inside a longer line still suggests the card: 'charzard base set 4'", () => {
    const results = suggestItems(catalog, "charzard base set 4");
    assert.ok(results.length > 0);
    assert.equal(results[0]?.id, "base1-4");
    assert.equal(results[0]?.name, "Charizard");
    assert.equal(results[0]?.setName, "Base");
  });

  test("a one-letter typo on its own still suggests the card: 'charzard'", () => {
    const results = suggestItems(catalog, "charzard");
    assert.ok(results.some((result) => result.name === "Charizard"));
  });

  // December 25, 2026 — the demo sample's "Pikachu 025" tied five
  // Pikachu #25s at the top of the dropdown with the McDonald's 2021
  // one first. The pull resolves it to the 151 Pikachu (see
  // resolve.ts PREFERRED_CARD); the dropdown promotes the same card
  // so the two paths agree.
  test("Pikachu 025 suggests the 151 Pikachu first", () => {
    const [first] = suggestItems(catalog, "Pikachu 025");
    assert.ok(first);
    assert.equal(first.id, "sv3pt5-25");
    assert.equal(first.name, "Pikachu");
    assert.equal(first.setName, "151");
  });

  test("sealed seam: a sealed item ranks in the same list when one is passed in", () => {
    const results = suggestItems(catalog, "evolving skies booster box", undefined, [
      { id: "sealed-1", name: "Evolving Skies Booster Box", setName: "Evolving Skies" },
    ]);
    const sealed = results.find((result) => result.kind === "sealed");
    assert.ok(sealed);
    assert.equal(sealed.id, "sealed-1");
    assert.equal(sealed.name, "Evolving Skies Booster Box");
    // ...and with no sealed items passed, the same query is cards only.
    assert.equal(suggestItems(catalog, "evolving skies booster box").some((result) => result.kind === "sealed"), false);
  });

  // December 25, 2026 — Dan on a voice call: "Gold Star" is the
  // community nickname for ALL ★ cards, not a per-card entry. Typing
  // it must bring up the ★ card as the nickname match — top billing,
  // "Also known as Gold Star …", the way Moonbreon does — not a
  // token-scored tie with every other ★ card.
  test("'Gold Star <name>' suggests the ★ card as the nickname match", () => {
    const cases: [string, string, string, string][] = [
      ["Gold Star Espeon", "pop5-16", "Espeon ★", "Gold Star Espeon"],
      ["Gold Star Charizard", "ex15-100", "Charizard ★ δ", "Gold Star Charizard"],
      ["Gold Star Alakazam", "ex14-99", "Alakazam ★", "Gold Star Alakazam"],
      ["Gold Star Rayquaza", "ex8-107", "Rayquaza ★", "Gold Star Rayquaza"],
      ["Gold Star Pikachu", "ex13-104", "Pikachu ★", "Gold Star Pikachu"],
      ["Gold Star Mew", "ex15-101", "Mew ★ δ", "Gold Star Mew"],
    ];
    for (const [query, cardId, name, alias] of cases) {
      const [first] = suggestItems(catalog, query);
      assert.ok(first, query);
      assert.equal(first.id, cardId, query);
      assert.equal(first.name, name, query);
      assert.equal(first.aliasMatched, alias, query);
      assert.equal(first.score, 100, query);
    }
  });

  test("'Gold Star Umbreon' suggests the original POP Series 5 print, not the Celebrations reprint", () => {
    const [first] = suggestItems(catalog, "Gold Star Umbreon");
    assert.ok(first);
    assert.equal(first.id, "pop5-17");
    assert.equal(first.setName, "POP Series 5");
    assert.equal(first.aliasMatched, "Gold Star Umbreon");
  });
});
