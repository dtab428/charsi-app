import type { Metadata } from "next";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice, ListingGrid } from "@/components/listings";
import { DatabaseUnavailableError } from "@/lib/db";
import { listListings } from "@/lib/marketplace-store";

export const metadata: Metadata = { title: "Marketplace · Charsi" };

export default async function ListingsPage({ searchParams }: { searchParams: Promise<{ card?: string }> }) {
  const { card } = await searchParams;
  let listings = null as Awaited<ReturnType<typeof listListings>> | null;
  let unconfigured = false;
  try {
    listings = await listListings({ cardId: card || undefined, status: "active", limit: 24 });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Marketplace</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Cards listed by Charsi sellers, one exact print at a time. Prices are in USD. List a copy from your own collection to get started.
          </p>
        </div>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : listings && listings.length > 0 ? (
          <ListingGrid listings={listings} />
        ) : (
          <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
            Nothing listed yet. Open a card in your collection and list a copy — it takes a price and a note.
          </p>
        )}
      </main>
    </div>
  );
}
