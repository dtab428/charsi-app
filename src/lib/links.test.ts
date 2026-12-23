import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedImageUrl, altSearchUrl, ebayKeywordTerms, ebaySearchUrl, facebookSearchUrl, fanaticsSearchUrl, goldinSearchUrl, searchPhrase, tcgplayerProductUrl, tcgplayerSearchUrl } from "./links";
import type { PublicCard } from "./types";

const umbreon = {
  name: "Umbreon",
  setName: "BW Black Star Promos",
  number: "BW93",
  printedTotal: 101,
} as PublicCard;

test("Rayquaza ex 039 searches as the printed promo number", () => {
  const rayquaza = {
    name: "Rayquaza ex",
    setId: "np",
    setName: "Nintendo Black Star Promos",
    number: "39",
    printedTotal: 40,
  } as PublicCard;
  const href = tcgplayerSearchUrl(rayquaza);
  assert.equal(new URL(href).searchParams.get("q"), "Rayquaza ex 039");
  assert.equal(searchPhrase(rayquaza), "Pokemon Rayquaza ex 039");
});

test("a TCGplayer product link opens that printing in Near Mint", () => {
  const href = tcgplayerProductUrl("https://www.tcgplayer.com/product/85633/pokemon-ex-emerald-gardevoir", "reverseHolofoil");
  assert.equal(href, "https://www.tcgplayer.com/product/85633/pokemon-ex-emerald-gardevoir?Printing=Reverse+Holofoil&page=1&Condition=Near+Mint");
  assert.equal(tcgplayerProductUrl("https://www.tcgplayer.com/search/pokemon/product?q=Gardevoir", "holofoil"), "https://www.tcgplayer.com/search/pokemon/product?q=Gardevoir");
});

test("a played raw link asks TCGplayer and eBay for that wear", () => {
  const href = tcgplayerProductUrl("https://www.tcgplayer.com/product/85633/pokemon-ex-emerald-gardevoir", "reverseHolofoil", "LP");
  assert.equal(href, "https://www.tcgplayer.com/product/85633/pokemon-ex-emerald-gardevoir?Printing=Reverse+Holofoil&page=1&Condition=Lightly+Played");
  const ebay = ebaySearchUrl(umbreon, "bin", null, "holo", "HP");
  assert.equal(ebay.includes("Card%2520Condition=Heavily%2520Played%2520%2528Poor%2529"), true);
  const damaged = ebaySearchUrl(umbreon, "sold", null, "", "DMG");
  assert.equal(new URL(damaged).searchParams.get("_nkw")?.includes("damaged"), true);
  assert.equal(damaged.includes("Card%2520Condition"), false);
  // The number is the bare catalog number, never the n/total fraction.
  const keywords = new URL(ebay).searchParams.get("_nkw") ?? "";
  assert.equal(keywords.includes("BW93"), true);
  assert.equal(keywords.includes("BW93/101"), false);
  assert.doesNotMatch(keywords, /\d+\/\d+/);
});

test("a 1st edition search asks for that printing and rejects Unlimited", () => {
  const fossil = { name: "Dragonite", setName: "Fossil", number: "4", printedTotal: 62 } as PublicCard;
  const href = ebaySearchUrl(fossil, "auction", null, "holo", null, "first");
  const keywords = new URL(href).searchParams.get("_nkw") ?? "";
  assert.equal(keywords.includes("1st"), true);
  assert.equal(keywords.includes("-unlimited"), true);
  assert.equal(keywords.includes("-unl"), true);
  const unlimited = new URL(ebaySearchUrl(fossil, "bin", null, "holo", null, "unlimited")).searchParams.get("_nkw") ?? "";
  assert.equal(unlimited.includes("Unlimited"), true);
  assert.equal(unlimited.includes("-1st"), true);
});

test("a Japanese set name searches without 'Card' and without a split accent", () => {
  const karen = {
    name: "Karen's Umbreon",
    setId: "ja-VS1",
    setName: "Pokémon Card VS",
    number: "091",
    printedTotal: 141,
  } as PublicCard;
  // "Pokémon Card VS" is listed as "Pokemon VS" — no seller writes
  // "Card", and the accent must deburr to "Pokemon", never "Poke mon".
  // "091" has a leading zero, and no single number term covers both the
  // "#091" and "91/141" title styles, so the number leaves the query
  // entirely (the lane matchers enforce it client-side).
  assert.equal(searchPhrase(karen), "Pokemon Karen's Umbreon Pokemon VS");
  assert.equal(ebayKeywordTerms(karen), "Pokemon Karen's Umbreon Pokemon VS");
});

