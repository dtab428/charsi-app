import assert from "node:assert/strict";
import { test } from "node:test";
import { editionClause, finishClause, isStarCard, listingMatchesGrade, listingMatchesNumber, listingMatchesPrinting, listingMatchesStar, listingMatchesWear, saysStar } from "./listing-match";

test("1st edition keeps a stamped title and drops Unlimited", () => {
  assert.equal(listingMatchesPrinting("Pokemon Fossil 1st Edition Dragonite 4/62 PSA 9", "1stEditionHolofoil"), true);
  assert.equal(listingMatchesPrinting("Pokemon Dragonite 4/62 Fossil Holo Rare Unlimited 1999", "1stEditionHolofoil"), false);
  assert.equal(listingMatchesPrinting("1999 WOTC Pokemon FOSSIL DRAGONITE HOLO 4/62 RARE", "1stEditionHolofoil"), false);
});

test("Unlimited keeps an unlimited title and drops a 1st edition title", () => {
  assert.equal(listingMatchesPrinting("Dragonite Holo Fossil Unlimited 4/62", "unlimitedHolofoil"), true);
  assert.equal(listingMatchesPrinting("Dragonite 4/62 1st Edition Fossil Holo", "unlimitedHolofoil"), false);
  assert.equal(listingMatchesPrinting("Charizard 4/102 1st Edition Shadowless", "unlimitedHolofoil"), false);
});

test("the search clause names one printing and rejects the other", () => {
  assert.equal(editionClause("first"), "1st -unlimited -unl");
  assert.equal(editionClause("unlimited"), "Unlimited -1st -shadowless");
  assert.equal(editionClause("shadowless"), "shadowless -1st -first");
  assert.equal(editionClause(null), "");
});

test("a reverse holo keeps a reverse title and drops a plain Rare Holo", () => {
  const regular = "Espeon δ 4/113 Pokemon Delta Species 2005 Rare Holo Card LP";
  const reverse = "Espeon δ 4/113 Delta Species Reverse Holo";
  const rev = "Espeon 4/113 Delta Species Rev Holo";
  assert.equal(listingMatchesPrinting(regular, "reverseHolofoil"), false);
  assert.equal(listingMatchesPrinting(reverse, "reverseHolofoil"), true);
  assert.equal(listingMatchesPrinting(rev, "reverseHolofoil"), true);
  assert.equal(listingMatchesPrinting(regular, "holofoil"), true);
  assert.equal(listingMatchesPrinting(reverse, "holofoil"), false);
  assert.equal(listingMatchesPrinting("Pokemon Card Espeon δ Delta Species Stamped 4/113", "holofoil"), false);
  assert.equal(listingMatchesPrinting("Pokemon Card Espeon δ Delta Species Stamped 4/113", "reverseHolofoil"), true);
  assert.equal(finishClause("reverse"), "reverse");
  assert.equal(finishClause("holo"), "-reverse");
});

test("a bare number only counts zero-padded to 3 digits — grades, lot sizes, and other fractions don't", () => {
  // Grok Build regression: the old bare-number fallback read the grade digit,
  // a lot size, or another card's fraction numerator as the card number.
  assert.equal(listingMatchesNumber("Charizard Expedition 40/165 PSA 6", "6", 165), false);
  assert.equal(listingMatchesNumber("Charizard Expedition 39/165 PSA 6", "6", 165), false);
  assert.equal(listingMatchesNumber("Dark Dragonite 5/82 PSA 8", "5", 109), false);
  assert.equal(listingMatchesNumber("Pikachu lot of 6 cards", "6", 102), false);
  // And the Rayquaza 039 case that the fallback was added for still matches.
  assert.equal(listingMatchesNumber("Rayquaza ex Black Star Promo 039 PSA 8", "39", 40), true);
  assert.equal(listingMatchesNumber("Rayquaza ex Black Star Promo #039 PSA 8", "39", 40), true);
  assert.equal(listingMatchesNumber("Dark Dragonite 015 PSA 8 Reverse Holo", "15", 109), true);
});

test("a number keeps 4/113 and #4, and drops another card’s number", () => {
  assert.equal(listingMatchesNumber("Espeon 4/113 Reverse Holo", "4", 113), true);
  assert.equal(listingMatchesNumber("ESPEON #4 REVERSE FOIL PSA 8", "4", 113), true);
  assert.equal(listingMatchesNumber("Espeon Reverse Holofoil 033/131", "4", 113), false);
  assert.equal(listingMatchesNumber("Espeon 16/100 Reverse Holo", "4", 113), false);
  assert.equal(listingMatchesNumber("Charizard #40 PSA 8", "6", 165), false);
  assert.equal(listingMatchesNumber("Charizard 6/165 PSA 8", "6", 165), true);
});

