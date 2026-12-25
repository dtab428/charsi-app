import assert from "node:assert/strict";
import test from "node:test";
import {
  SEALED_GRADE_SCOPE,
  SEALED_PRINT_SLUG,
  buildSealedSoldQuery,
  findSealedProduct,
  getSealedCatalog,
  isSealedProductId,
  resolveSealedProductFromTitle,
  sealedDisplayName,
  sealedPrintKey,
  sealedSet,
  sealedToPublic,
  sealedTypeLabel,
} from "./sealed";

test("sealed catalog seeds 11 real products, every one on a catalog set", { timeout: 30_000 }, () => {
  const products = getSealedCatalog();
  assert.equal(products.length, 11);
  const ids = new Set(products.map((product) => product.id));
  assert.equal(ids.size, products.length);
  for (const product of products) {
    assert.equal(isSealedProductId(product.id), true);
    // The set must exist in the card catalog — a seed on a missing
    // set is a bug, not a product. Loading the full card catalog
    // (13k cards + Japanese shards) takes seconds on this box; the
    // assertion is the set check, not the load speed.
    const set = sealedSet(product);
    assert.notEqual(set.name, product.setId);
    assert.ok(set.name.length > 0);
    assert.ok(product.packs > 0);
  }
});

test("sealed catalog has no 36-pack box for special sets (151 / Prismatic never made one)", () => {
  const ids = getSealedCatalog().map((product) => product.id);
  assert.ok(!ids.includes("sealed-sv3pt5-booster-box"));
  assert.ok(!ids.includes("sealed-sv8pt5-booster-box"));
  assert.ok(ids.includes("sealed-sv3pt5-booster-bundle"));
  assert.ok(ids.includes("sealed-sv8pt5-booster-bundle"));
});

test("sealed catalog resolves ids and rejects card ids", () => {
  assert.equal(findSealedProduct("sealed-swsh7-booster-box")?.name, "Evolving Skies Booster Box");
  assert.equal(findSealedProduct("ex8-22"), null);
  assert.equal(findSealedProduct("not-a-sealed-id"), null);
  assert.equal(isSealedProductId("ex8-22"), false);
});

test("sealed products use one print and one scope, never raw", () => {
  assert.equal(SEALED_PRINT_SLUG, "sealed");
  assert.equal(SEALED_GRADE_SCOPE, "sealed");
  assert.notEqual(SEALED_GRADE_SCOPE, "raw");
  assert.equal(sealedPrintKey("sealed-swsh7-booster-box"), "sealed-swsh7-booster-box::sealed");
});

test("sealed catalog builds SoldComps queries with conservative minus terms", () => {
  const box = findSealedProduct("sealed-swsh7-booster-box")!;
  assert.equal(buildSealedSoldQuery(box), '"Evolving Skies Booster Box" sealed -single -loose -lot');
  // A box title legitimately says "36 packs", so "pack" is never a
  // minus term for a box.
  assert.ok(!buildSealedSoldQuery(box).includes("-pack"));
  const pack = findSealedProduct("sealed-base1-booster-pack")!;
  assert.equal(buildSealedSoldQuery(pack), '"Base Set Booster Pack" sealed -lot');
  // A loose pack is often "pulled from booster box", so "box" is
  // never a minus term for a pack.
  assert.ok(!buildSealedSoldQuery(pack).includes("-box"));
  const etb = findSealedProduct("sealed-sv8pt5-etb")!;
  assert.equal(buildSealedSoldQuery(etb), '"Prismatic Evolutions Elite Trainer Box" sealed -single -lot');
});

test("sealed catalog resolves a sealed product from a listing title — set AND type required", () => {
  assert.equal(resolveSealedProductFromTitle("Pokemon Evolving Skies Booster Box Factory Sealed 36 Packs")?.id, "sealed-swsh7-booster-box");
  assert.equal(resolveSealedProductFromTitle("Evolving Skies ETB sealed new")?.id, "sealed-swsh7-etb");
  assert.equal(resolveSealedProductFromTitle("151 Booster Bundle (6 Packs) Sealed New")?.id, "sealed-sv3pt5-booster-bundle");
  assert.equal(resolveSealedProductFromTitle("Prismatic Evolutions Booster Bundle Box - Factory Sealed")?.id, "sealed-sv8pt5-booster-bundle");
  // No set: not a match. No product type: not a match. A card title: not a match.
  assert.equal(resolveSealedProductFromTitle("Booster Box sealed"), null);
  assert.equal(resolveSealedProductFromTitle("Evolving Skies"), null);
  assert.equal(resolveSealedProductFromTitle("Evolving Skies Umbreon VMAX PSA 10"), null);
  assert.equal(resolveSealedProductFromTitle("Base Set Charizard 4/102 Holo PSA 9"), null);
});

test("sealed catalog adapts a sealed product to the wishlist view shape without inventing an image", () => {
  const product = findSealedProduct("sealed-base1-booster-box")!;
  const pub = sealedToPublic(product);
  assert.equal(pub.id, product.id);
  assert.equal(pub.name, "Base Set Booster Box");
  assert.equal(pub.setName, "Base");
  assert.equal(pub.small, "");
  assert.equal(pub.large, "");
  assert.equal(sealedDisplayName(product), "Base Set Booster Box");
  assert.equal(sealedTypeLabel(product.type), "Booster Box");
});
