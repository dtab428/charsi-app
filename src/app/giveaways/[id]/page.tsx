import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { GiveawayEnterButton } from "@/components/seller-growth-buttons";
import { listingPrice } from "@/lib/format";
import { getGiveaway, giveawayAcceptsEntries, hasEnteredGiveaway } from "@/lib/giveaways";
import { getListing } from "@/lib/marketplace-store";
import { currentUser } from "@/lib/session";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const giveaway = await getGiveaway(id).catch(() => null);
  return { title: giveaway ? `${giveaway.title} · Charsi` : "Giveaway · Charsi" };
}

/**
 * Public giveaway page (slice 15, spec §16.3). The mechanism is stated
 * plainly: one entry per person, the winner is picked at random from
 * all the entries when the seller draws, and the winner is recorded
 * here — no re-draws.
 */
export default async function GiveawayPage({ params }: { params: Params }) {
  const { id } = await params;
  const giveaway = await getGiveaway(id).catch(() => null);
  if (!giveaway) notFound();
  const user = await currentUser();
  const listing = await getListing(giveaway.listingId).catch(() => null);
  const entered = user ? await hasEnteredGiveaway(giveaway.id, user.id).catch(() => false) : false;
  const accepts = giveawayAcceptsEntries(giveaway);

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">{giveaway.title}</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            {giveaway.entryCount} {giveaway.entryCount === 1 ? "entry" : "entries"} so far
            {giveaway.endsAt ? ` · entries close ${new Date(giveaway.endsAt).toLocaleDateString()}` : ""}
          </p>
        </div>
        <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
          <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">The prize</h3>
          {listing ? (
            <p className="text-sm text-[#f3ecdf]">
              <Link href={`/listings/${listing.id}`} className="hover:underline">
                {listing.card?.name ?? listing.cardId} — {listing.printLabel}
              </Link>{" "}
              <span className="text-[#b3a694]">· {listingPrice(listing.priceCents)}</span>
            </p>
          ) : (
            <p className="text-sm text-[#b3a694]">The prize listing is no longer available.</p>
          )}
          <p className="mt-3 text-sm text-[#b3a694]">
            One entry per person. When the seller draws, the winner is picked at random from all the entries and recorded here — no re-draws, no
            picking favorites.
          </p>
          {giveaway.status === "drawn" ? (
            <p className="mt-3 text-sm text-[#f3ecdf]">
              Winner: {giveaway.winnerId}
              {giveaway.drawnAt ? ` · drawn ${new Date(giveaway.drawnAt).toLocaleDateString()}` : ""}
            </p>
          ) : !user ? (
            <div className="mt-4 flex flex-col items-start gap-3">
              <p className="text-sm text-[#f3ecdf]">Sign in with Discord to enter.</p>
              <SignInButton />
            </div>
          ) : entered ? (
            <p className="mt-3 text-sm text-[#f3ecdf]">You’re entered — one entry, picked at random when the seller draws.</p>
          ) : (
            <div className="mt-4">
              <GiveawayEnterButton giveawayId={giveaway.id} disabled={!accepts} />
              {!accepts ? <p className="mt-2 text-sm text-[#b3a694]">This giveaway isn’t taking entries anymore.</p> : null}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
