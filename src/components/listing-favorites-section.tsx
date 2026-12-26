"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ListingFavoriteButton } from "./listing-favorite-button";
import {
  ListRow,
  ListRowAside,
  ListRowBody,
  ListRowMeta,
  ListRowMetaText,
  ListRowPrice,
  ListRows,
  ListRowTile,
  ListRowTitle,
  StatusPill,
} from "./list-row";
import { listingPrice } from "@/lib/format";
import type { ListingFavorite } from "@/lib/listing-favorites-store";

/**
 * The Charsi-listing third of the Watching home (/wishlist): every
 * exact listing on Charsi the user favorited with the heart. Card
 * watches live below in the wishlist tiles; wild listing watches
 * (eBay etc.) live in the section above this one. A favorited
 * listing stays here with its status — active, sold, removed —
 * until the user unfavorites it, so a sale or removal is visible
 * instead of the row vanishing silently.
 *
 * Signed out: nothing renders — the wishlist's sign-in box below
 * is the call to action. A failed load says so with a working
 * retry, never a bare spinner or a silent empty list.
 */
export function ListingFavoritesSection() {
  const [favorites, setFavorites] = useState<ListingFavorite[] | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // The fetch, as a plain (non-async) function whose setStates all
  // live in .then/.catch callbacks: the mount effect calls load(),
  // and an async function called from an effect still trips
  // react-hooks/set-state-in-effect even when its setStates sit
  // after an await — the rule only trusts callbacks as async
  // boundaries. The cancelled flag is the unmount guard; the
  // effect returns load()'s cleanup.
  const load = useCallback(() => {
    let cancelled = false;
    fetch("/api/listing-favorites")
      .then((response) => {
        if (cancelled) return null;
        if (response.status === 401) {
          // Signed out — the wishlist below shows the sign-in box;
          // this section stays out of the way entirely.
          setSignedOut(true);
          setFavorites([]);
          return null;
        }
        if (!response.ok) throw new Error("load");
        return response.json() as Promise<{ favorites?: ListingFavorite[] }>;
      })
      .then((payload) => {
        if (cancelled || !payload) return;
        setFavorites(payload.favorites ?? []);
        // A retry that lands clears the error.
        setLoadError(null);
      })
      .catch(() => {
        if (!cancelled) setLoadError("Your favorited listings didn't load.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => load(), [load]);

  // Signed out: nothing to show — the wishlist's sign-in box is the call to action.
  if (signedOut) return null;

  const active = (favorites ?? []).filter((favorite) => favorite.status === "active");
  const settled = (favorites ?? []).filter((favorite) => favorite.status !== "active");

  return (
    <section aria-label="Charsi listings you favorited" className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="font-serif text-2xl leading-none tracking-tight">Listings I favorited on Charsi</h2>
        {favorites !== null ? (
          <span className="text-sm text-[#b3a694]">
            {active.length} active{settled.length > 0 ? ` · ${settled.length} sold or removed` : ""}
          </span>
        ) : null}
      </div>
      <p className="mt-2 text-sm text-[#b3a694]">One exact listing each — a price change, a sale, or a removal pings you here. Your card watches below never end.</p>

      {loadError ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-white/15 px-3 py-2 text-sm text-[#b3a694]" role="alert">
          <span className="min-w-0 flex-1">{loadError}</span>
          <button type="button" onClick={() => void load()} className="inline-flex h-11 items-center rounded-full border border-white/15 px-4 text-sm text-[#f3ecdf] hover:bg-white/5">
            Retry
          </button>
        </div>
      ) : favorites === null ? (
        <p className="mt-4 text-sm text-[#b3a694]">Loading your favorited listings…</p>
      ) : favorites.length === 0 ? (
        <p className="mt-4 text-sm text-[#b3a694]">Nothing yet — open a listing on Charsi and tap the heart to keep it here.</p>
      ) : (
        <ListRows>
          {favorites.map((favorite) => (
            <ListRow key={favorite.listingId}>
              {favorite.thumbnailUrl ? (
                <img src={favorite.thumbnailUrl} alt="" className="h-11 w-11 shrink-0 rounded-lg border border-white/10 object-cover" loading="lazy" />
              ) : (
                <ListRowTile label="Charsi" />
              )}
              <ListRowBody>
                <ListRowTitle>
                  <Link href={`/listings/${favorite.listingId}`} className="hover:underline">
                    {favorite.title}
                  </Link>
                </ListRowTitle>
                <ListRowMeta>
                  <StatusPill label={favorite.status === "active" ? "active" : favorite.status === "sold" ? "sold" : "removed"} tone={favorite.status === "active" ? "gold" : "muted"} />
                  <ListRowMetaText>Sold by {favorite.sellerName}</ListRowMetaText>
                  <ListRowMetaText>
                    <Link href={`/listings/${favorite.listingId}`} className="underline underline-offset-2">
                      View on Charsi
                    </Link>
                  </ListRowMetaText>
                </ListRowMeta>
              </ListRowBody>
              <ListRowAside>
                <ListRowPrice>{listingPrice(favorite.priceCents)}</ListRowPrice>
                <ListingFavoriteButton
                  listingId={favorite.listingId}
                  initialFavorited
                  signedIn
                  onChange={(next) => {
                    if (!next) {
                      setFavorites((current) => (current ?? []).filter((candidate) => candidate.listingId !== favorite.listingId));
                      toast.success(`Removed “${favorite.title}” from your favorites.`);
                    }
                  }}
                />
              </ListRowAside>
            </ListRow>
          ))}
        </ListRows>
      )}
    </section>
  );
}
