"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { MarketValueNote, useMarketValues } from "@/components/market-value-note";
import { CharsiListingsSkeleton } from "@/components/skeletons";
import { FreshFirstList } from "@/components/listing-freshness";
import { listingPrice } from "@/lib/format";
import { CTA_LINK_CLASS } from "@/lib/cta-link";
import { rankDeals } from "@/lib/market-value";
import { sellerHref } from "@/lib/seller-profile";
import { marketValueKeyForListing } from "@/components/listings";
import type { PublicListing } from "@/lib/marketplace";

/**
 * "For sale on Charsi" on the card page. Quiet by design: when the database
 * is not configured, or nothing is listed for this card, it renders nothing
 * instead of a setup notice — the Marketplace page carries that message.
 *
 * Slice 18C (§34.7): the deal finder, in this surface — every live
 * listing shows its % of market value, and the rows rank best deal
 * first (lowest % of market), so a buyer sees at a glance whether a
 * listing is under, at, or over value. Priceless and estimate-less
 * rows keep their place at the end, unsorted.
 */
export function CharsiListings({ cardId, printSlug }: { cardId: string; printSlug: string | null }) {
  const [listings, setListings] = useState<PublicListing[] | null>(null);

  useEffect(() => {
    let live = true;
    const query = new URLSearchParams({ cardId, status: "active", limit: "6" });
    if (printSlug) query.set("printSlug", printSlug);
    fetch(`/api/listings?${query.toString()}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { listings?: PublicListing[] } | null) => {
        if (live) setListings(payload?.listings ?? []);
      })
      .catch(() => {
        if (live) setListings([]);
      });
    return () => {
      live = false;
    };
  }, [cardId, printSlug]);

  const valueKeys = useMemo(
    () => (listings ?? []).map((listing) => marketValueKeyForListing(listing)).filter((key): key is NonNullable<typeof key> => key !== null),
    [listings],
  );
  const marketValues = useMarketValues(valueKeys);

  const ranked = useMemo(() => {
    if (!listings) return null;
    return rankDeals(
      listings.map((listing) => {
        const key = marketValueKeyForListing(listing);
        const marketCents = key && marketValues ? (marketValues.get(`${key.printKey}::${key.scope}`) ?? null) : null;
        return { ...listing, marketCents };
      }),
    );
  }, [listings, marketValues]);

  if (ranked === null) return <CharsiListingsSkeleton />;
  if (ranked.length === 0) return null;
  return (
    <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">For sale on Charsi</h3>
      <ul className="flex flex-col gap-2">
        <FreshFirstList
          items={ranked}
          dateOf={(listing) => {
            const time = Date.parse(listing.createdAt);
            return Number.isFinite(time) ? time : null;
          }}
          renderItem={(listing) => (
          <li key={listing.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="flex min-w-0 flex-col">
              <Link href={`/listings/${listing.id}`} className="hover:underline">
                {listing.printLabel}
                {listing.kind === "graded" && listing.company && listing.grade ? ` · ${listing.company} ${listing.grade}` : ""}
                {listing.kind === "raw" && listing.wear ? ` · ${listing.wear}` : ""}
              </Link>
              <MarketValueNote priceCents={listing.priceCents} marketCents={listing.marketCents} />
            </span>
            <span className="flex items-baseline gap-3">
              <Link href={sellerHref(listing.sellerId)} className="text-xs text-[#ecd0ab] hover:underline">
                {listing.sellerName}
              </Link>
              <span className="font-serif text-lg text-[#f3ecdf]">{listingPrice(listing.priceCents)}</span>
            </span>
          </li>
          )}
        />
      </ul>
      <div className="mt-3">
        <Link href={`/listings?card=${encodeURIComponent(cardId)}`} className={CTA_LINK_CLASS}>
          See all listings for this card
        </Link>
      </div>
    </section>
  );
}
