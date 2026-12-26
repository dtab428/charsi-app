/**
 * Cart (Dec 25): client-side, localStorage-backed, same pattern as
 * CurrencyProvider (`charsi.cart` key, storage-event sync across
 * tabs). The cart stores a snapshot per listing — id, seller, title,
 * unit price, quantity, photo, card label — and the cart page
 * re-fetches each listing live before checkout (see
 * validateCartItems): a listing may have sold, been cancelled, or
 * been repriced since it was added, and the snapshot is never trusted
 * for the charge. The server re-reads the live price at checkout.
 *
 * Quantity is the listing's quantity: buying a fixed listing buys
 * all its copies at once (see checkoutAmountCents), so the cart
 * carries the same number and the subtotal matches what checkout
 * charges. There are no quantity controls in v1 — cards are unique.
 */

/** One line in the cart: a fixed-price listing, snapshotted at add time. */
export type CartItem = {
  listingId: string;
  sellerId: string;
  title: string;
  /** Unit price in cents (USD) at add time — the live price wins at checkout. */
  priceCents: number;
  /** Copies the listing sells at once (usually 1). */
  quantity: number;
  photo: string;
  cardLabel: string;
};

export const CART_STORAGE_KEY = "charsi.cart";

/** The most items a cart holds — a sanity cap, not a product limit. */
export const MAX_CART_ITEMS = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asCartItem(value: unknown): CartItem | null {
  if (!isRecord(value)) return null;
  if (typeof value.listingId !== "string" || !value.listingId) return null;
  if (typeof value.sellerId !== "string" || !value.sellerId) return null;
  if (typeof value.title !== "string" || !value.title) return null;
  if (typeof value.priceCents !== "number" || !Number.isFinite(value.priceCents) || value.priceCents < 0) return null;
  const quantity = typeof value.quantity === "number" && Number.isFinite(value.quantity) && value.quantity >= 1 ? Math.floor(value.quantity) : 1;
  return {
    listingId: value.listingId,
    sellerId: value.sellerId,
    title: value.title,
    priceCents: Math.floor(value.priceCents),
    quantity,
    photo: typeof value.photo === "string" ? value.photo : "",
    cardLabel: typeof value.cardLabel === "string" ? value.cardLabel : value.title,
  };
}

/**
 * Pure: parse stored cart JSON. Anything malformed, wrong-shaped, or
 * over the cap reads as an empty cart (or the valid prefix) — a bad
 * localStorage value never breaks the header.
 */
export function parseCart(raw: unknown): CartItem[] {
  if (typeof raw !== "string" || !raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const items: CartItem[] = [];
  for (const entry of parsed) {
    const item = asCartItem(entry);
    if (!item) continue;
    // A listing appears once — a stale duplicate entry collapses.
    if (items.some((existing) => existing.listingId === item.listingId)) continue;
    items.push(item);
    if (items.length >= MAX_CART_ITEMS) break;
  }
  return items;
}

export function serializeCart(items: CartItem[]): string {
  return JSON.stringify(items);
}

/** Pure: add a listing. Already there → unchanged, added false (no duplicates). */
export function addCartItem(items: CartItem[], item: CartItem): { items: CartItem[]; added: boolean } {
  if (items.some((existing) => existing.listingId === item.listingId)) return { items, added: false };
  if (items.length >= MAX_CART_ITEMS) return { items, added: false };
  return { items: [...items, item], added: true };
}

/** Pure: remove one listing. */
export function removeCartItem(items: CartItem[], listingId: string): CartItem[] {
  return items.filter((item) => item.listingId !== listingId);
}

/** Pure: the cart subtotal in cents — unit price × quantity per line. */
export function cartSubtotalCents(items: CartItem[]): number {
  return items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
}

/** Pure: one seller's lines, for the per-seller checkout button. subtotalCents is snapshot prices — callers holding validated lines use validatedSubtotalCents instead, which reads live prices. */
export type CartSellerGroup<T extends CartItem = CartItem> = { sellerId: string; items: T[]; subtotalCents: number };

export function groupCartBySeller<T extends CartItem>(items: T[]): CartSellerGroup<T>[] {
  const groups: CartSellerGroup<T>[] = [];
  for (const item of items) {
    const group = groups.find((entry) => entry.sellerId === item.sellerId);
    if (group) {
      group.items.push(item);
      group.subtotalCents += item.priceCents * item.quantity;
    } else {
      groups.push({ sellerId: item.sellerId, items: [item], subtotalCents: item.priceCents * item.quantity });
    }
  }
  return groups;
}

/**
 * Pure: Stripe's processing cut on a destination charge, as an
 * ESTIMATE for display only (~2.9% + 30¢ per Checkout Session).
 * Charsi never charges it and never computes it into what the buyer
 * pays — the buyer pays the subtotal, and the 2% Charsi fee + Stripe's
 * cut both come out of the seller's side (see fees.ts). One estimate
 * per session, not per line item: a multi-item checkout is one
 * session, so one 30¢.
 */
export function estimateStripeProcessingCents(subtotalCents: number): number {
  if (!Number.isFinite(subtotalCents) || subtotalCents <= 0) return 0;
  return Math.round(subtotalCents * 0.029) + 30;
}

/** The live facts the cart page re-fetches per listing before checkout. */
export type LiveCartListing = {
  id: string;
  sellerId: string;
  sellerName: string;
  status: string;
  /** Null when the listing has no price (Best Offer). */
  priceCents: number | null;
};

export type ValidatedCartItem = CartItem & {
  available: boolean;
  /** Why it can't be bought, when it can't. */
  reason?: string;
  /** The live unit price, when it differs from the snapshot. */
  livePriceCents?: number;
  /** The live seller name, for the per-seller checkout button. */
  liveSellerName?: string;
};

/**
 * Pure: check each cart line against the live listing. A line is
 * buyable only when the listing is live, priced, still the same
 * seller's, and active. A repriced line stays buyable at the LIVE
 * price — the snapshot is display only, and checkout charges the
 * live price. Stale lines are never buyable; the cart page shows
 * them with a remove action.
 */
export function validateCartItems(items: CartItem[], liveById: Map<string, LiveCartListing>): ValidatedCartItem[] {
  return items.map((item) => {
    const live = liveById.get(item.listingId);
    if (!live) return { ...item, available: false, reason: "This listing is no longer available." };
    if (live.sellerId !== item.sellerId) return { ...item, available: false, reason: "This listing changed hands — remove it and add it again." };
    if (live.status !== "active") return { ...item, available: false, reason: "This listing isn’t for sale right now." };
    if (live.priceCents === null) return { ...item, available: false, reason: "This listing has no price yet." };
    if (live.priceCents !== item.priceCents) {
      return { ...item, available: true, livePriceCents: live.priceCents, liveSellerName: live.sellerName };
    }
    return { ...item, available: true, liveSellerName: live.sellerName };
  });
}

/** Pure: the live unit price of a validated line — what checkout will charge. */
export function validatedUnitPriceCents(item: ValidatedCartItem): number {
  return item.livePriceCents ?? item.priceCents;
}

/** Pure: the subtotal of the buyable lines, at live prices. */
export function validatedSubtotalCents(items: ValidatedCartItem[]): number {
  return items.filter((item) => item.available).reduce((sum, item) => sum + validatedUnitPriceCents(item) * item.quantity, 0);
}
