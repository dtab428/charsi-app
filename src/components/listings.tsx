import Link from "next/link";
import { CardPicture } from "@/components/card-picture";
import { finishOf, money, releaseYear } from "@/lib/format";
import { cardHref, printingName } from "@/lib/printing";
import { WEAR_LABEL, isWear } from "@/lib/wear";
import type { PublicListing } from "@/lib/marketplace";

export function ListingCard({ listing }: { listing: PublicListing }) {
  const card = listing.card;
  const finish = finishOf(listing.printSlug);
  const condition =
    listing.kind === "graded" && listing.company && listing.grade
      ? `${listing.company} ${listing.grade}`
      : isWear(listing.wear)
        ? WEAR_LABEL[listing.wear]
        : "Raw";
  return (
    <li className="flex gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-3">
      <Link href={`/listings/${listing.id}`} className="block shrink-0 self-start rounded-md">
        {card ? (
          <CardPicture src={card.large} alt={card.name} finish={finish} width={120} height={168} className="w-20 sm:w-24" />
        ) : (
          <span className="block h-[168px] w-20 rounded-md bg-white/10 sm:w-24" />
        )}
      </Link>
      <div className="flex min-w-0 flex-1 flex-col">
        <Link href={`/listings/${listing.id}`} className="truncate font-serif text-xl leading-tight hover:underline">
          {card?.name ?? listing.cardId}
        </Link>
        <p className="mt-0.5 text-xs text-[#b3a694]">
          {[card?.setName, card ? releaseYear(card.releaseDate) : "", card?.printedTotal ? `${card.number}/${card.printedTotal}` : card?.number, listing.printLabel]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="mt-2">
          <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium text-[#f3ecdf]">{condition}</span>
          {listing.quantity > 1 ? <span className="ml-2 text-xs text-[#b3a694]">×{listing.quantity}</span> : null}
        </p>
        <p className="mt-2 font-serif text-2xl text-[#f3ecdf]">{money(listing.priceCents / 100, "USD")}</p>
        <p className="mt-auto pt-2 text-xs text-[#b3a694]">
          Sold by {listing.sellerName} ·{" "}
          <Link href={`/listings/${listing.id}`} className="text-[#ecd0ab] hover:underline">
            View listing
          </Link>
        </p>
      </div>
    </li>
  );
}

export function ListingGrid({ listings }: { listings: PublicListing[] }) {
  return (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {listings.map((listing) => (
        <ListingCard key={listing.id} listing={listing} />
      ))}
    </ul>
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
