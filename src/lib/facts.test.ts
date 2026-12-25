import assert from "node:assert/strict";
import { test } from "node:test";
import { finishTwins, holoScan, keptAfterChoice, mergePrintings, printScan, printingFamily, printingOwner, resolveActive, saleAverages, shownPicture, withFinishFlags } from "./facts";
import { preferPricedVariants } from "./prices";
import type { PriceQuote, PublicCard } from "./types";
import { finishOf, reverseStamp, variantLabel, withoutGenericEditions } from "./format";
import { stampLogo } from "./stamp-art";
import type { VariantQuote } from "./types";

function variant(key: string, market: number | null = 10, productUrl: string | null = null): VariantQuote {
  return { key, label: key, market, low: null, mid: null, high: null, currency: "USD", productUrl };
}

const fossil = [
  variant("1stEditionHolofoil", 629),
  variant("unlimitedHolofoil", 188),
  variant("holofoil", 200),
  variant("1stEdition", 104),
  variant("unlimited", 40),
  variant("normal"),
];

test("an illustration rare stays its own card, and a holo stays a printing of the non-holo", () => {
  const regular = { id: "me6-84", setId: "me6", name: "Mega Rayquaza ex", rarity: "Double Rare" };
  const sir = { id: "me6-138", setId: "me6", name: "Mega Rayquaza ex", rarity: "Special Illustration Rare" };
  const hyper = { id: "me6-141", setId: "me6", name: "Mega Rayquaza ex", rarity: "Mega Hyper Rare" };
  assert.deepEqual(printingFamily(regular, [sir, hyper]).map((card) => card.id), ["me6-84"]);
  assert.equal(finishTwins("Double Rare", "Special Illustration Rare"), false);
  const plain = { id: "ecard3-32", setId: "ecard3", name: "Umbreon", rarity: "Rare" };
  const holo = { id: "ecard3-H30", setId: "ecard3", name: "Umbreon", rarity: "Rare Holo" };
  assert.deepEqual(printingFamily(plain, [holo]).map((card) => card.id), ["ecard3-32", "ecard3-H30"]);
});

test("a holofoil copy saved on the non-holo card uses the holo scan", () => {
  const plain = { id: "ecard3-32", rarity: "Rare", large: "moon" };
  const holo = { id: "ecard3-H30", rarity: "Rare Holo", large: "crystal" };
  assert.equal(holoScan(plain, "holofoil", [plain, holo]), "crystal");
  assert.equal(holoScan(holo, "holo", [plain, holo]), "crystal");
  assert.equal(holoScan(plain, "normal", [plain, holo]), "moon");
});

test("the listing fallback uses the right printing's scan (Skyridge Umbreon)", () => {
  // The live bug: a holo PSA 9 listing saved on ecard3-32 showed the
  // non-holo scan. The fallback must be the holo twin's scan.
  const plain = { id: "ecard3-32", rarity: "Rare", large: "https://images.pokemontcg.io/ecard3/32_hires.png" };
  const holo = { id: "ecard3-H30", rarity: "Rare Holo", large: "https://images.pokemontcg.io/ecard3/H30_hires.png" };
  const family = [plain, holo];
  assert.equal(printScan(plain, "holofoil", family), "https://images.pokemontcg.io/ecard3/H30_hires.png");
  assert.equal(printScan(holo, "holofoil", family), "https://images.pokemontcg.io/ecard3/H30_hires.png");
  // A reverse holo has no scan of its own — the holo artwork is the right photo.
  assert.equal(printScan(plain, "reverseHolofoil", family), "https://images.pokemontcg.io/ecard3/H30_hires.png");
  assert.equal(printScan(holo, "reverseHolofoil", family), "https://images.pokemontcg.io/ecard3/H30_hires.png");
  // A non-holo print saved on the holo entry shows the flat twin.
  assert.equal(printScan(holo, "normal", family), "https://images.pokemontcg.io/ecard3/32_hires.png");
  assert.equal(printScan(plain, "normal", family), "https://images.pokemontcg.io/ecard3/32_hires.png");
  // No twin at all: the linked card's own scan, whatever the print.
  assert.equal(printScan(plain, "holofoil", [plain]), "https://images.pokemontcg.io/ecard3/32_hires.png");
  assert.equal(printScan(plain, null, family), "https://images.pokemontcg.io/ecard3/32_hires.png");
});

