"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ListingFavoriteButton } from "@/components/listing-favorite-button";
import { ListingThumb } from "@/components/listing-thumb";
import { useMe } from "@/components/account-menu";
import { useCurrency } from "@/components/currency";
import { MarketValueNote, marketValueKey, useMarketValues, type MarketValueKey } from "@/components/market-value-note";
import { finishOf, releaseYear } from "@/lib/format";
import { filterParams, listingsHref, PAGE_SIZES, type ListingFilters } from "@/lib/listing-filters";
import { sellerHref } from "@/lib/seller-profile";
import { formatTimeLeft, timeLeftMs } from "@/lib/auctions";
import { gradeScope } from "@/lib/grade-scope";
import { cardHref, printingName } from "@/lib/printing";
import { printKey } from "@/lib/prints";
import { fulfillmentForProductType, productTypeLabel } from "@/lib/product-types";
import { WEAR_LABEL, isWear } from "@/lib/wear";
import type { PublicListing } from "@/lib/marketplace";

/** The (print, grade scope) pair a card listing's % of market value is keyed on — exact card + grade only, never blended. Null for non-card listings. */
export function marketValueKeyForListing(listing: PublicListing): MarketValueKey | null {
  if (listing.productType !== "card") return null;
  const scope = gradeScope(listing.kind === "graded" && listing.company && listing.grade ? { company: listing.company, grade: listing.grade } : null);
  return { printKey: printKey(listing.cardId, listing.printSlug ?? "normal"), scope };
}

export function ListingCard({
  listing,
  marketValues,
  favorited = false,
  signedIn = false,
  viewerId = null,
}: {
  listing: PublicListing;
  marketValues?: Map<string, number | null> | null;
  /** Whether the viewer favorited this listing — from the grid's one batched fetch, never per-card. */
  favorited?: boolean;
  /** False for a signed-out viewer: the heart still shows, and tapping it signs them in at the point of use. */
  signedIn?: boolean;
  /** The viewer's id — the heart hides on your own listings (yours live in My Listings). */
  viewerId?: string | null;
}) {
  const { dual } = useCurrency();
  const card = listing.card;
  const finish = finishOf(listing.printSlug);
  // Slice 14 (§16.3): a non-card listing is named by its title and
  // badged by its product type; the fulfillment line says plainly how
  // it reaches the buyer. Cards keep the name / set / condition rows.
  const isNonCard = listing.productType !== "card";
  const title = isNonCard ? (listing.title ?? "Item") : (card?.name ?? listing.cardId);
  const condition =
    listing.kind === "graded" && listing.company && listing.grade
      ? `${listing.company} ${listing.grade}`
      : isWear(listing.wear)
        ? WEAR_LABEL[listing.wear]
        : "Raw";
  const isAuction = listing.listingType === "auction";
  // Auctions show the current bid (or the starting bid before the first
  // bid) — price_cents mirrors the starting bid, never an ask.
  const displayCents = isAuction ? (listing.currentBidCents ?? listing.startingBidCents ?? listing.priceCents) : listing.priceCents;
  // Slice 18C (§34.7): % of market value for this card+grade — the
  // note renders nothing when the estimate is hidden or missing.
  const valueKey = marketValueKeyForListing(listing);
  const marketCents = valueKey && marketValues ? (marketValues.get(marketValueKey(valueKey.printKey, valueKey.scope)) ?? null) : null;
  const auctionLine = !isAuction
    ? null
    : listing.status === "active"
      ? `${listing.currentBidCents !== null ? "Current bid" : "Starting bid"} · ends in ${formatTimeLeft(timeLeftMs(listing.endsAt))}`
      : listing.status === "reserved"
        ? "Auction ended — won, awaiting payment"
        : "Auction ended";
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1c1814]/80">
      <Link href={`/listings/${listing.id}`} className="block bg-[#2a241e]">
        <ListingThumb
          photos={listing.photos}
          company={listing.company}
          certNumber={listing.certNumber}
          catalogImage={listing.catalogImage || card?.large || card?.small || null}
          finish={finish}
          title={title}
          className="block"
          imgClassName="aspect-[5/7] w-full object-cover"
        />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col p-3 sm:p-4">
        <Link href={`/listings/${listing.id}`} className="truncate font-serif text-lg leading-tight hover:underline">
          {title}
        </Link>
        <p className="mt-0.5 text-xs text-[#b3a694]">
          {isNonCard
            ? fulfillmentForProductType(listing.productType).buyerLine
            : [card?.setName, card ? releaseYear(card.releaseDate) : "", card?.printedTotal ? `${card.number}/${card.printedTotal}` : card?.number, listing.printLabel]
                .filter(Boolean)
                .join(" · ")}
        </p>
        <p className="mt-2">
          <span className="inline-block rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-[#f3ecdf]">
            {isNonCard ? productTypeLabel(listing.productType) : condition}
          </span>
          {isAuction ? (
            <span className="ml-2 inline-block rounded-full border border-[#d4a574]/50 bg-[#d4a574]/10 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-[#ecd0ab]">Auction</span>
          ) : null}
          {listing.quantity > 1 ? <span className="ml-2 text-xs text-[#b3a694]">×{listing.quantity}</span> : null}
        </p>
        {/* Dual display (Dan, Dec 25): USD first, preferred-currency
            equivalent in parentheses — checkout always charges in USD,
            so the grid never converts the price away, it annotates it.
            A priceless listing stays "Best Offer". */}
        <p className="mt-2 font-serif text-xl text-[#f3ecdf] sm:text-2xl">{displayCents == null ? "Best Offer" : dual(displayCents / 100, "USD")}</p>
        <MarketValueNote priceCents={displayCents} marketCents={marketCents} />
        {!isAuction && displayCents === null ? <p className="mt-1 text-xs text-[#b3a694]">Awaiting price — ask the seller</p> : null}
        {auctionLine ? <p className="mt-1 text-xs text-[#b3a694]">{auctionLine}</p> : null}
        <div className="mt-auto flex items-end justify-between gap-2 pt-2">
          <p className="min-w-0 text-xs text-[#b3a694]">
            Sold by{" "}
            <Link href={sellerHref(listing.sellerId)} className="text-[#ecd0ab] hover:underline">
              {listing.sellerName}
            </Link>{" "}
            ·{" "}
            <Link href={`/listings/${listing.id}`} className="text-[#ecd0ab] hover:underline">
              View listing
            </Link>
          </p>
          {/*
            Dec 26, 2026 — wishlist category 3: the heart that
            favorites this exact listing. Hidden on your own
            listings; signed-out visitors still see it, and tapping
            it signs them in at the point of use.
          */}
          {viewerId !== listing.sellerId ? (
            <ListingFavoriteButton listingId={listing.id} initialFavorited={favorited} signedIn={signedIn} />
          ) : null}
        </div>
      </div>
    </li>
  );
}

