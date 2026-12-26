import assert from "node:assert/strict";
import { test } from "node:test";
import { getCatalog, toPublic } from "./catalog";
import { SAMPLE_LIST } from "./games";
import { parseList } from "./parse";
import { resolveText } from "./resolve";

const catalog = getCatalog();

function one(text: string) {
  const [item] = resolveText(catalog, text);
  assert.ok(item, text);
  return item;
}

test("splits commas, lines, quantities, and list markers", () => {
  const lines = parseList("2x Rayquaza ex 039, Dragonite TRR\n1. Charizard base set 4");
  assert.equal(lines.length, 3);
  assert.equal(lines[0]?.quantity, 2);
  assert.equal(lines[0]?.number, "039");
  assert.equal(lines[2]?.tokens.includes("charizard"), true);
});

test("finds Dark Dragonite from a short stamped ask", () => {
  const item = one("Dragonite TRR stamp");
  assert.equal(item.card?.id, "ex7-15");
  assert.equal(item.status, "matched");
  assert.ok(item.notes.some((note) => note.toLowerCase().includes("stamp")));
});

// December 15, 2026 — Dan's desk-list regressions. "gold star espeon"
// returned nothing because normalize() stripped ★ and no gold-star
// token existed; the exact-card asks stayed ambiguous because the
// finish was never scored, a number couldn't overrule the joint-name
// set guard, and "coro coro mew" missed the preferred-card keys.
test("matches Gold Star Espeon by its written-out name", () => {
  const item = one("gold star espeon");
  assert.equal(item.card?.id, "pop5-16");
  assert.equal(item.status, "matched");
});

test("matches Gold Star Flareon without Espeon crowding it", () => {
  const item = one("gold star flareon");
  assert.equal(item.card?.id, "ex16-100");
  assert.equal(item.status, "matched");
});

test("matches the exact Rayquaza Deoxys reverse-holo #22", () => {
  const item = one("rayquaza deoxys reverse 22");
  assert.equal(item.card?.id, "ex8-22");
  assert.equal(item.status, "matched");
});

// December 21, 2026 — Dan typed "rayquaza deoxys reverse" and got the
// Rayquaza & Deoxys LEGEND instead of Rayquaza ex #22. Two fixes: a
// query word that is also a set's name ("deoxys" → EX Deoxys) is a set
// hint in scoring, and a finish that cannot exist on a card (LEGENDs,
// gold stars, ex cards never had a reverse holo) no longer lets that
// card win a "reverse" ask.
test("matches Rayquaza Deoxys reverse-holo #22 without the number", () => {
  const item = one("rayquaza deoxys reverse");
  assert.equal(item.card?.id, "ex8-22");
  assert.equal(item.status, "matched");
});

test("a set-name word ranks the set's card above a name match", () => {
  const item = one("rayquaza deoxys");
  assert.equal(item.card?.id, "ex8-22");
});

test("matches the holo Dragonite Expedition #9 over the non-holo #43", () => {
  const item = one("dragonite expedition holo");
  assert.equal(item.card?.id, "ecard1-9");
  assert.equal(item.status, "matched");
});

test("reads coro coro mew as the Shining Mew", () => {
  const item = one("coro coro mew");
  assert.equal(item.card?.id, "ja-corocoro-shining-151");
  assert.equal(item.status, "matched");
});

test("bare 'espeon 16' names the plain Espeon — the Gold Star needs its star", () => {
  // The ★ is the card's identity now (Dec 25, Dan on his phone: the
  // pull overwrote his Gold Star pick with the Sandstorm #16 because
  // normalize() stripped the glyph and both #16s looked identical).
  // A bare "espeon 16" names the plain Espeon exactly — its display
  // name is "Espeon", the Gold Star's is "Espeon ★" — so the Sandstorm
  // #16 wins outright, with the Gold Star still offered as an
  // alternative. The star itself is pinned in the test below this one.
  const item = one("espeon 16");
  assert.equal(item.card?.id, "ex2-16");
  assert.equal(item.status, "matched");
  assert.ok(item.alternatives.some((alt) => alt.id === "pop5-16"));
});

