import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseList } from "./parse";
import { canonicalQueryLine, parseNaturalQuery } from "./query-parse";

describe("parseNaturalQuery — one-line natural queries (Dec 25)", () => {
  test("PSA 8 Karen's Umbreon: grade is a qualifier, name is the base card", () => {
    const parsed = parseNaturalQuery("PSA 8 Karen's Umbreon");
    // Normalized like the rest of the resolver: apostrophes stripped.
    assert.equal(parsed.name, "karens umbreon");
    assert.deepEqual(parsed.grade, { company: "PSA", grade: "8" });
    assert.equal(parsed.condition, null);
    assert.equal(parsed.rawCondition, false);
    assert.deepEqual(parsed.chips, [{ label: "PSA 8", kind: "grade" }]);
  });

  test("condition words become a wear filter, not part of the name", () => {
    const cases: [string, string, string][] = [
      ["near mint charizard", "charizard", "NM"],
      ["lightly played umbreon", "umbreon", "LP"],
      ["moderately played espeon", "espeon", "MP"],
      ["heavily played dragonite", "dragonite", "HP"],
      ["mint charizard", "charizard", "NM"],
      ["played charizard", "charizard", "MP"],
      ["damaged pikachu", "pikachu", "DMG"],
    ];
    for (const [query, name, wear] of cases) {
      const parsed = parseNaturalQuery(query);
      assert.equal(parsed.name, name, query);
      assert.equal(parsed.condition, wear, query);
      assert.equal(parsed.grade, null, query);
    }
  });

  test("raw means ungraded, not a wear", () => {
    const parsed = parseNaturalQuery("raw moonbreon");
    assert.equal(parsed.name, "moonbreon");
    assert.equal(parsed.condition, null);
    assert.equal(parsed.rawCondition, true);
    assert.deepEqual(parsed.chips, [{ label: "Raw", kind: "raw" }]);
  });

  test("every grader: CGC 9.5, BGS 9.5, PSA 10, and no-space PSA 8", () => {
    assert.deepEqual(parseNaturalQuery("cgc 9.5 charizard").grade, { company: "CGC", grade: "9.5" });
    assert.deepEqual(parseNaturalQuery("bgs 9.5 pikachu").grade, { company: "BGS", grade: "9.5" });
    assert.deepEqual(parseNaturalQuery("psa 10 bubble mew").grade, { company: "PSA", grade: "10" });
    assert.equal(parseNaturalQuery("psa 10 bubble mew").name, "bubble mew");
    assert.deepEqual(parseNaturalQuery("psa8 karen's umbreon").grade, { company: "PSA", grade: "8" });
  });

  test("grade and condition together, in either order", () => {
    const first = parseNaturalQuery("PSA 8 near mint charizard");
    assert.equal(first.name, "charizard");
    assert.deepEqual(first.grade, { company: "PSA", grade: "8" });
    assert.equal(first.condition, "NM");
    assert.deepEqual(first.chips.map((chip) => chip.label), ["PSA 8", "Near Mint"]);
    const second = parseNaturalQuery("near mint PSA 8 charizard");
    assert.equal(second.name, "charizard");
    assert.equal(second.condition, "NM");
  });

  test("a bare name has no qualifiers", () => {
    const parsed = parseNaturalQuery("charizard");
    assert.equal(parsed.name, "charizard");
    assert.equal(parsed.grade, null);
    assert.equal(parsed.finish, null);
    assert.equal(parsed.condition, null);
    assert.equal(parsed.rawCondition, false);
    assert.deepEqual(parsed.chips, []);
  });

  test("finish words are a qualifier, not part of the name (Dec 25, Dan on voice)", () => {
    const cases: [string, string, string, string][] = [
      ["Deoxys Rayquaza 22 reverse", "deoxys rayquaza 22", "reverse", "Reverse holo"],
      ["reverse holo rayquaza ex", "rayquaza ex", "reverse", "Reverse holo"],
      ["rev holo charizard", "charizard", "reverse", "Reverse holo"],
      ["holo charizard", "charizard", "holo", "Holo"],
      ["non-holo dragonite", "dragonite", "normal", "Non-holo"],
      ["non holo dragonite", "dragonite", "normal", "Non-holo"],
      ["reverse foil espeon", "espeon", "reverse", "Reverse holo"],
    ];
    for (const [query, name, finish, label] of cases) {
      const parsed = parseNaturalQuery(query);
      assert.equal(parsed.name, name, query);
      assert.equal(parsed.finish, finish, query);
      assert.deepEqual(
        parsed.chips.filter((chip) => chip.kind === "finish"),
        [{ label, kind: "finish" }],
        query,
      );
    }
  });

  test("stamp means reverse holo named by its stamp", () => {
    const parsed = parseNaturalQuery("rayquaza 22 stamp");
    assert.equal(parsed.name, "rayquaza 22");
    assert.equal(parsed.finish, "reverse");
    assert.equal(parsed.stampRead, true);
  });

  test("grade, finish, and condition stack in that chip order", () => {
    const parsed = parseNaturalQuery("PSA 8 reverse holo near mint charizard");
    assert.equal(parsed.name, "charizard");
    assert.deepEqual(parsed.chips.map((chip) => chip.label), ["PSA 8", "Reverse holo", "Near Mint"]);
  });
});

