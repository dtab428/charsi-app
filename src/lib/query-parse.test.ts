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
    assert.equal(canonicalQueryLine(parsed, "Karen's Umbreon", "091"), "PSA 8 Karen's Umbreon 091");
  });

  test("condition word survives at the end", () => {
    const parsed = parseNaturalQuery("near mint charizard");
    assert.equal(canonicalQueryLine(parsed, "Charizard", "004"), "near mint Charizard 004");
  });

  test("plain name + number, no qualifiers", () => {
    const parsed = parseNaturalQuery("charizard");
    assert.equal(canonicalQueryLine(parsed, "Charizard", "004"), "Charizard 004");
  });

  test("raw survives at the end", () => {
    const parsed = parseNaturalQuery("raw moonbreon");
    assert.equal(canonicalQueryLine(parsed, "Umbreon VMAX", "215"), "raw Umbreon VMAX 215");
  });

  test("the finish survives the pick (Dec 25, Dan on voice)", () => {
    const parsed = parseNaturalQuery("Deoxys Rayquaza 22 reverse");
    assert.equal(canonicalQueryLine(parsed, "Rayquaza", "22"), "reverse holo Rayquaza 22");
    const graded = parseNaturalQuery("PSA 8 reverse holo rayquaza");
    assert.equal(canonicalQueryLine(graded, "Rayquaza", "22"), "PSA 8 reverse holo Rayquaza 22");
    const nonHolo = parseNaturalQuery("non-holo dragonite");
    assert.equal(canonicalQueryLine(nonHolo, "Dragonite", "43"), "non-holo Dragonite 43");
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
});
