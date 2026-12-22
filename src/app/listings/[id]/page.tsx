import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { ListingDetail } from "@/components/listing-detail";
import { getVerification, publicVerification } from "@/lib/ebay-verify";
import { getListing } from "@/lib/marketplace-store";
import { getOrderForListing } from "@/lib/order-store";
import { getSellerReputation, reputationLine } from "@/lib/reputation";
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
  const stripe = stripeStatus();
  const paymentMode = stripe === "test" || stripe === "live" ? stripe : "unconfigured";
  // Slice 10: the seller's unified reputation score (spec §19.3) —
  // completed sales, disputes, account age. No guild context on the
  // web, so the role part is not counted here; Discord embeds count
  // it. A missing 009 reads as no sales yet, never an error page.
  const reputation = await getSellerReputation(listing.sellerId).catch(() => null);
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <ListingDetail
          listing={listing}
          viewerId={user?.id ?? null}
          paymentMode={paymentMode}
          canPayNow={canPayNow}
          sellerReputation={reputation ? reputationLine(reputation) : null}
          orderUnpaid={orderUnpaid}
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
