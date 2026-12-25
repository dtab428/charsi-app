import type { Metadata } from "next";
import Link from "next/link";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { CancelListingButton } from "@/components/cancel-listing-button";
import { DatabaseSetupNotice } from "@/components/listings";
import { ListingThumb } from "@/components/listing-thumb";
import { DatabaseUnavailableError } from "@/lib/db";
import { finishOf, listingPrice, money } from "@/lib/format";
import { listBuyerOffers, listListings, listOpenOffersForListings } from "@/lib/marketplace-store";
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
    // Live listings only (Dec 25, 2026 — Dan): drafts and cancelled
    // listings live in Drafts, never here to pollute the active page.
    [listings, offers] = await Promise.all([listListings({ sellerId: userId, status: ["active", "reserved"], limit: 50 }), listBuyerOffers(userId)]);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  // Open-offer counts for the cancel modal's copy — one query for the
  // page's listings, skipped when the database isn't configured.
  const offerSummaries = listings ? await listOpenOffersForListings(listings.map((listing) => listing.id)) : new Map();

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My listings</h3>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : listings && listings.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {listings.map((listing) => (
              <li key={listing.id} className="flex items-center gap-3 text-sm">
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
                <span className="min-w-0 flex-1">
                  <Link href={`/listings/${listing.id}`} className="text-[#f3ecdf] hover:underline">
                    {listing.card?.name ?? listing.cardId} · {listing.printLabel}
                  </Link>{" "}
                  <span className="text-[#b3a694]">
                    {listingPrice(listing.priceCents)} · {listing.status}
                  </span>
                </span>
                {listing.status === "active" || listing.status === "reserved" ? (
                  <CancelListingButton
                    listingId={listing.id}
                    listingLabel={`${listing.card?.name ?? listing.cardId} · ${listing.printLabel}`}
                    openOfferCount={offerSummaries.get(listing.id)?.openCount ?? 0}
                    acceptedOfferCents={offerSummaries.get(listing.id)?.acceptedAmountCents ?? null}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#b3a694]">No listings yet. List a copy from your collection.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My offers</h3>
        {unconfigured ? (
          <p className="text-sm text-[#b3a694]">Offers live in the database, which isn’t configured yet.</p>
        ) : offers && offers.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {offers.map((offer) => (
              <li key={offer.id} className="text-sm">
                <Link href={`/listings/${offer.listingId}`} className="text-[#f3ecdf] hover:underline">
                  {money(offer.amountCents / 100, "USD")}
                </Link>{" "}
                <span className="text-[#b3a694]">· {offer.status}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#b3a694]">No offers yet.</p>
        )}
      </section>
    </div>
  );
}
