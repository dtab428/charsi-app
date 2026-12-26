import assert from "node:assert/strict";
import { test } from "node:test";
import { getCatalog } from "./catalog";
import { orderImageUrl } from "./order-images";
import type { Order } from "./orders";

function orderFor(cardName: string, printLabel: string): Order {
  return {
    id: "test-order",
    date: "2026-12-20",
    cardName,
    printLabel,
    condition: "PSA 9",
    priceCents: 425000,
    status: "delivered",
    role: "sold",
    buyer: "cardhunter92",
    seller: "you",
    breakdown: { itemCents: 425000, shippingCents: null, feesCents: 8500, taxCents: null, totalCents: 425000 },
    shipping: { carrier: "USPS", trackingNumber: "9400111202555012345678", address: "48 Maple Ave, Columbus, OH 43215" },
    paymentMethod: "Visa ••4242",
  };
}

test("a holo order resolves to catalog card art", () => {
  const order = orderFor("Charizard ex", "Holo");
  const url = orderImageUrl(order);
  assert.ok(url, "Charizard ex resolves to an image");
  assert.match(url, /^https:\/\//, "image is an https URL");
});

test("a reverse holo print resolves to the same card's holo art", () => {
  // The catalog carries no separate reverse-holo images (reverse is a
  // print, not a rarity here), so the reverse holo Gengar ex shows the
  // holo art of the same card — still the right card, never a wrong one.
  const url = orderImageUrl(orderFor("Gengar ex", "Reverse holo"));
  assert.ok(url);
  const card = getCatalog().cards.find((entry) => entry.small === url);
  assert.ok(card, "resolved image belongs to a catalog card");
  assert.equal(card.name, "Gengar ex");
  assert.match(card.rarity, /holo/i);
});

test("holo print does not resolve to a reverse holo print", () => {
  const url = orderImageUrl(orderFor("Charizard ex", "Holo"));
  assert.ok(url);
  const card = getCatalog().cards.find((entry) => entry.small === url);
  assert.ok(card, "resolved image belongs to a catalog card");
  assert.equal(card.name, "Charizard ex");
  assert.match(card.rarity, /holo/i);
  assert.doesNotMatch(card.rarity, /reverse/i);
});

test("an explicit imageUrl wins over the name lookup", () => {
  const order: Order = { ...orderFor("Charizard ex", "Holo"), imageUrl: "https://example.com/custom.png" };
  assert.equal(orderImageUrl(order), "https://example.com/custom.png");
});

test("an unknown card name resolves to no image, never a guess", () => {
  const order: Order = { ...orderFor("Charizard ex", "Holo"), cardName: "Not A Real Card", printLabel: "Holo" };
  assert.equal(orderImageUrl(order), null);
});
