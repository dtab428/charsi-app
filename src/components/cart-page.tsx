"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useCart } from "@/components/cart";
import { useCurrency } from "@/components/currency";
import { Button } from "@/components/ui/button";
import { estimateStripeProcessingCents, groupCartBySeller, validateCartItems, validatedSubtotalCents, validatedUnitPriceCents, type LiveCartListing, type ValidatedCartItem } from "@/lib/cart";
import { computeFee } from "@/lib/fees";
import type { PublicListing } from "@/lib/marketplace";

/**
 * Cart page (Dec 25): the cart is a localStorage snapshot, so this
 * page re-fetches every listing live before checkout — a listing may
 * have sold, been cancelled, or been repriced since it was added.
 * Stale lines show as unavailable with a remove action, never as
 * buyable. Checkout runs per seller (one Stripe Checkout Session
 * supports one destination): one button per seller group, each
 * charging that group's live prices. The buyer pays the subtotal —
 * no buyer-side markup; the 2% Charsi fee (seller pays) and Stripe's
 * ~2.9% + 30¢ estimate both come out of the seller's side.
 */

type LiveMap = Map<string, LiveCartListing>;

/** Stable empty map for the not-yet-fetched state — a fresh Map per render would re-run the validation memo every time. */
const EMPTY_LIVE: LiveMap = new Map();

