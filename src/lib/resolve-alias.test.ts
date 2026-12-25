import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getCatalog } from "./catalog";
import { resolveText } from "./resolve";

const catalog = getCatalog();

function aliasNote(item: ReturnType<typeof resolveText>[number]): string | undefined {
  return item.notes.find((note) => note.startsWith("Also known as"));
}

describe("resolveText — community nicknames (Dec 25)", () => {
  test("moonbreon resolves to Umbreon VMAX 215/203, Evolving Skies", () => {
    const [item] = resolveText(catalog, "moonbreon");
    assert.ok(item);
    assert.equal(item.status, "matched");
    assert.equal(item.card?.id, "swsh7-215");
    assert.equal(item.card?.name, "Umbreon VMAX");
    assert.equal(item.confidence, 1);
    assert.match(aliasNote(item) ?? "", /Also known as “Moonbreon”/);
  });

  test("bubble mew resolves to Mew ex 232/091, Paldean Fates", () => {
    const [item] = resolveText(catalog, "Bubble Mew");
    assert.ok(item);
    assert.equal(item.status, "matched");
    assert.equal(item.card?.id, "sv4pt5-232");
    assert.equal(item.card?.name, "Mew ex");
    assert.match(aliasNote(item) ?? "", /Also known as “Bubble Mew”/);
  });

  test("nickname plus grade still matches, grade travels", () => {
    const [item] = resolveText(catalog, "moonbreon psa 10");
    assert.ok(item);
    assert.equal(item.status, "matched");
    assert.equal(item.card?.id, "swsh7-215");
    assert.equal(item.grading?.company, "PSA");
    assert.equal(item.grading?.grade, "10");
  });

  test("nickname plus its own number still matches", () => {
    const [item] = resolveText(catalog, "bubble mew 232");
    assert.ok(item);
    assert.equal(item.status, "matched");
    assert.equal(item.card?.id, "sv4pt5-232");
  });

  test("a typo of the nickname still resolves, with a correction", () => {
    const [item] = resolveText(catalog, "moonbrean");
    assert.ok(item);
    assert.equal(item.status, "matched");
    assert.equal(item.card?.id, "swsh7-215");
    assert.equal(item.confidence, 0.9);
    assert.ok(item.corrections.length > 0);
    assert.match(aliasNote(item) ?? "", /Moonbreon/);
  });

  test("the other seeded nicknames resolve to their exact prints", () => {
    const cases: [string, string][] = [
      ["lovebirds", "sm9-170"],
      ["rainbow charizard", "swsh35-74"],
      ["van gogh pikachu", "svp-85"],
      ["grey felt hat pikachu", "svp-85"],
    ];
    for (const [query, cardId] of cases) {
      const [item] = resolveText(catalog, query);
      assert.ok(item, query);
      assert.equal(item.status, "matched", query);
      assert.equal(item.card?.id, cardId, query);
      assert.ok(aliasNote(item), query);
    }
  });

  test("a number naming a different print overrules the nickname", () => {
    const [item] = resolveText(catalog, "moonbreon 214");
    assert.ok(item);
    // 214 is the rainbow Umbreon VMAX, not the Moonbreon — no alias match.
    assert.equal(aliasNote(item), undefined);
    assert.notEqual(item.card?.id, "swsh7-215");
  });

  test("official names still resolve without an alias note", () => {
    const [umbreon] = resolveText(catalog, "umbreon vmax");
    assert.ok(umbreon);
    assert.equal(aliasNote(umbreon), undefined);
    const [zard] = resolveText(catalog, "charizard");
    assert.ok(zard);
    // The nickname did not hijack the plain name: no alias note.
    assert.equal(aliasNote(zard), undefined);
  });
});

describe("resolveText — condition qualifiers (Dec 25)", () => {
  test("near mint charizard: the condition is a filter, not part of the name", () => {
    const [item] = resolveText(catalog, "near mint charizard");
    assert.ok(item);
    assert.ok(item.card);
    assert.equal(item.card.name, "Charizard");
    assert.equal(item.condition, "NM");
    assert.equal(item.rawCondition, false);
  });

  test("PSA 8 Karen's Umbreon: grade qualifier, base card matched", () => {
    const [item] = resolveText(catalog, "PSA 8 Karen's Umbreon");
    assert.ok(item);
    assert.equal(item.status, "matched");
    assert.equal(item.card?.id, "ja-VS1-091");
    assert.equal(item.grading?.company, "PSA");
    assert.equal(item.grading?.grade, "8");
    assert.equal(item.condition, null);
  });

  test("lightly played umbreon and raw espeon gold star", () => {
    const [lp] = resolveText(catalog, "lightly played umbreon");
    assert.ok(lp);
    assert.equal(lp.condition, "LP");
    const [raw] = resolveText(catalog, "raw espeon gold star");
    assert.ok(raw);
    assert.equal(raw.card?.id, "pop5-16");
    assert.equal(raw.rawCondition, true);
  });

  test("nickname plus condition together: near mint moonbreon", () => {
    const [item] = resolveText(catalog, "near mint moonbreon");
    assert.ok(item);
    assert.equal(item.status, "matched");
    assert.equal(item.card?.id, "swsh7-215");
    assert.equal(item.condition, "NM");
    assert.match(aliasNote(item) ?? "", /Moonbreon/);
  });
});
