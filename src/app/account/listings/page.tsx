import type { Metadata } from "next";
import Link from "next/link";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { CancelListingButton } from "@/components/cancel-listing-button";
import { DatabaseSetupNotice } from "@/components/listings";
import { ListingThumb } from "@/components/listing-thumb";
import {
  LISTING_STATUS_TONES,
  ListRow,
  ListRowAside,
  ListRowBody,
  ListRowMeta,
  ListRowMetaText,
  ListRowPrice,
  ListRowTile,
  ListRowTitle,
  ListRows,
  OFFER_STATUS_TONES,
  StatusPill,
} from "@/components/list-row";
import { DatabaseUnavailableError } from "@/lib/db";
import { finishOf, listingPrice, money, relativeDateLabel } from "@/lib/format";
import type { PublicListing } from "@/lib/marketplace";
import { getListing, listBuyerOffers, listListings } from "@/lib/marketplace-store";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "My Listings · Charsi" };

/**
 * My Listings, split out of /account (spec §38.2). Your listings and the
 * offers buyers made on them — one tap from the header menu and the
 * Account sub-nav, instead of buried under settings.
 */
export default async function MyListingsPage() {
  const user = await currentUser();
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">My Listings</h1>
          <p className="mt-2 text-sm text-[#b3a694]">What you have listed, and the offers buyers made on it.</p>
        </div>
        <AccountTabs current="listings" />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your listings.</p>
            <SignInButton />
          </div>
        ) : (
          <MyListingsBody userId={user.id} />
        )}
      </main>
    </div>
  );
}

async function MyListingsBody({ userId }: { userId: string }) {
  let listings = null as Awaited<ReturnType<typeof listListings>> | null;
  let offers = null as Awaited<ReturnType<typeof listBuyerOffers>> | null;
  let unconfigured = false;
  try {
    [listings, offers] = await Promise.all([listListings({ sellerId: userId, status: "all", limit: 50 }), listBuyerOffers(userId)]);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }

  // An offer row needs the listing's card for its title and thumb, and
  // offers carry only a listing id — resolve them with the existing
  // getter (read-only, best-effort; a listing that is gone renders with
  // the Offer tile and a plain "Listing unavailable" title instead of a
  // thumb).
  const offerListings = new Map<string, PublicListing>();
  if (offers && offers.length > 0) {
    const ids = [...new Set(offers.map((offer) => offer.listingId))];
    const resolved = await Promise.all(ids.map((id) => getListing(id).catch(() => null)));
    resolved.forEach((listing, index) => {
      if (listing) offerListings.set(ids[index], listing);
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My listings</h3>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : listings && listings.length > 0 ? (
          <ListRows>
            {listings.map((listing) => (
              <ListRow key={listing.id}>
                <ListingThumb
                  photos={listing.photos}
                  company={listing.company}
                  certNumber={listing.certNumber}
                  catalogImage={listing.catalogImage || listing.card?.large || listing.card?.small || null}
                  finish={finishOf(listing.printSlug)}
                  title={listing.card?.name ?? listing.cardId}
                  className="w-16 shrink-0 sm:w-20"
                  imgClassName="aspect-[5/7] w-full rounded-lg object-cover"
                  linkCredit
                />
                <ListRowBody>
                  <ListRowTitle>
                    <Link href={`/listings/${listing.id}`} className="hover:underline">
                      {listing.card?.name ?? listing.cardId} · {listing.printLabel}
                    </Link>
                  </ListRowTitle>
                  <ListRowMeta>
                    <StatusPill label={listing.status} tone={LISTING_STATUS_TONES[listing.status]} />
                    {listing.status === "draft" ? <ListRowMetaText>review to publish</ListRowMetaText> : null}
                  </ListRowMeta>
                </ListRowBody>
                <ListRowAside>
                  <ListRowPrice>{listingPrice(listing.priceCents)}</ListRowPrice>
                  {listing.status === "active" || listing.status === "reserved" ? <CancelListingButton listingId={listing.id} /> : null}
                  {listing.status === "active" && listing.listingType === "fixed" && listing.productType === "card" ? (
                    <Link href={`/listings/${listing.id}?convert=1`} className="shrink-0 rounded-full border border-white/15 px-3 py-1.5 text-xs text-[#f3ecdf] hover:border-white/30">
                      Convert to auction
                    </Link>
                  ) : null}
                </ListRowAside>
              </ListRow>
            ))}
          </ListRows>
        ) : (
          <p className="text-sm text-[#b3a694]">No listings yet. List a copy from your collection.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My offers</h3>
        {unconfigured ? (
          <p className="text-sm text-[#b3a694]">Offers live in the database, which isn’t configured yet.</p>
        ) : offers && offers.length > 0 ? (
          <ListRows>
            {offers.map((offer) => {
              const listing = offerListings.get(offer.listingId);
              return (
                <ListRow key={offer.id}>
                  {listing ? (
                    <ListingThumb
                      photos={listing.photos}
                      company={listing.company}
                      certNumber={listing.certNumber}
                      catalogImage={listing.catalogImage || listing.card?.large || listing.card?.small || null}
                      finish={finishOf(listing.printSlug)}
                      title={listing.card?.name ?? listing.cardId}
                      className="w-16 shrink-0 sm:w-20"
                      imgClassName="aspect-[5/7] w-full rounded-lg object-cover"
                      linkCredit
                    />
                  ) : (
                    <ListRowTile label="Offer" />
                  )}
                  <ListRowBody>
                    <ListRowTitle>
                      <Link href={`/listings/${offer.listingId}`} className="hover:underline">
                        {listing ? `${listing.card?.name ?? listing.cardId} · ${listing.printLabel}` : "Listing unavailable"}
                      </Link>
                    </ListRowTitle>
                    <ListRowMeta>
                      <StatusPill label={offer.status} tone={OFFER_STATUS_TONES[offer.status]} />
                      <ListRowMetaText>{relativeDateLabel(offer.createdAt)}</ListRowMetaText>
                    </ListRowMeta>
                  </ListRowBody>
                  <ListRowAside>
                    <ListRowPrice>{money(offer.amountCents / 100, "USD")}</ListRowPrice>
                  </ListRowAside>
                </ListRow>
              );
            })}
          </ListRows>
        ) : (
          <p className="text-sm text-[#b3a694]">No offers yet.</p>
        )}
      </section>
    </div>
  );
}