test("a grade keeps that slab, raw drops every slab, and all keeps both", () => {
  const slab = "Espeon 4/113 Reverse Holo PSA 8";
  const raw = "Espeon 4/113 Reverse Holo Heavily Played";
  const half = "Charizard Expedition BGS 8.5";
  assert.equal(listingMatchesGrade(slab, null), true);
  assert.equal(listingMatchesGrade(raw, null), true);
  assert.equal(listingMatchesGrade(slab, "raw"), false);
  assert.equal(listingMatchesGrade(raw, "raw"), true);
  assert.equal(listingMatchesGrade("Espeon Reverse Foil Graded DSG 1", "raw"), false);
  assert.equal(listingMatchesGrade(slab, { company: "PSA", grade: "8" }), true);
  assert.equal(listingMatchesGrade(slab, { company: "PSA", grade: "10" }), false);
  assert.equal(listingMatchesGrade("CGC 10 PRISTINE Espeon", { company: "PSA", grade: "8" }), false);
  assert.equal(listingMatchesGrade(half, { company: "BGS", grade: "8" }), false);
  assert.equal(listingMatchesGrade(half, { company: "BGS", grade: "8.5" }), true);
  assert.equal(listingMatchesWear(raw, "HP"), true);
  assert.equal(listingMatchesWear(raw, "NM"), false);
  assert.equal(listingMatchesWear(raw, null), true);
});

test("base charizard shadowless keeps unlimited shadowless and drops the 1st edition stamp", () => {
  assert.equal(listingMatchesPrinting("Charizard 4/102 Unlimited Shadowless Holo", "unlimitedShadowlessHolofoil"), true);
  assert.equal(listingMatchesPrinting("Charizard 4/102 1st Edition Shadowless", "unlimitedShadowlessHolofoil"), false);
  assert.equal(listingMatchesPrinting("Charizard 4/102 1st Edition Shadowless Holo", "firstEditionShadowlessHolofoil"), true);
  assert.equal(listingMatchesPrinting("Charizard 4/102 Unlimited Shadowless", "unlimitedHolofoil"), false);
  assert.equal(listingMatchesPrinting("Charizard 4/102 Unlimited Holo", "unlimitedHolofoil"), true);
});

test("a gold-star card accepts every star form, and a plain card rejects a star claim", () => {
  // ★, "gold star", "goldstar", "gold-star", and a bare "star" are the same
  // marker — sellers write any of them, or just the number.
  const starForms = [
    "2005 Pokemon EX Deoxys Rayquaza Gold Star 107/107 PSA 8",
    "2005 Pokemon EX Deoxys Rayquaza ★ 107/107 PSA 8",
    "Rayquaza goldstar 107/107 PSA 8",
    "Rayquaza gold-star 107/107 PSA 8",
    "Rayquaza star 107/107 PSA 8",
  ];
  for (const title of starForms) {
    assert.equal(saysStar(title), true, title);
    assert.equal(listingMatchesStar(title, true), true, title);
  }
  // A title with no star marker at all still matches a star card on the number.
  assert.equal(saysStar("Rayquaza 107/107 PSA 8"), false);
  assert.equal(listingMatchesStar("Rayquaza 107/107 PSA 8", true), true);
  // The same star claim on the regular Rayquaza (22/107) is a mismatch.
  assert.equal(listingMatchesStar("2005 Pokemon EX Deoxys Rayquaza Gold Star 107/107 PSA 8", false), false);
  assert.equal(listingMatchesStar("Rayquaza 22/107 PSA 8", false), true);
  // "Black Star Promo" is a set name, not a gold star — it must not trip
  // the star check on a plain promo card.
  assert.equal(saysStar("2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8"), false);
  assert.equal(listingMatchesStar("2006 Pokemon Rayquaza ex Holo Black Star Promo #039 PSA 8", false), true);
  // The star card is detected from the catalog name and subtype — and a
  // Prism Star (◇) is a different thing, not a gold star.
  assert.equal(isStarCard({ name: "Rayquaza ★", subtypes: ["Basic", "Star"] }), true);
  assert.equal(isStarCard({ name: "Rayquaza", subtypes: ["Basic"] }), false);
  assert.equal(isStarCard({ name: "Giratina ◇", subtypes: ["Basic", "Prism Star"] }), false);
});