test("a holo-only price does not grow a fake non-holo", () => {
  // Roaring Skies M Rayquaza-EX 61 is holofoil only. TCGdex still flags it normal:true.
  const priced = [variant("holofoil", 144.13)];
  const kept = withFinishFlags(priced, { normal: true, holo: false, reverse: false }, null);
  assert.deepEqual(kept.map((entry) => entry.key), ["holofoil"]);
  const cap = withFinishFlags([variant("normal", 1), variant("reverseHolofoil", 2)], { normal: true, holo: false, reverse: false }, null);
  assert.deepEqual(cap.map((entry) => entry.key), ["normal", "reverseHolofoil"]);
});

test("unlimited covers the stamp on the hires scan and 1st edition keeps it", () => {
  const small = "https://images.pokemontcg.io/base3/4.png";
  const large = "https://images.pokemontcg.io/base3/4_hires.png";
  const unlimited = variant("unlimited");
  unlimited.image = large;
  const first = variant("1stEdition");
  first.image = small;
  assert.equal(shownPicture([unlimited, first], "unlimited", "normal", small, large), `/api/image?src=${encodeURIComponent(large)}&cover=stamp`);
  assert.equal(shownPicture([unlimited, first], "1stEdition", "normal", small, large), large);
  assert.equal(shownPicture([unlimited], "unlimited", "normal", "https://images.example/plain.png", ""), "https://images.example/plain.png");
  const base = "https://images.pokemontcg.io/base1/4_hires.png";
  assert.equal(shownPicture([], "unlimitedShadowlessHolofoil", "holo", base, base), `/api/image?src=${encodeURIComponent(base)}&cover=stamp`);
  assert.equal(shownPicture([], "firstEditionShadowlessHolofoil", "holo", base, base), base);
});

test("a holo printing uses the hires scan when the variant has no photo of its own", () => {
  const flat = "https://images.example/small.png";
  const holo = "https://images.example/hires.png";
  const variants = [variant("normal"), variant("holofoil"), variant("reverseHolofoil")];
  assert.equal(shownPicture(variants, "holofoil", "holo", flat, holo), holo);
  assert.equal(shownPicture(variants, "normal", "normal", flat, holo), flat);
  assert.equal(shownPicture(variants, "reverseHolofoil", "reverse", flat, holo), holo);
  variants[1].image = "https://images.example/own.png";
  assert.equal(shownPicture(variants, "holofoil", "holo", flat, holo), "https://images.example/own.png");
});

test("choosing one card drops the other prompt matches and keeps its printings", () => {
  const card = (id: string, setId: string, name: string) => ({ id, setId, name }) as PublicCard;
  const promo = card("bwp-BW93", "bwp", "Umbreon");
  const evolutions = card("xy12-94", "xy12", "Umbreon");
  const fossilHolo = card("base3-4", "base3", "Dragonite");
  const fossilPlain = card("base3-19", "base3", "Dragonite");
  assert.deepEqual(keptAfterChoice(evolutions, [promo, card("smp-SM36", "smp", "Umbreon-GX")], promo).map((entry) => entry.id), []);
  assert.deepEqual(keptAfterChoice(fossilHolo, [fossilPlain, card("ex7-15", "ex7", "Dark Dragonite")], fossilPlain).map((entry) => entry.id), ["base3-4"]);
});

test("edition printings stay distinct and the generic holo is dropped", () => {
  const kept = withoutGenericEditions(fossil).map((entry) => entry.key);
  assert.deepEqual(kept, ["1stEditionHolofoil", "unlimitedHolofoil", "1stEdition", "unlimited"]);
  assert.equal(finishOf("1stEdition"), "normal");
  assert.equal(finishOf("1stEditionHolofoil"), "holo");
  assert.equal(variantLabel("1stEdition"), "1st edition non-holo");
  assert.equal(variantLabel("unlimitedHolofoil"), "Unlimited holo");
});

