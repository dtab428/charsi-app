import type { Metadata } from "next";
import Link from "next/link";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { DatabaseSetupNotice } from "@/components/listings";
import { ListingThumb } from "@/components/listing-thumb";
import { DatabaseUnavailableError } from "@/lib/db";
import { finishOf, listingPrice } from "@/lib/format";
import { listListings } from "@/lib/marketplace-store";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Drafts · Charsi" };

/**
 * Drafts (Dec 25, 2026 — Dan): everything not live lives here, in one
 * bucket — unfinished drafts and cancelled listings alike. A cancelled
 * listing is never deleted; it parks here with its data intact, to
 * re-publish or delete for real. My Listings shows live listings only.
 */
export default async function DraftsPage() {
  const user = await currentUser();
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Drafts</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Listings you haven’t published yet — and ones you cancelled. Re-publish them, or delete them for real.</p>
        </div>
        <AccountTabs current="drafts" />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your drafts.</p>
            <SignInButton />
          </div>
        ) : (
          <DraftsBody userId={user.id} />
        )}
      </main>
    </div>
  );
}

async function DraftsBody({ userId }: { userId: string }) {
  let listings = null as Awaited<ReturnType<typeof listListings>> | null;
  let unconfigured = false;
  try {
    listings = await listListings({ sellerId: userId, status: "draft", limit: 50 });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My drafts</h3>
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
                    {listingPrice(listing.priceCents)} · draft — review to publish
                  </span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#b3a694]">No drafts. Cancelled listings land here too, so nothing is ever lost by one tap.</p>
        )}
      </section>
    </div>
  );
}
