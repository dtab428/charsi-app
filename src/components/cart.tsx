"use client";

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { addCartItem, CART_STORAGE_KEY, cartSubtotalCents, parseCart, removeCartItem, serializeCart, type CartItem } from "@/lib/cart";

const EMPTY_CART: CartItem[] = [];

type CartValue = {
  items: CartItem[];
  /** Number of lines in the cart (one per listing). */
  count: number;
  subtotalCents: number;
  /** Add a listing; returns false when it was already there. */
  add: (item: CartItem) => boolean;
  remove: (listingId: string) => void;
  clear: () => void;
};

const CartContext = createContext<CartValue | null>(null);

const cartListeners = new Set<() => void>();

// useSyncExternalStore needs a stable snapshot: the same array
// reference until the stored value actually changes. parseCart builds
// a fresh array every call, so cache by the raw string — a new array
// only when the raw value moved.
let cachedRaw: string | null | undefined = undefined;
let cachedItems: CartItem[] = EMPTY_CART;

function readCart(): CartItem[] {
  if (typeof window === "undefined") return EMPTY_CART;
  const raw = localStorage.getItem(CART_STORAGE_KEY);
  if (raw === cachedRaw) return cachedItems;
  cachedRaw = raw;
  cachedItems = parseCart(raw);
  return cachedItems;
}

function subscribeCart(listener: () => void) {
  cartListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === CART_STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    cartListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function writeCart(items: CartItem[]) {
  const raw = serializeCart(items);
  cachedRaw = raw;
  cachedItems = items;
  localStorage.setItem(CART_STORAGE_KEY, raw);
  cartListeners.forEach((listener) => listener());
}

export function CartProvider({ children }: { children: ReactNode }) {
  const items = useSyncExternalStore(subscribeCart, readCart, () => EMPTY_CART);
  const add = useCallback((item: CartItem) => {
    const current = readCart();
    const next = addCartItem(current, item);
    if (!next.added) return false;
    writeCart(next.items);
    return true;
  }, []);
  const remove = useCallback((listingId: string) => {
    writeCart(removeCartItem(readCart(), listingId));
  }, []);
  const clear = useCallback(() => {
    writeCart([]);
  }, []);
  const value = useMemo(
    () => ({ items, count: items.length, subtotalCents: cartSubtotalCents(items), add, remove, clear }),
    [items, add, remove, clear],
  );
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartValue {
  const value = useContext(CartContext);
  if (value) return value;
  // No provider — an isolated render, e.g. a test harness rendering
  // the header alone, where only the currency provider is wrapped.
  // The cart's source of truth is localStorage, so it still reads and
  // writes directly; it just doesn't re-render on changes without the
  // provider's subscription. In the app the provider is always
  // mounted in the root layout, so this only ever fires outside it.
  const items = readCart();
  return {
    items,
    count: items.length,
    subtotalCents: cartSubtotalCents(items),
    add: (item: CartItem) => {
      const next = addCartItem(readCart(), item);
      if (!next.added) return false;
      writeCart(next.items);
      return true;
    },
    remove: (listingId: string) => writeCart(removeCartItem(readCart(), listingId)),
    clear: () => writeCart([]),
  };
}
