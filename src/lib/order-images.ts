import { getCatalog } from "./catalog";
import type { Order } from "./orders";
import { normalize } from "./parse";

/**
 * The card art for an order row. Real orders carry the catalog image
 * (order-store resolves the listing's card id); orders without stored
 * art only have a name, so match the catalog by name and prefer the holo
 * print when the order names one. Returns null when nothing matches;
 * callers render the name tile instead of a broken image.
 */
export function orderImageUrl(order: Order): string | null {
  if (order.imageUrl?.trim()) return order.imageUrl;
  if (order.productType !== undefined && order.productType !== "card") return null;
  const want = normalize(order.cardName);
  if (!want) return null;
  const matches = getCatalog().cards.filter((card) => normalize(card.alias ?? card.name) === want);
  if (matches.length === 0) return null;
  // The catalog carries no separate reverse-holo images — reverse is a
  // print, not a rarity in this dataset — so a "Reverse holo" print
  // resolves to the same card's holo art, which is the same image.
  const print = normalize(order.printLabel ?? "");
  const pick = print.includes("holo")
    ? (matches.find((card) => /holo/i.test(card.rarity)) ?? matches[0])
    : matches[0];
  return pick?.small ?? null;
}