test("fossil dragonite asks before it shows a price", () => {
  const merged = mergePrintings([
    { cardId: "base3-4", variants: fossil.slice(0, 3) },
    { cardId: "base3-19", variants: fossil.slice(3) },
  ]);
  const open = resolveActive({ finish: null, modifiers: [], variants: merged, pickedKey: null, loaded: true });
  assert.equal(open.needsPick, true);
  assert.equal(open.key, null);

  const holoOnly = resolveActive({ finish: "holo", modifiers: ["holo"], variants: merged, pickedKey: null, loaded: true });
  assert.equal(holoOnly.needsPick, true);

  const exact = resolveActive({ finish: "holo", modifiers: ["first", "holo"], variants: merged, pickedKey: null, loaded: true });
  assert.equal(exact.needsPick, false);
  assert.equal(exact.key, "1stEditionHolofoil");
  assert.equal(exact.cardId, "base3-4");

  const nonHolo = resolveActive({ finish: "normal", modifiers: ["first", "nonholo"], variants: merged, pickedKey: null, loaded: true });
  assert.equal(nonHolo.key, "1stEdition");
  assert.equal(nonHolo.cardId, "base3-19");
});

test("an unpriced non-holo gives way to a priced holo", () => {
  const blank = { source: "tcgdex", updatedAt: null, productUrl: null, variants: [variant("normal", null)], cardmarket: null, graded: [], trends: [] } satisfies PriceQuote;
  const priced = { source: "pokemon-tcg", updatedAt: null, productUrl: "https://www.tcgplayer.com/product/1", variants: [variant("holofoil", 250)], cardmarket: null, graded: [], trends: [] } satisfies PriceQuote;
  const kept = preferPricedVariants(blank, priced);
  assert.equal(kept?.variants[0]?.key, "holofoil");
  assert.equal(kept?.variants.length, 1);
  const already = preferPricedVariants(priced, blank);
  assert.equal(already?.variants[0]?.key, "holofoil");
});

test("only the stamped EX sets get a set symbol", () => {
  assert.equal(reverseStamp("ecard3"), "");
  assert.equal(reverseStamp("ex1"), "");
  assert.equal(reverseStamp("ex7"), "ex7");
  assert.equal(reverseStamp("ex16"), "ex16");
  assert.equal(stampLogo("ex7"), "/stamps/ex7.png");
  assert.equal(stampLogo("ecard3"), null);
});

test("a modern card with three finishes still asks, and a stated reverse does not", () => {
  const variants = [variant("normal"), variant("holofoil"), variant("reverseHolofoil")];
  const open = resolveActive({ finish: null, modifiers: [], variants, pickedKey: null, loaded: true });
  assert.equal(open.needsPick, true);
  const reverse = resolveActive({ finish: "reverse", modifiers: ["reverse"], variants, pickedKey: null, loaded: true });
  assert.equal(reverse.needsPick, false);
  assert.equal(reverse.key, "reverseHolofoil");
});

test("each Expedition number keeps its own printings, even when the finish repeats", () => {
  const charizard6 = [variant("holofoil", 100, "https://www.tcgplayer.com/product/84183"), variant("reverseHolofoil", 436.08, "https://www.tcgplayer.com/product/84183")];
  const charizard39 = [variant("normal", 207.65, "https://www.tcgplayer.com/product/84184"), variant("reverseHolofoil", 750, "https://www.tcgplayer.com/product/84184")];
  const charizard40 = [variant("normal", 152.17, "https://www.tcgplayer.com/product/84185"), variant("reverseHolofoil", 449.99, "https://www.tcgplayer.com/product/84185")];
  const merged = mergePrintings([
    { cardId: "ecard1-6", variants: charizard6 },
    { cardId: "ecard1-39", variants: charizard39 },
    { cardId: "ecard1-40", variants: charizard40 },
  ]);
  assert.equal(merged.filter((entry) => entry.key === "reverseHolofoil").length, 3);
  assert.equal(merged.filter((entry) => entry.key === "normal").length, 2);
  const open = resolveActive({ finish: null, modifiers: [], variants: merged, pickedKey: null, loaded: true });
  assert.equal(open.needsPick, true);
  const picked = resolveActive({ finish: null, modifiers: [], variants: merged, pickedKey: "normal", pickedCardId: "ecard1-40", loaded: true });
  assert.equal(picked.cardId, "ecard1-40");
  assert.equal(picked.key, "normal");
});

