import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { ListingDetail } from "@/components/listing-detail";
import { getVerification, publicVerification } from "@/lib/ebay-verify";
import { getOpenGiveawayForListing } from "@/lib/giveaways";
import { getListing } from "@/lib/marketplace-store";
import { getOrderForListing } from "@/lib/order-store";
import { currentUser } from "@/lib/session";
import { stripeStatus } from "@/lib/stripe";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const listing = await getListing(id).catch(() => null);
  if (!listing?.card) return { title: "Listing · Charsi" };
  return { title: `${listing.card.name} · ${listing.printLabel} · ${listing.sellerName} · Charsi` };
}

export default async function ListingPage({ params }: { params: Params }) {
  const { id } = await params;
  const listing = await getListing(id).catch(() => null);
  if (!listing) notFound();
  const user = await currentUser();
  // Ownership verification is eBay-import only; until migration 007 is
  // applied (or the listing was never issued a code) there is no row and
  // the listing simply shows as unverified — never an error page.
  const verification = await getVerification(listing.id)
    .then((row) => (row ? publicVerification(row) : null))
    .catch(() => null);
  // Payment state (migration 009): the newest live order on this listing
  // tells the detail view whether the viewer can pay now, and whether
  // the seller's Mark as sold waits on an unpaid order. A missing 009
  // reads as "no order" — the page never errors for it.
  const order = await getOrderForListing(listing.id).catch(() => null);
  const orderUnpaid = order?.status === "unpaid";
  const canPayNow = orderUnpaid && order?.buyerId === user?.id;
  // Slice 15: an open giveaway for this listing, if the seller runs
  // one — a missing 023 reads as no giveaway, never an error page.
  const giveaway = await getOpenGiveawayForListing(listing.id).catch(() => null);
  const stripe = stripeStatus();
  const paymentMode = stripe === "test" || stripe === "live" ? stripe : "unconfigured";
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <ListingDetail
          listing={listing}
          viewerId={user?.id ?? null}
          paymentMode={paymentMode}
          canPayNow={canPayNow}
          orderUnpaid={orderUnpaid}
          giveaway={
            giveaway
              ? { id: giveaway.id, title: giveaway.title, endsAt: giveaway.endsAt, entryCount: giveaway.entryCount }
              : null
          }
          verification={
            verification
              ? {
                  status: verification.status,
                  // The code itself is only for the seller; anyone else sees the badge state.
                  code: user?.id === listing.sellerId ? verification.code : null,
                  expiresAt: verification.expiresAt,
                  verifiedAt: verification.verifiedAt,
                }
              : null
          }
        />
      </main>
    </div>
  );
}
