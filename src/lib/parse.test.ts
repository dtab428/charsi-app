import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalize, oneCardPerLine, parseList } from "./parse";

describe("normalize — the ★ glyph is the card's identity (Dec 25)", () => {
  test("a gold-star glyph expands to the words the catalog indexes it under", () => {
    assert.equal(normalize("Espeon ★ 16"), "espeon gold star 16");
    assert.equal(normalize("Rayquaza ☆"), "rayquaza star");
    // And the plain words still normalize the same way — the glyph and
    // the words are the same query now, on both sides of the match.
    assert.equal(normalize("Gold Star Espeon"), "gold star espeon");
  });
});

describe("oneCardPerLine — a restored or pasted list is one card per line (Dec 25)", () => {
  test("a comma-separated single line becomes one line per card", () => {
    assert.equal(
      oneCardPerLine("Gold star espeon, Coro Coro mew, Karen's umbreon"),
      "Gold star espeon\nCoro Coro mew\nKaren's umbreon",
    );
  });

  test("a multi-line list is unchanged", () => {
    const text = "Gold star espeon\nCoro Coro mew\nKaren's umbreon";
    assert.equal(oneCardPerLine(text), text);
  });

  test("item text is kept exactly — no stripping, only separators move", () => {
    assert.equal(oneCardPerLine("13-Rayquaza ex 039, 14-charzard base set 4"), "13-Rayquaza ex 039\n14-charzard base set 4");
    assert.equal(oneCardPerLine("  spaced out  ;  trailing, "), "spaced out\ntrailing");
  });

  test("the pull resolves the same items before and after", () => {
    const single = "Dragonite TRR stamp, Rayquaza ex 039, charzard base set 4";
    const lined = oneCardPerLine(single);
    assert.deepEqual(
      parseList(lined).map((line) => line.raw),
      parseList(single).map((line) => line.raw),
    );
  });
});