test("the same product listed under two numbers collapses to one printing", () => {
  const holo = variant("holofoil", 689.86, "https://www.tcgplayer.com/product/42");
  const merged = mergePrintings([
    { cardId: "ecard3-H30", variants: [holo] },
    { cardId: "ecard3-32", variants: [holo] },
  ]);
  assert.equal(merged.length, 1);
});

function quoteWithCardmarket(holoAvg7: number | null = 795.7): PriceQuote {
  // Dark Dragonite, EX Team Rocket Returns (ex7-15), live TCGdex payload
  // Dec 24, 2026: plain avg7 €38.56, "-holo" avg7 €795.70.
  return {
    source: "tcgdex",
    updatedAt: "2026-12-24T14:33:53.418Z",
    productUrl: null,
    variants: [variant("normal"), variant("holofoil"), variant("reverseHolofoil")],
    cardmarket: {
      trend: 30.25,
      avg1: 45.75,
      avg7: 38.56,
      avg30: 40.5,
      low: 7.5,
      currency: "EUR",
      updatedAt: "2026-12-24T14:33:53.418Z",
      url: null,
      holo:
        holoAvg7 == null
          ? null
          : { trend: 1197.26, avg1: 850, avg7: holoAvg7, avg30: 699.17, low: 15 },
    },
    graded: [],
    trends: [],
  };
}

test("Cardmarket averages follow the finish: reverse holo reads the -holo figures", () => {
  const quote = quoteWithCardmarket();
  const byKey = (key: string) => quote.variants.find((entry) => entry.key === key) ?? null;
  // Reverse holo is the -holo price (€795.70), not the plain one.
  assert.equal(saleAverages(quote, byKey("reverseHolofoil"))?.avg7, 795.7);
  assert.equal(saleAverages(quote, byKey("reverseHolofoil"))?.trend, 1197.26);
  // A plain holo printing and the normal printing read the plain fields.
  assert.equal(saleAverages(quote, byKey("holofoil"))?.avg7, 38.56);
  assert.equal(saleAverages(quote, byKey("normal"))?.avg7, 38.56);
  assert.equal(saleAverages(quote, null)?.avg7, 38.56);
});

test("a reverse holo with no -holo data falls back to the plain averages", () => {
  const quote = quoteWithCardmarket(null);
  assert.equal(saleAverages(quote, quote.variants.find((entry) => entry.key === "reverseHolofoil") ?? null)?.avg7, 38.56);
});

test("no Cardmarket quote means no averages", () => {
  const quote = { ...quoteWithCardmarket(), cardmarket: null };
  assert.equal(saleAverages(quote, quote.variants[0] ?? null), null);
  assert.equal(saleAverages(null, null), null);
});

// Skyridge Umbreon (Dec 25): the card page header read "32/144 · Holo"
// and the Holo eBay lane pulled "Pokemon Umbreon Skyridge 32/144 PSA 9"
// listings. 32/144 is the NON-holo; the Holo is H30/144. H9 is Gengar,
// not Umbreon — the catalog (and the Pokémon TCG API) says so, and the
// helper must never resolve Umbreon Holo to H9.
test("printingOwner: a finish resolves to the catalog row that owns its number", () => {
  const row = (id: string, num: string, rarity: string) => ({ id, setId: "ecard3", name: "Umbreon", rarity, number: num });
  const flat = row("ecard3-32", "32", "Rare");
  const holo = row("ecard3-H30", "H30", "Rare Holo");
  const family = [flat, holo];
  assert.equal(printingOwner(flat, family, "holo").id, "ecard3-H30");
  assert.equal(printingOwner(flat, family, "normal").id, "ecard3-32");
  assert.equal(printingOwner(flat, family, "reverse").id, "ecard3-32");
  assert.equal(printingOwner(flat, family, null).id, "ecard3-32");
  // From the holo row's own page, the directions mirror.
  assert.equal(printingOwner(holo, family, "holo").id, "ecard3-H30");
  assert.equal(printingOwner(holo, family, "normal").id, "ecard3-32");
  assert.equal(printingOwner(holo, family, "reverse").id, "ecard3-H30");
  // No twin at all: the base row owns every finish.
  const solo = row("base1-4", "4", "Rare Holo");
  assert.equal(printingOwner(solo, [solo], "holo").id, "base1-4");
  assert.equal(printingOwner(solo, [solo], "normal").id, "base1-4");
});

