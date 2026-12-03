import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { ListingDetail } from "@/components/listing-detail";
import { getListing } from "@/lib/marketplace-store";
import { currentUser } from "@/lib/session";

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
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <ListingDetail listing={listing} viewerId={user?.id ?? null} />
      </main>
    </div>
  );
}