test("Gold Star Espeon searches #16, never the 16/17 fraction", () => {
  // The Espeon bug (Dec 22): searchPhrase built "Pokemon Espeon Gold
  // Star POP Series 5 16/17" and eBay exact-match failed on the
  // fraction, so the click-through returned "no exact matches found"
  // while the lane query "Pokemon Espeon Gold Star POP #16 PSA 8"
  // returned exact matches. One shared builder now serves both.
  const espeon = {
    name: "Espeon ★",
    setId: "pop5",
    setName: "POP Series 5",
    number: "16",
    printedTotal: 17,
  } as PublicCard;
  assert.equal(ebayKeywordTerms(espeon), "Pokemon Espeon Gold Star POP Series 5 #16");
  assert.equal(searchPhrase(espeon), "Pokemon Espeon Gold Star POP Series 5 #16");
  const href = ebaySearchUrl(espeon, "bin", { company: "PSA", grade: "8" });
  const url = new URL(href);
  const keywords = url.searchParams.get("_nkw") ?? "";
  assert.equal(keywords, "Pokemon Espeon Gold Star POP Series 5 #16");
  assert.doesNotMatch(keywords, /\d+\/\d+/, "no set-total fraction in _nkw");
  assert.doesNotMatch(keywords, /[()]/, "no parentheses in _nkw");
  assert.equal(keywords.includes("PSA"), false, "grade is never a keyword in _nkw");
  // Grade travels only as aspect params.
  assert.equal(url.searchParams.get("Graded"), "Yes");
  assert.equal(url.searchParams.get("Grade"), "8");
  assert.equal(url.searchParams.get("Professional%20Grader"), "Professional%20Sports%20Authenticator%20%28PSA%29");
  // The other outbound links share the fixed phrase — none of them may
  // carry the fraction either.
  assert.equal(new URL(goldinSearchUrl(espeon)).searchParams.get("q"), "Pokemon Espeon Gold Star POP Series 5 #16");
  assert.equal(new URL(fanaticsSearchUrl(espeon)).searchParams.get("q"), "site:fanaticscollect.com Pokemon Espeon Gold Star POP Series 5 #16");
  assert.equal(new URL(altSearchUrl(espeon)).searchParams.get("q"), "site:alt.xyz Pokemon Espeon Gold Star POP Series 5 #16");
  assert.equal(new URL(facebookSearchUrl(espeon)).searchParams.get("query"), "Pokemon Espeon Gold Star POP Series 5 #16");
});

test("a gold-star card searches with the words, never the ★ glyph", () => {
  const star = {
    name: "Rayquaza ★",
    setId: "ex8",
    setName: "Deoxys",
    number: "107",
    printedTotal: 107,
  } as PublicCard;
  assert.equal(searchPhrase(star), "Pokemon Rayquaza Gold Star Deoxys #107");
  assert.equal(tcgplayerSearchUrl(star).includes("★"), false);
  assert.equal(new URL(tcgplayerSearchUrl(star)).searchParams.get("q"), "Rayquaza Gold Star Deoxys 107");
});

test("a graded eBay search uses Graded, Grade, and Professional Grader", () => {
  const href = ebaySearchUrl(umbreon, "auction", { company: "PSA", grade: "7" });
  const url = new URL(href);
  assert.equal(url.searchParams.get("Graded"), "Yes");
  assert.equal(url.searchParams.get("Grade"), "7");
  assert.equal(url.searchParams.get("LH_Auction"), "1");
  assert.equal(url.searchParams.get("Professional%20Grader"), "Professional%20Sports%20Authenticator%20%28PSA%29");
  assert.equal(href.includes("Professional%2520Grader=Professional%2520Sports%2520Authenticator%2520%2528PSA%2529"), true);
  const keywords = url.searchParams.get("_nkw") ?? "";
  assert.equal(keywords.includes("PSA"), false);
  assert.equal(keywords.includes("Umbreon"), true);
  assert.equal(keywords.includes("BW93"), true);
  assert.equal(keywords.includes("BW93/101"), false);
});

// December 15, 2026 — the Downloaded sheet left Karen's Umbreon and
// CoroCoro Mew blank because the image proxy rejected their pictures:
// self-hosted scans are relative /images/ja/... paths and the 1997 Mew
// is hosted on serebii.net, neither of which the allow-list knew.
test("allows self-hosted catalog scans and Serebii, rejects the rest", () => {
  assert.equal(allowedImageUrl("/images/ja/karens-umbreon-vs91.jpg"), true);
  assert.equal(allowedImageUrl("/images/ja/shining-mew-corocoro.jpg"), true);
  assert.equal(allowedImageUrl("https://www.serebii.net/card/miscellaneouspromos1997/1.jpg"), true);
  assert.equal(allowedImageUrl("https://images.pokemontcg.io/ex7/15.png"), true);
  assert.equal(allowedImageUrl("/images/../.env"), false);
  assert.equal(allowedImageUrl("/images/ja/x.jpg?secret=1"), false);
  assert.equal(allowedImageUrl("//evil.example.com/images/ja/x.jpg"), false);
  assert.equal(allowedImageUrl("https://evil.example.com/images/ja/x.jpg"), false);
  assert.equal(allowedImageUrl("http://images.pokemontcg.io/ex7/15.png"), false);
  assert.equal(allowedImageUrl("/other/x.jpg"), false);
});