test("corrects a charizard typo with set and number", () => {
  const item = one("charzard base set 4");
  assert.equal(item.card?.id, "base1-4", JSON.stringify(item.corrections));
  assert.equal(item.status, "matched");
  assert.ok(item.corrections.some((correction) => correction.includes("charizard")));
});

test("keeps quantity on Umbreon VMAX 215", () => {
  const item = one("2x Umbreon VMAX 215");
  assert.equal(item.quantity, 2);
  assert.equal(item.card?.id, "swsh7-215");
});

test("reads Mew ex 151 as the card numbered 151 in that set", () => {
  const item = one("Mew ex 151");
  assert.equal(item.card?.id, "sv3pt5-151");
});

test("reads Rayquaza ex 039", () => {
  const item = one("Rayquaza ex 039");
  assert.equal(item.card?.id, "np-39");
});

test("reads Pikachu 025 as the 151 Pikachu", () => {
  // Dec 25: the desk demo sample's "Pikachu 025" used to stay
  // ambiguous with the McDonald's 2021 Pikachu on top — every
  // Pikachu #25 ties on name and number, and catalog order crowned
  // the wrong one. The sample's other 151 line is "Mew ex 151", and
  // "025" is the zero-padded form 151 numbers are written in
  // (025/165). There is no Base Set Pikachu #25 (base1-25 is
  // Dewgong; Base Set Pikachu is #58). The other #25s stay offered
  // as alternatives — the preference only settles the pick.
  const item = one("Pikachu 025");
  assert.equal(item.card?.id, "sv3pt5-25");
  assert.equal(item.status, "matched");
  assert.ok(item.alternatives.some((alt) => alt.id === "mcd21-25"));
});

test("reads Pikachu 25 the same way, unpadded", () => {
  const item = one("Pikachu 25");
  assert.equal(item.card?.id, "sv3pt5-25");
  assert.equal(item.status, "matched");
});

test("the messy demo sample fully resolves — every line matched", () => {
  const expected: Record<string, string> = {
    "Dragonite TRR stamp": "ex7-15",
    "Rayquaza ex 039": "np-39",
    "charzard base set 4": "base1-4",
    "Umbreon VMAX 215": "swsh7-215",
    "Mew ex 151": "sv3pt5-151",
    "Pikachu 025": "sv3pt5-25",
  };
  const items = resolveText(catalog, SAMPLE_LIST);
  assert.equal(items.length, Object.keys(expected).length);
  for (const item of items) {
    assert.equal(item.status, "matched", item.raw);
    assert.equal(item.card?.id, expected[item.raw], item.raw);
  }
});

test("corrects a misspelled set and still offers the printings", () => {
  const item = one("umbreon skyridg");
  assert.equal(item.status, "ambiguous");
  assert.equal(item.card?.setId, "ecard3");
  assert.ok(item.corrections.some((correction) => correction.includes("skyridge")));
  const ids = [item.card?.id, ...item.alternatives.map((alt) => alt.id)].sort();
  assert.deepEqual(ids, ["ecard3-32", "ecard3-H30"]);
});

test("charizard expedition finds the 2002 Expedition Charizards", () => {
  const item = one("charizard expedition");
  assert.equal(item.card?.setId, "ecard1");
  const ids = [item.card?.id, ...item.alternatives.map((alt) => alt.id)].sort();
  assert.deepEqual(ids, ["ecard1-39", "ecard1-40", "ecard1-6"]);
});

test("a promo number like XY124 is the number, not a shorter set code", () => {
  const item = one("pikachu xy124");
  assert.equal(item.card?.id, "xyp-XY124");
  assert.equal(item.card?.setId, "xyp");
  assert.equal(item.alternatives.some((alt) => alt.setId === "xy12"), false);
});

