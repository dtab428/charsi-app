import assert from "node:assert/strict";
import { test } from "node:test";
import { affiliateUrl, allowedImageUrl, ebaySearchUrl, searchPhrase, tcgplayerProductUrl, tcgplayerSearchUrl } from "./links";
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
  assert.equal(searchPhrase(karen), "Pokemon Karen's Umbreon Pokemon VS 091/141");
});

test("a gold-star card searches with the words, never the ★ glyph", () => {
  const star = {
    name: "Rayquaza ★",
    setId: "ex8",
    setName: "Deoxys",
    number: "107",
    printedTotal: 107,
  } as PublicCard;
  assert.equal(searchPhrase(star), "Pokemon Rayquaza Gold Star Deoxys 107/107");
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
  assert.equal(keywords.includes("BW93/101"), true);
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

// Slice 15, spec §24: outbound eBay links carry the affiliate tag, the
// same pattern as the TCGplayer affiliate links. The tag needs a
// campaign id; without one the link stays plain.
test("affiliateUrl tags eBay links with the campaign id, and leaves the rest alone", () => {
  const before = process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID;
  process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID = "123456789";
  try {
    const tagged = new URL(affiliateUrl("https://www.ebay.com/itm/123456789012"));
    assert.equal(tagged.searchParams.get("campid"), "123456789");
    assert.equal(tagged.searchParams.get("mkevt"), "1");
    assert.equal(tagged.searchParams.get("mkcid"), "1");
    assert.equal(tagged.searchParams.get("toolid"), "10001");
    // Tagging twice does not stack the tag.
    assert.equal(affiliateUrl(tagged.toString()), tagged.toString());
    // Non-eBay hosts are untouched.
    assert.equal(affiliateUrl("https://example.com/x"), "https://example.com/x");
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID;
    else process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID = before;
  }
});

test("affiliateUrl leaves eBay links plain without a campaign id", () => {
  const before = process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID;
  delete process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID;
  try {
    assert.equal(affiliateUrl("https://www.ebay.com/itm/123456789012"), "https://www.ebay.com/itm/123456789012");
    // A search URL built the same way stays plain too.
    assert.doesNotMatch(ebaySearchUrl(umbreon, "bin"), /campid/);
  } finally {
    if (before !== undefined) process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID = before;
  }
});

test("ebaySearchUrl carries the affiliate tag when a campaign id is set", () => {
  const before = process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID;
  process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID = "123456789";
  try {
    assert.match(ebaySearchUrl(umbreon, "bin"), /campid=123456789/);
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID;
    else process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID = before;
  }
});