export function ListingGrid({ listings }: { listings: PublicListing[] }) {
  // Slice 18C (§34.7): one batched comp-estimate fetch for the whole
  // page — the % of market value on every card row, from the same
  // numbers the listing page shows.
  const valueKeys = listings.map((listing) => marketValueKeyForListing(listing)).filter((key): key is MarketValueKey => key !== null);
  const marketValues = useMarketValues(valueKeys);
  // Dec 26, 2026 — wishlist category 3: one batched fetch of the
  // viewer's favorited listing ids for the whole grid, so every
  // card's heart renders in its true state without a fetch per
  // card. Signed out (or before the session resolves) reads as no
  // favorites — the hearts still show, and tapping one signs the
  // visitor in at the point of use. useMe returns the session
  // wrapper (Me: { configured, user }) — the signed-in user is
  // me.user, never me itself.
  const { me, known } = useMe();
  const [favoriteIds, setFavoriteIds] = useState<Set<string> | null>(null);
  useEffect(() => {
    // Signed out (or before the session resolves) fetches nothing:
    // the grid reads as no favorites below (effectiveFavoriteIds),
    // so no synchronous setState is needed here — the effect
    // calling setState directly is a cascading render
    // (react-hooks/set-state-in-effect). A stale set from before a
    // sign-out is ignored the same way, never shown.
    if (!known || !me?.user) return;
    let live = true;
    fetch("/api/listing-favorites")
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { favorites?: { listingId: string }[] } | null) => {
        if (live && payload) setFavoriteIds(new Set((payload.favorites ?? []).map((favorite) => favorite.listingId)));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [known, me]);
  // The ids the cards actually read: only the signed-in viewer's
  // own set, never a stale set from before a sign-out.
  const effectiveFavoriteIds = me?.user ? favoriteIds : null;
  return (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {listings.map((listing) => (
        <ListingCard
          key={listing.id}
          listing={listing}
          marketValues={marketValues}
          favorited={effectiveFavoriteIds?.has(listing.id) ?? false}
          signedIn={me?.user != null}
          viewerId={me?.user?.id ?? null}
        />
      ))}
    </ul>
  );
}

/** Page numbers with ellipsis: 1 … 4 5 6 … 12. */
function pageWindow(current: number, totalPages: number): (number | "…")[] {
  const wanted = new Set([1, totalPages, current - 1, current, current + 1]);
  const pages = [...wanted].filter((page) => page >= 1 && page <= totalPages).sort((a, b) => a - b);
  const out: (number | "…")[] = [];
  for (const page of pages) {
    if (out.length > 0 && typeof out[out.length - 1] === "number" && page - (out[out.length - 1] as number) > 1) out.push("…");
    out.push(page);
  }
  return out;
}

const PAGE_LINK = "rounded-lg border border-white/10 px-3 py-1.5 text-sm text-[#f3ecdf] hover:border-white/30";

/**
 * Prev/next + page numbers + page-size selector for the /listings browse
 * page. Plain links and a plain GET form, so filtered views stay shareable
 * URLs and everything works without JavaScript. Hidden when there is a
 * single page — there is nothing to page through.
 */
export function Pagination({
  total,
  page,
  pageSize,
  totalPages,
  filters,
}: {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  filters: ListingFilters;
}) {
  if (totalPages <= 1) return null;
  const activeFilters = filterParams(filters);
  return (
    <nav aria-label="Listings pages" className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex flex-wrap items-center gap-1.5">
        {page > 1 ? (
          <Link href={listingsHref(filters, page - 1, pageSize)} className={PAGE_LINK} aria-label="Previous page">
            ← Prev
          </Link>
        ) : (
          <span aria-hidden="true" className={`${PAGE_LINK} cursor-not-allowed opacity-40`}>
            ← Prev
          </span>
        )}
        {pageWindow(page, totalPages).map((entry, index) =>
          entry === "…" ? (
            <span key={`gap-${index}`} aria-hidden="true" className="px-1 text-sm text-[#b3a694]">
              …
            </span>
          ) : entry === page ? (
            <span key={entry} aria-current="page" className="rounded-lg border border-[#d4a574] bg-[#d4a574]/15 px-3 py-1.5 text-sm font-medium text-[#f3ecdf]">
              {entry}
            </span>
          ) : (
            <Link key={entry} href={listingsHref(filters, entry, pageSize)} className={PAGE_LINK} aria-label={`Page ${entry}`}>
              {entry}
            </Link>
          ),
        )}
        {page < totalPages ? (
          <Link href={listingsHref(filters, page + 1, pageSize)} className={PAGE_LINK} aria-label="Next page">
            Next →
          </Link>
        ) : (
          <span aria-hidden="true" className={`${PAGE_LINK} cursor-not-allowed opacity-40`}>
            Next →
          </span>
        )}
      </div>
      <form method="get" action="/listings" className="flex items-center gap-2 text-sm text-[#b3a694]">
        {Object.entries(activeFilters).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <label htmlFor="page-size">Per page</label>
        <select
          id="page-size"
          name="pageSize"
          defaultValue={String(pageSize)}
          className="rounded-lg border border-white/10 bg-[#1c1814] px-2 py-1.5 text-sm text-[#f3ecdf]"
        >
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
        <button type="submit" className="rounded-lg border border-white/10 px-3 py-1.5 text-sm text-[#f3ecdf] hover:border-white/30">
          Show
        </button>
        <span aria-hidden="true" className="text-xs">
          {total} listed
        </span>
      </form>
    </nav>
  );
}

/** Shown wherever listings would live until DATABASE_URL is provisioned. */
export function DatabaseSetupNotice() {
  return (
    <div className="rounded-2xl border border-dashed border-white/15 p-6">
      <p className="font-serif text-xl italic text-[#f3ecdf]">The marketplace needs a database first.</p>
      <p className="mt-2 text-sm leading-relaxed text-[#b3a694]">
        Listings live in Postgres, and this deployment does not have one yet. In Vercel, open the charsi-app project → Storage → install the Neon
        integration → create a database → connect it to charsi-app (Production and Preview). Then paste{" "}
        <code className="rounded bg-white/10 px-1 py-0.5 text-xs text-[#f3ecdf]">db/migrations/001_marketplace.sql</code> into the Neon SQL Editor, run
        it once, and redeploy. Collections and wishlists keep working meanwhile.
      </p>
    </div>
  );
}

export function cardLinkFor(listing: PublicListing): string {
  return listing.card ? cardHref(listing.card.id, listing.printSlug) : `/listings/${listing.id}`;
}

export function printNameFor(listing: PublicListing): string {
  return listing.printLabel || printingName(listing.printSlug);
}
