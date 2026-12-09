import assert from "node:assert/strict";
import { test } from "node:test";
import { toPublic, type IndexedCatalog } from "./catalog";
import { limitlessJaImageUrl } from "./ja-images";
import type { CatalogCard, CatalogSet } from "./types";

const CDN = "https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpc";

test("builds the Limitless URL for a BW-era card, number unpadded", () => {
  assert.equal(
    limitlessJaImageUrl({ setCode: "SM2K", number: "001", releaseDate: "2017-09-15" }),
    `${CDN}/SM2K/SM2K_1_R_JP_LG.png`,
  );
});

test("builds the Limitless URL for the verified M6a Umbreon", () => {
  assert.equal(
    limitlessJaImageUrl({ setCode: "M6a", number: "077", releaseDate: "2025-01-24" }),
    `${CDN}/M6a/M6a_77_R_JP_LG.png`,
  );
});

test("no fallback before Black & White, even with a plain number", () => {
  assert.equal(limitlessJaImageUrl({ setCode: "VS1", number: "091", releaseDate: "2001-07-19" }), null);
  assert.equal(limitlessJaImageUrl({ setCode: "PCG7", number: "022", releaseDate: "2006-01-27" }), null);
});

test("no fallback for the CoroCoro promo set (1997)", () => {
  assert.equal(limitlessJaImageUrl({ setCode: "CORO", number: "151", releaseDate: "1997-01-15" }), null);
});

test("no fallback without a release date or with a non-numeric number", () => {
  assert.equal(limitlessJaImageUrl({ setCode: "SM2K", number: "001", releaseDate: "" }), null);
  assert.equal(limitlessJaImageUrl({ setCode: "SM2K", number: "001a", releaseDate: "2017-09-15" }), null);
  assert.equal(limitlessJaImageUrl({ setCode: "SM2K", number: "TG1", releaseDate: "2017-09-15" }), null);
});

test("no fallback for a malformed set code", () => {
  assert.equal(limitlessJaImageUrl({ setCode: "SM-2K", number: "001", releaseDate: "2017-09-15" }), null);
  assert.equal(limitlessJaImageUrl({ setCode: "", number: "001", releaseDate: "2017-09-15" }), null);
});

// The language gate lives in toPublic (catalog.ts): only ja cards get the
// fallback. These tests pin that wiring with a minimal catalog.
function set(id: string, code: string, released: string): CatalogSet {
  return { id, name: id, series: "", code, printed: 1, total: 1, released, symbol: "", lang: "ja" };
}

function card(partial: Partial<CatalogCard> & { id: string; set: string }): CatalogCard {
  return {
    name: "Test",
    super: "Pokémon",
    subs: ["Basic"],
    hp: "60",
    types: ["Colorless"],
    num: "001",
    rarity: "Common",
    artist: "",
    dex: null,
    reg: "",
    small: "",
    large: "",
    attacks: [],
    standard: "",
    expanded: "",
    ...partial,
  };
}

const catalog: IndexedCatalog = {
  cards: [],
  sets: new Map([
    ["ja-SM2K", set("ja-SM2K", "SM2K", "2017-09-15")],
    ["ja-VS1", set("ja-VS1", "VS1", "2001-07-19")],
    ["ja-S9", set("ja-S9", "S9", "2022-01-14")],
  ]),
  aliases: [],
  tokenIndex: new Map(),
  dictionary: new Map(),
  setIndex: new Map(),
};

test("toPublic fills the Limitless fallback for an imageless BW+ ja card", () => {
  const pub = toPublic(catalog, card({ id: "ja-SM2K-001", set: "ja-SM2K", num: "001", lang: "ja" }));
  assert.equal(pub.small, `${CDN}/SM2K/SM2K_1_R_JP_LG.png`);
  assert.equal(pub.large, `${CDN}/SM2K/SM2K_1_R_JP_LG.png`);
});

test("toPublic leaves a pre-BW ja card imageless (name tile)", () => {
  const pub = toPublic(catalog, card({ id: "ja-VS1-091", set: "ja-VS1", num: "091", lang: "ja" }));
  assert.equal(pub.small, "");
  assert.equal(pub.large, "");
});

test("toPublic keeps a TCGdex image when one exists", () => {
  const pub = toPublic(
    catalog,
    card({ id: "ja-S9-001", set: "ja-S9", num: "001", lang: "ja", small: "https://assets.tcgdex.net/ja/S9/001/low.png", large: "https://assets.tcgdex.net/ja/S9/001/high.png" }),
  );
  assert.equal(pub.small, "https://assets.tcgdex.net/ja/S9/001/low.png");
  assert.equal(pub.large, "https://assets.tcgdex.net/ja/S9/001/high.png");
});

test("toPublic prefers a per-card release date over the set's", () => {
  // The CoroCoro set spans 1997 (glossy Mew) to 2001 (Shining Mew); the
  // Shining Mew row carries its own 2001-04-15 date.
  const pub = toPublic(
    catalog,
    card({ id: "ja-corocoro-shining-151", set: "ja-VS1", num: "151", lang: "ja", released: "2001-04-15" }),
  );
  assert.equal(pub.releaseDate, "2001-04-15");
  const plain = toPublic(catalog, card({ id: "ja-VS1-091", set: "ja-VS1", num: "091", lang: "ja" }));
  assert.equal(plain.releaseDate, "2001-07-19");
});

test("toPublic keeps a self-hosted relative image path as-is", () => {
  // Scans self-hosted under public/images/ja/ (no Bulbapedia hotlink).
  const pub = toPublic(
    catalog,
    card({ id: "ja-corocoro-shining-151", set: "ja-VS1", num: "151", lang: "ja", small: "/images/ja/shining-mew-corocoro.jpg", large: "/images/ja/shining-mew-corocoro.jpg" }),
  );
  assert.equal(pub.small, "/images/ja/shining-mew-corocoro.jpg");
  assert.equal(pub.large, "/images/ja/shining-mew-corocoro.jpg");
});