describe("canonicalQueryLine — what a tapped suggestion writes back", () => {
  test("grade + name + number", () => {
    const parsed = parseNaturalQuery("PSA 8 Karen's Umbreon");
    assert.equal(canonicalQueryLine(parsed, "Karen's Umbreon", "091"), "Karen's Umbreon 091 · PSA 8");
  });

  test("condition word survives at the end", () => {
    const parsed = parseNaturalQuery("near mint charizard");
    assert.equal(canonicalQueryLine(parsed, "Charizard", "004"), "Charizard 004 · Near Mint");
  });

  test("plain name + number, no qualifiers", () => {
    const parsed = parseNaturalQuery("charizard");
    assert.equal(canonicalQueryLine(parsed, "Charizard", "004"), "Charizard 004");
  });

  test("raw survives at the end", () => {
    const parsed = parseNaturalQuery("raw moonbreon");
    assert.equal(canonicalQueryLine(parsed, "Umbreon VMAX", "215"), "Umbreon VMAX 215 · Raw");
  });

  test("the finish survives the pick (Dec 25, Dan on voice)", () => {
    const parsed = parseNaturalQuery("Deoxys Rayquaza 22 reverse");
    assert.equal(canonicalQueryLine(parsed, "Rayquaza", "22"), "Rayquaza 22 · Reverse holo");
    const graded = parseNaturalQuery("PSA 8 reverse holo rayquaza");
    assert.equal(canonicalQueryLine(graded, "Rayquaza", "22"), "Rayquaza 22 · Reverse holo · PSA 8");
    const nonHolo = parseNaturalQuery("non-holo dragonite");
    assert.equal(canonicalQueryLine(nonHolo, "Dragonite", "43"), "Dragonite 43 · Non-holo");
  });

  test("a holo pick writes name first — 'holo Giratina LV.X DP38' (Dec 25, Dan on phone)", () => {
    // Typed with the finish word.
    const typed = parseNaturalQuery("holo giratina");
    assert.equal(canonicalQueryLine(typed, "Giratina LV.X", "DP38"), "Giratina LV.X DP38 · Holo");
    // The feed-resolved path: no finish typed, the single printing
    // ("holo") arrives after the pick and is written back the same way.
    const bare = parseNaturalQuery("giratina lv");
    assert.equal(canonicalQueryLine({ ...bare, finish: "holo" }, "Giratina LV.X", "DP38"), "Giratina LV.X DP38 · Holo");
    // Either way the line resolves to the holo printing, not the default.
    const [resolved] = parseList("Giratina LV.X DP38 · Holo");
    assert.ok(resolved);
    assert.equal(resolved.finish, "holo");
    // parseList alone leaves a two-digit promo number unclaimed — the
    // trailing-number rule needs 3–4 digits, and promo numbers are
    // catalog-gated in the resolver (PROMO_NUMBER + isCatalogNumber),
    // which promotes "dp38" at pull time. The full path is pinned in
    // resolve.test.ts ("the picked Giratina line resolves with its
    // promo number"); asserting the number here would pin the wrong layer.
    assert.deepEqual(resolved.tokens, ["giratina", "lv", "x", "dp38"]);
  });

  test("the picked line resolves to the asked printing, not the default", () => {
    const parsed = parseNaturalQuery("Deoxys Rayquaza 22 reverse");
    const line = canonicalQueryLine(parsed, "Rayquaza", "22");
    const [resolved] = parseList(line);
    assert.ok(resolved);
    assert.equal(resolved.finish, "reverse");
    assert.equal(resolved.number, "22");
    // parseList records the number but leaves it in the tokens list.
    assert.deepEqual(resolved.tokens, ["rayquaza", "22"]);
  });

  test("every qualifier combo round-trips through parseList (Dec 25, name-first format)", () => {
    const cases: { query: string; name: string; number: string; finish: string | null; grade: string | null; condition: string | null; raw: boolean }[] = [
      { query: "PSA 8 Karen's Umbreon", name: "Karen's Umbreon", number: "091", finish: null, grade: "8", condition: null, raw: false },
      { query: "near mint charizard", name: "Charizard", number: "004", finish: null, grade: null, condition: "NM", raw: false },
      { query: "raw umbreon vmax", name: "Umbreon VMAX", number: "215", finish: null, grade: null, condition: null, raw: true },
      { query: "non-holo dragonite", name: "Dragonite", number: "43", finish: "normal", grade: null, condition: null, raw: false },
      { query: "PSA 8 reverse holo near mint rayquaza", name: "Rayquaza", number: "22", finish: "reverse", grade: "8", condition: "NM", raw: false },
      // No "holo giratina / DP38" row here: a two-digit promo number is
      // unclaimed at parseList level and promoted by the resolver (see
      // the holo-pick test above and resolve.test.ts) — this table
      // asserts the parseList number, which would be null for DP38.
    ];
    for (const expected of cases) {
      const line = canonicalQueryLine(parseNaturalQuery(expected.query), expected.name, expected.number);
      // Name first, number second — the line reads like a card.
      assert.ok(line.startsWith(`${expected.name} ${expected.number}`), line);
      const [resolved] = parseList(line);
      assert.ok(resolved, line);
      assert.equal(resolved.finish, expected.finish, line);
      assert.equal(resolved.number, expected.number, line);
      assert.equal(resolved.grading?.grade ?? null, expected.grade, line);
      assert.equal(resolved.condition, expected.condition, line);
      assert.equal(resolved.rawCondition, expected.raw, line);
    }
  });
});