export function CartPage() {
  const { items, remove, clear } = useCart();
  const { dual } = useCurrency();
  // The live facts arrive async: `fetched` carries the listing ids
  // its map was fetched for, so a cart that changed mid-fetch never
  // validates against the previous fetch's map. `live` is the fetched
  // map only when it matches the current cart — otherwise empty, and
  // the page shows the checking line instead of stale rows.
  const itemsKey = useMemo(() => items.map((entry) => entry.listingId).sort().join(","), [items]);
  const [fetched, setFetched] = useState<{ key: string; live: LiveMap } | null>(null);
  const [checkingOut, setCheckingOut] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<{ sellerId: string; message: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [checkoutResult, setCheckoutResult] = useState<string | null>(null);

  useEffect(() => {
    // The success/cancel landing reads the query, not a router hook —
    // no Suspense boundary needed for a search-param read. Deferred
    // past commit like the notification bell's mount load.
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      if (params.get("checkout") === "success") setCheckoutResult("success");
      else if (params.get("checkout") === "cancelled") setCheckoutResult("cancelled");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (items.length === 0) return;
    let cancelled = false;
    const ids = items.map((entry) => entry.listingId);
    Promise.all(
      ids.map(async (id) => {
        try {
          const response = await fetch(`/api/listings/${id}`, { cache: "no-store" });
          if (!response.ok) return null;
          const payload = (await response.json()) as { listing?: PublicListing };
          const listing = payload.listing;
          if (!listing) return null;
          return {
            id: listing.id,
            sellerId: listing.sellerId,
            sellerName: listing.sellerName,
            status: listing.status,
            priceCents: listing.priceCents,
          } satisfies LiveCartListing;
        } catch {
          return null;
        }
      }),
    )
      .then((rows) => {
        if (cancelled) return;
        const next: LiveMap = new Map();
        for (const row of rows) if (row) next.set(row.id, row);
        setFetched({ key: itemsKey, live: next });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [items, itemsKey]);

  const live: LiveMap = fetched?.key === itemsKey ? fetched.live : EMPTY_LIVE;
  const liveLoaded = items.length === 0 || fetched?.key === itemsKey;

  const validated = useMemo(() => validateCartItems(items, live), [items, live]);
  const buyable = useMemo(() => validated.filter((entry) => entry.available), [validated]);
  const stale = useMemo(() => validated.filter((entry) => !entry.available), [validated]);
  const groups = useMemo(() => groupCartBySeller(buyable), [buyable]);
  const buyableSubtotal = validatedSubtotalCents(buyable);

  async function checkoutGroup(sellerId: string, lines: ValidatedCartItem[]) {
    setCheckingOut(sellerId);
    setCheckoutError(null);
    const response = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ listingIds: lines.map((entry) => entry.listingId) }),
    });
    const payload = (await response.json().catch(() => ({}))) as { error?: string; url?: string };
    setCheckingOut(null);
    if (!response.ok || !payload.url) {
      setCheckoutError({ sellerId, message: payload.error ?? "Checkout couldn’t start." });
      return;
    }
    window.location.assign(payload.url);
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-6">
        {checkoutResult === "success" ? (
          <p className="text-sm text-[#f3ecdf]">Payment confirmed — your order is in Order History.</p>
        ) : checkoutResult === "cancelled" ? (
          <p className="text-sm text-[#f3ecdf]">Checkout was cancelled — nothing was charged, and your cart is still here.</p>
        ) : null}
        <h2 className="font-serif text-2xl text-[#f3ecdf]">Your cart is empty</h2>
        <p className="text-sm text-[#b3a694]">Add a card from any listing — the cart lives in this browser until you check out.</p>
        <Link href="/listings" className="text-[#ecd0ab] hover:underline">
          Browse listings →
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {checkoutResult === "success" ? (
        <p className="rounded-2xl border border-[#d4a574]/40 bg-[#d4a574]/10 p-4 text-sm text-[#f3ecdf]">
          Payment confirmed — your order is in <Link href="/account/orders" className="text-[#ecd0ab] hover:underline">Order History</Link>.
        </p>
      ) : checkoutResult === "cancelled" ? (
        <p className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 text-sm text-[#f3ecdf]">Checkout was cancelled — nothing was charged.</p>
      ) : null}
      {!liveLoaded ? <p className="text-sm text-[#b3a694]">Checking each listing is still for sale…</p> : null}

      {liveLoaded && groups.length > 1 ? (
        <p className="text-sm text-[#b3a694]">Items from different sellers check out separately — one payment per seller, so each seller gets paid directly.</p>
      ) : null}

      {liveLoaded
        ? groups.map((group) => {
        const sellerName = group.items[0]?.liveSellerName ?? group.sellerId;
        const subtotal = validatedSubtotalCents(group.items);
        const fee = computeFee({ finalCents: subtotal, buyerId: "", sellerId: group.sellerId });
        const stripeEstimate = estimateStripeProcessingCents(subtotal);
        const busy = checkingOut === group.sellerId;
        const error = checkoutError?.sellerId === group.sellerId ? checkoutError.message : null;
        return (
          <section key={group.sellerId} className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            <h2 className="mb-3 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
              From {sellerName} · {group.items.length} {group.items.length === 1 ? "item" : "items"}
            </h2>
            <ul className="flex flex-col gap-3">
              {group.items.map((entry) => (
                <li key={entry.listingId} className="flex items-start gap-3">
                  {entry.photo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={entry.photo} alt="" width={64} height={64} className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span aria-hidden className="h-16 w-16 shrink-0 rounded-lg bg-white/5" />
                  )}
                  <span className="min-w-0 flex-1">
                    <Link href={`/listings/${entry.listingId}`} className="block truncate text-sm font-medium text-[#f3ecdf] hover:underline">
                      {entry.title}
                    </Link>
                    <span className="block text-xs text-[#b3a694]">{entry.cardLabel}</span>
                    {entry.quantity > 1 ? <span className="block text-xs text-[#b3a694]">× {entry.quantity} copies</span> : null}
                    {entry.livePriceCents !== undefined ? (
                      <span className="block text-xs text-[#b3a694]">Price changed since you added it — now {dual(entry.livePriceCents / 100, "USD")}.</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-sm font-medium text-[#f3ecdf]">{dual((validatedUnitPriceCents(entry) * entry.quantity) / 100, "USD")}</span>
                    <button type="button" onClick={() => remove(entry.listingId)} className="mt-1 text-xs text-[#ecd0ab] hover:underline">
                      Remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-col gap-1 border-t border-white/10 pt-3 text-sm">
              <div className="flex justify-between text-[#f3ecdf]">
                <span>Subtotal</span>
                <span>{dual(subtotal / 100, "USD")}</span>
              </div>
              <div className="flex justify-between text-[#b3a694]">
                <span>Charsi fee — 2%, paid by the seller</span>
                <span>{dual(fee.feeCents / 100, "USD")}</span>
              </div>
              <div className="flex justify-between text-[#b3a694]">
                <span>Stripe processing — ~2.9% + 30¢, estimate</span>
                <span>{dual(stripeEstimate / 100, "USD")}</span>
              </div>
              <div className="flex justify-between text-[#b3a694]">
                <span>Seller receives (after the Charsi fee)</span>
                <span>{dual(fee.sellerReceivesCents / 100, "USD")}</span>
              </div>
              <div className="flex justify-between font-medium text-[#f3ecdf]">
                <span>You pay</span>
                <span>{dual(subtotal / 100, "USD")}</span>
              </div>
            </div>
            <div className="mt-4">
              <Button type="button" disabled={busy || !liveLoaded} onClick={() => void checkoutGroup(group.sellerId, group.items)}>
                {busy ? "Starting checkout…" : `Check out ${sellerName}’s items (${group.items.length})`}
              </Button>
              <p className="mt-2 text-xs leading-relaxed text-[#b3a694]">Test mode only: Stripe opens a test Checkout page and no real money moves. The order is recorded once payment confirms.</p>
              {error ? <p className="mt-2 text-sm text-[#e8a0a0]">{error}</p> : null}
            </div>
          </section>
        );
        })
        : null}

      {liveLoaded && stale.length > 0 ? (
        <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
          <h2 className="mb-3 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">No longer available</h2>
          <ul className="flex flex-col gap-3">
            {stale.map((entry) => (
              <li key={entry.listingId} className="flex items-start gap-3 opacity-70">
                {entry.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={entry.photo} alt="" width={64} height={64} className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                ) : (
                  <span aria-hidden className="h-16 w-16 shrink-0 rounded-lg bg-white/5" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-[#f3ecdf]">{entry.title}</span>
                  <span className="block text-xs text-[#b3a694]">{entry.reason}</span>
                </span>
                <button type="button" onClick={() => remove(entry.listingId)} className="shrink-0 text-xs text-[#ecd0ab] hover:underline">
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-[#b3a694]">
          {liveLoaded ? (
            buyable.length > 0 ? (
              <>
                Subtotal for {buyable.length} {buyable.length === 1 ? "item" : "items"}: <span className="text-[#f3ecdf]">{dual(buyableSubtotal / 100, "USD")}</span>
              </>
            ) : (
              "Nothing here can be checked out right now."
            )
          ) : (
            "Checking each listing…"
          )}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            if (!confirmClear) {
              setConfirmClear(true);
              return;
            }
            clear();
            setConfirmClear(false);
          }}
        >
          {confirmClear ? "Tap again to clear" : "Clear cart"}
        </Button>
      </div>
    </div>
  );
}