test("printingOwner: H9 is Gengar, and Aquapolis Espeon Holo is H9's twin, not Umbreon's", () => {
  const gengarFlat = { id: "ecard3-10", setId: "ecard3", name: "Gengar", rarity: "Rare", number: "10" };
  const gengarHolo = { id: "ecard3-H9", setId: "ecard3", name: "Gengar", rarity: "Rare Holo", number: "H9" };
  assert.equal(printingOwner(gengarFlat, [gengarFlat, gengarHolo], "holo").id, "ecard3-H9");
  const espeonFlat = { id: "ecard2-11", setId: "ecard2", name: "Espeon", rarity: "Rare", number: "11" };
  const espeonHolo = { id: "ecard2-H9", setId: "ecard2", name: "Espeon", rarity: "Rare Holo", number: "H9" };
  assert.equal(printingOwner(espeonFlat, [espeonFlat, espeonHolo], "holo").id, "ecard2-H9");
  assert.equal(printingOwner(espeonHolo, [espeonFlat, espeonHolo], "normal").id, "ecard2-11");
});

test("printingOwner: Dragonite's holo is #9 and its non-holo is #43, reverse keeps the base row", () => {
  const row = (id: string, num: string, rarity: string) => ({ id, setId: "ecard1", name: "Dragonite", rarity, number: num });
  const holo = row("ecard1-9", "9", "Rare Holo");
  const flat = row("ecard1-43", "43", "Rare");
  assert.equal(printingOwner(flat, [flat, holo], "holo").id, "ecard1-9");
  assert.equal(printingOwner(holo, [holo, flat], "normal").id, "ecard1-43");
  assert.equal(printingOwner(flat, [flat, holo], "reverse").id, "ecard1-43");
  assert.equal(printingOwner(holo, [holo, flat], "reverse").id, "ecard1-9");
});

test("printingOwner: several twins pair in number order, and an ambiguous twin falls back to the base row", () => {
  const row = (id: string, num: string, rarity: string, setId = "ecard3", name = "Magcargo") => ({ id, setId, name, rarity, number: num });
  const flat17 = row("ecard3-17", "17", "Rare");
  const flat18 = row("ecard3-18", "18", "Rare");
  const holo16 = row("ecard3-H16", "H16", "Rare Holo");
  const holo17 = row("ecard3-H17", "H17", "Rare Holo");
  const family = [flat17, flat18, holo16, holo17];
  assert.equal(printingOwner(flat17, family, "holo").id, "ecard3-H16");
  assert.equal(printingOwner(flat18, family, "holo").id, "ecard3-H17");
  assert.equal(printingOwner(holo16, family, "normal").id, "ecard3-17");
  assert.equal(printingOwner(holo17, family, "normal").id, "ecard3-18");
  // Aquapolis Exeggutor's H10 has two plain prints (#12, #13): the
  // holo side is unique so it resolves, the non-holo side is ambiguous
  // so it stays on the base row instead of guessing.
  const ex = (id: string, num: string, rarity: string) => ({ id, setId: "ecard2", name: "Exeggutor", rarity, number: num });
  const ex12 = ex("ecard2-12", "12", "Rare");
  const ex13 = ex("ecard2-13", "13", "Rare");
  const exH10 = ex("ecard2-H10", "H10", "Rare Holo");
  const exFamily = [ex12, ex13, exH10];
  assert.equal(printingOwner(ex12, exFamily, "holo").id, "ecard2-H10");
  assert.equal(printingOwner(exH10, exFamily, "normal").id, "ecard2-H10");
  // A Rare Secret row with the same name is a different card, not the
  // non-holo twin: Skyridge Crobat's non-holo is #6, not #147.
  const cro = (id: string, num: string, rarity: string) => ({ id, setId: "ecard3", name: "Crobat", rarity, number: num });
  const cro6 = cro("ecard3-6", "6", "Rare");
  const cro147 = cro("ecard3-147", "147", "Rare Secret");
  const croH5 = cro("ecard3-H5", "H5", "Rare Holo");
  assert.equal(printingOwner(croH5, [cro6, cro147, croH5], "normal").id, "ecard3-6");
});