test("a two-digit promo number like DP47 resolves to the DP promo", () => {
  const item = one("rayquaza dp47");
  assert.equal(item.card?.id, "dpp-DP47");
  assert.equal(item.card?.name, "Rayquaza C LV.X");
  assert.equal(item.status, "matched");
  // The four wrong Rayquaza ex cards the resolver used to offer instead.
  const wrong = ["bw6-85", "bw6-123", "bwp-BW47", "ex15-97"];
  assert.equal(item.alternatives.some((alt) => wrong.includes(alt.id)), false);
});

test("a one-digit shiny number like SL7 resolves to the Call of Legends shiny", () => {
  const item = one("lugia sl7");
  assert.equal(item.card?.id, "col1-SL7");
  assert.equal(item.card?.name, "Lugia");
  assert.equal(item.card?.setId, "col1");
  assert.equal(item.status, "matched");
});

test("a set code like DP1 still reads as the set, not a number", () => {
  const item = one("dialga dp1");
  assert.equal(item.card?.id, "dp1-1");
  assert.equal(item.card?.setId, "dp1");
  assert.equal(item.status, "matched");
});

test("leaves a nonsense line unmatched", () => {
  const item = one("blorbo zzz 999");
  assert.equal(item.status, "unmatched");
  assert.equal(item.card, null);
});

test("resolves a set code and number with no name", () => {
  const item = one("TRR 15");
  assert.equal(item.card?.id, "ex7-15");
});

test("reads grader, grade, and reverse holo from a typed line", () => {
  const item = one("PSA 9 Dragonite TRR reverse holo");
  assert.equal(item.card?.id, "ex7-15");
  assert.deepEqual(item.grading, { company: "PSA", grade: "9" });
  assert.equal(item.finish, "reverse");
});

test("reads TAG with a grade and non holo", () => {
  const item = one("TAG 9 Dragonite TRR non holo");
  assert.equal(item.card?.id, "ex7-15");
  assert.deepEqual(item.grading, { company: "TAG", grade: "9" });
  assert.equal(item.finish, "normal");
});

test("a bare stamp is read as reverse and says so", () => {
  const item = one("Dragonite TRR stamp");
  assert.equal(item.finish, "reverse");
  assert.equal(item.stampRead, true);
});

test("keeps both Fossil Dragonites when the edition and finish are unstated", () => {
  const item = one("dragonite fossil");
  assert.equal(item.card?.setId, "base3");
  const ids = [item.card?.id, ...item.alternatives.map((alt) => alt.id)].sort();
  assert.deepEqual(ids, ["base3-19", "base3-4"]);
  assert.equal(item.finish, null);
});

test("leaves the printing open when it is not stated", () => {
  const item = one("Dragonite TRR");
  assert.equal(item.finish, null);
  assert.equal(item.grading, null);
});

test("include all expands a set, a finish, and a name", () => {
  const holos = resolveText(catalog, "include all the holo cards from team rocket returns");
  assert.ok(holos.length > 5);
  assert.ok(holos.every((item) => item.card?.setId === holos[0]?.card?.setId));
  assert.ok(holos.every((item) => /holo/i.test(item.card?.rarity ?? "")));
  assert.equal(holos[0]?.finish, "holo");

  const stamps = resolveText(catalog, "include all reverse holo stamps for ex emerald set");
  assert.ok(stamps.length > 20);
  assert.ok(stamps.every((item) => item.card?.setId === "ex9"));
  assert.equal(stamps[0]?.finish, "reverse");
  assert.equal(stamps[0]?.stampRead, true);

  const groudon = resolveText(catalog, "include all groudon cards");
  assert.ok(groudon.length > 5);
  assert.ok(groudon.length <= 80);
  assert.ok(groudon.every((item) => item.card?.name.toLowerCase().includes("groudon")));
});

test("a one-letter slip in Dragonite does not offer Dragonair", () => {
  const item = one("trr dragonit");
  assert.equal(item.card?.id, "ex7-15");
  assert.equal(item.card?.name, "Dark Dragonite");
  assert.equal(item.alternatives.some((alt) => alt.name.includes("Dragonair")), false);
  assert.ok(item.corrections.some((correction) => correction.includes("dragonit")));
});

