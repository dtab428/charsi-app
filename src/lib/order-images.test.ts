import assert from "node:assert/strict";
import { test } from "node:test";
import { getCatalog } from "./catalog";
import { orderImageUrl } from "./order-images";
import type { Order } from "./orders";
import { SEED_ORDERS } from "./seed-orders";

function demo(id: string): Order {
  const order = SEED_ORDERS.find((entry) => entry.id === id);
  assert.ok(order, `demo order ${id} exists`);
  return order;
}

test("every demo order resolves to catalog card art", () => {
  for (const order of SEED_ORDERS) {
    const url = orderImageUrl(order);
    assert.ok(url, `${order.id} (${order.cardName}) resolves to an image`);
    assert.match(url, /^https:\/\//, `${order.id} image is an https URL`);
  }
});

test("a reverse holo print resolves to the same card's holo art", () => {
  // The catalog carries no separate reverse-holo images (reverse is a
  // print, not a rarity here), so the reverse holo Gengar ex shows the
  // holo art of the same card — still the right card, never a wrong one.
  const url = orderImageUrl(demo("demo-1004"));
  assert.ok(url);
  const card = getCatalog().cards.find((entry) => entry.small === url);
  assert.ok(card, "resolved image belongs to a catalog card");
  assert.equal(card.name, "Gengar ex");
  assert.match(card.rarity, /holo/i);
});

test("holo print does not resolve to a reverse holo print", () => {
  const url = orderImageUrl(demo("demo-1001"));
  assert.ok(url);
  const card = getCatalog().cards.find((entry) => entry.small === url);
  assert.ok(card, "resolved image belongs to a catalog card");
  assert.equal(card.name, "Charizard ex");
  assert.match(card.rarity, /holo/i);
  assert.doesNotMatch(card.rarity, /reverse/i);
});

test("an explicit imageUrl wins over the name lookup", () => {
  const order: Order = { ...demo("demo-1001"), imageUrl: "https://example.com/custom.png" };
  assert.equal(orderImageUrl(order), "https://example.com/custom.png");
});

test("an unknown card name resolves to no image, never a guess", () => {
  const order: Order = { ...demo("demo-1001"), cardName: "Not A Real Card", printLabel: "Holo" };
  assert.equal(orderImageUrl(order), null);
});