test("a typo in a name still finds a card that has the same name", () => {
  const item = one("dark dragonit");
  assert.equal(item.card?.name, "Dark Dragonite");
  assert.notEqual(item.status, "unmatched");
});

test("Tag Team is not a grader and 9.5 stays a grade", () => {
  const team = one("Pikachu & Zekrom Tag Team GX");
  assert.equal(team.grading, null);
  const half = parseList("BGS 9.5 Charizard base set 4")[0];
  assert.deepEqual(half?.grading, { company: "BGS", grade: "9.5" });
});

test("finds Karen's Umbreon by its English name (Japanese catalog)", () => {
  const item = one("karen's umbreon");
  assert.equal(item.card?.id, "ja-VS1-091");
  assert.equal(item.card?.name, "Karen's Umbreon");
  assert.equal(item.status, "matched");
});

test("finds Karen's Umbreon with its VS number", () => {
  const item = one("karen's umbreon 91");
  assert.equal(item.card?.id, "ja-VS1-091");
  assert.equal(item.status, "matched");
});

test("finds the CoroCoro Shining Mew by its English name (curated Japanese card)", () => {
  // Dan's "CoroCoro Mew" is the 2001 Shining Mew (CoroCoro Comic May
  // bonus card), not the 1997 glossy Mew — see PREFERRED_CARD in
  // resolve.ts. The 1997 Mew stays an alternative.
  const item = one("corocoro mew");
  assert.equal(item.card?.id, "ja-corocoro-shining-151");
  assert.equal(item.card?.name, "Shining Mew");
  assert.equal(item.status, "matched");
  assert.ok(item.alternatives.some((card) => card.id === "ja-corocoro-151"));
  const named = one("shining mew corocoro");
  assert.equal(named.card?.id, "ja-corocoro-shining-151");
  assert.equal(named.status, "matched");
  const reversed = one("mew corocoro");
  assert.equal(reversed.card?.id, "ja-corocoro-shining-151");
  assert.equal(reversed.status, "matched");
});

test("finds the 1997 glossy CoroCoro Mew by its nickname", () => {
  const item = one("glossy mew");
  assert.equal(item.card?.id, "ja-corocoro-151");
  assert.equal(item.card?.name, "CoroCoro Mew");
});

test("finds Falkner's Pidgeot through the trainer map (Japanese catalog)", () => {
  const item = one("falkner's pidgeot");
  assert.equal(item.card?.id, "ja-VS1-001");
  assert.equal(item.status, "matched");
});

test("finds a Japanese Mew by species, set id, and number", () => {
  const item = one("mew s12a 52");
  assert.equal(item.card?.id, "ja-S12a-052");
  assert.equal(item.status, "matched");
});

test("finds Shining Mew through its adjective alias (Japanese catalog)", () => {
  // Bare "shining mew" correctly lands on the English Shining Legends
  // print (sm35-40) — the exact name match — with the Japanese print
  // offered as an alternative. The number disambiguates to the Japanese
  // card (SM3p 041 vs the English 40).
  const plain = one("shining mew");
  assert.equal(plain.card?.id, "sm35-40");
  assert.ok(plain.alternatives.some((card) => card.id === "ja-SM3p-041"));
  const numbered = one("shining mew 041");
  assert.equal(numbered.card?.id, "ja-SM3p-041");
  assert.equal(numbered.status, "matched");
});

test("a Japanese card exposes its English display name and native name", () => {
  const catalogEntry = catalog.cards.find((entry) => entry.id === "ja-VS1-091");
  assert.ok(catalogEntry);
  const card = toPublic(catalog, catalogEntry);
  assert.equal(card.name, "Karen's Umbreon");
  assert.equal(card.language, "ja");
  assert.equal(card.nativeName, "カレンのウンブレオン");
  // TCGdex has no image for the VS set; the catalog carries a hand-verified
  // scan for this card instead, self-hosted under public/images/ja/ (see
  // the "images" map in ja-aliases.json).
  assert.equal(card.small, "/images/ja/karens-umbreon-vs91.jpg");
  const shiningMew = catalog.cards.find((entry) => entry.id === "ja-corocoro-shining-151");
  assert.ok(shiningMew);
  assert.equal(toPublic(catalog, shiningMew).small, "/images/ja/shining-mew-corocoro.jpg");
  const mew = catalog.cards.find((entry) => entry.id === "ja-S12a-052");
  assert.ok(mew);
  assert.equal(toPublic(catalog, mew).small, "https://assets.tcgdex.net/ja/S/S12a/052/low.png");
});

// December 25, 2026 — Dan on his phone, Desk follow-ups.
// "charzard base set 4" suggested nothing and the pull was blamed; the
// pull already fuzzy-matched it to Base Set Charizard #4/102 (base1-4,
// not Base Set 2), and the suggest path is pinned in searchable.test.ts.
test("a one-letter misspelling still pulls the right print: 'charzard base set 4'", () => {
  const item = one("charzard base set 4");
  assert.equal(item.card?.id, "base1-4");
  assert.equal(item.card?.name, "Charizard");
  assert.equal(item.card?.setId, "base1");
  assert.equal(item.status, "matched");
});

// The picked Giratina line carries a two-digit promo number: parseList
// leaves it unclaimed and the resolver promotes it (PROMO_NUMBER +
// isCatalogNumber) at pull time — the line resolves to the holo DP38.
test("the picked Giratina line resolves with its promo number", () => {
  const item = one("Giratina LV.X DP38 · Holo");
  assert.equal(item.card?.id, "dpp-DP38");
  assert.equal(item.card?.name, "Giratina LV.X");
  assert.equal(item.finish, "holo");
  assert.equal(item.status, "matched");
});

// December 25, 2026 — Dan on his phone: he picked Gold Star Espeon
// and "Pull the cards" replaced it with Espeon #16 Sandstorm. The ★
// is the card's identity: normalize() used to strip it, so the line
// read as "espeon 16" and the Sandstorm #16 won the tie. The glyph now
// expands to "gold star" on the query side, the same words the catalog
// already indexes the card under — the picked line resolves to the
// Gold Star, POP Series 5 #16, matched.
test("a picked Gold Star Espeon line keeps the gold star, not the Sandstorm #16", () => {
  const item = one("Espeon ★ 16 · Non-holo");
  assert.equal(item.card?.id, "pop5-16");
  assert.equal(item.card?.name, "Espeon ★");
  assert.equal(item.card?.setId, "pop5");
  assert.equal(item.finish, "normal");
  assert.equal(item.status, "matched");
});

// A user's explicit picker selection is FINAL: a locked line is never
// re-resolved, even when the text on its own would resolve to a
// different card. A lock for an unknown card id, or one shifted by an
// earlier bulk line, falls back to normal resolution instead of
// breaking the pull.
test("a locked pick is final even when the text would resolve elsewhere", () => {
  const [locked] = resolveText(catalog, "Espeon ★ 16 · Non-holo", undefined, {
    0: { cardId: "pop5-16", finish: "normal" },
  });
  assert.equal(locked?.card?.id, "pop5-16");
  assert.equal(locked?.status, "matched");
  // Bare "Espeon 16" resolves to the Sandstorm #16 on its own — the
  // lock overrules it to the Gold Star the user picked.
  const [overruled] = resolveText(catalog, "Espeon 16", undefined, {
    0: { cardId: "pop5-16", finish: "normal" },
  });
  assert.equal(overruled?.card?.id, "pop5-16");
  assert.equal(overruled?.status, "matched");
  // A lock naming a card that isn't in the catalog resolves normally.
  const [unknown] = resolveText(catalog, "Espeon 16", undefined, {
    0: { cardId: "no-such-card", finish: "normal" },
  });
  assert.equal(unknown?.card?.id, "ex2-16");
});
