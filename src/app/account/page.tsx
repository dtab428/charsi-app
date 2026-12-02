import type { Metadata } from "next";
import Link from "next/link";
import { AccountMenu, SiteHeader } from "@/components/account-menu";
import { CancelListingButton } from "@/components/cancel-listing-button";
import { DatabaseSetupNotice } from "@/components/listings";
import { DatabaseUnavailableError } from "@/lib/db";
import { money } from "@/lib/format";
import { listBuyerOffers, listListings } from "@/lib/marketplace-store";
import { SEED_ORDERS, SEED_ORDERS_NOTE } from "@/lib/seed-orders";
import { currentUser } from "@/lib/session";
import { stripeStatus } from "@/lib/stripe";

export const metadata: Metadata = { title: "Account · Charsi" };

export default async function AccountPage() {
  const user = await currentUser();

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Account</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Your listings, your offers, and your order history.</p>
        </div>
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your account.</p>
            <AccountMenu />
          </div>
        ) : (
          <AccountBody userId={user.id} userName={user.name} />
        )}
      </main>
    </div>
  );
}

async function AccountBody({ userId, userName }: { userId: string; userName: string }) {
  let listings = null as Awaited<ReturnType<typeof listListings>> | null;
  let offers = null as Awaited<ReturnType<typeof listBuyerOffers>> | null;
  let unconfigured = false;
  try {
    [listings, offers] = await Promise.all([listListings({ sellerId: userId, status: "all", limit: 50 }), listBuyerOffers(userId)]);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  const stripe = stripeStatus();

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Signed in</h3>
        <p className="text-sm text-[#f3ecdf]">
          {userName} · Discord
        </p>
        <p className="mt-2 text-sm text-[#b3a694]">
          Stripe:{" "}
          {stripe === "test"
            ? "connected in test mode — checkouts open a test page and no real money moves."
            : stripe === "live-refused"
              ? "a live key was found and is refused. Set STRIPE_SECRET_KEY to a test key (sk_test_…)."
              : "not connected. Set STRIPE_SECRET_KEY to a test key (sk_test_…) to try test checkout."}
        </p>
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My listings</h3>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : listings && listings.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {listings.map((listing) => (
              <li key={listing.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  <Link href={`/listings/${listing.id}`} className="text-[#f3ecdf] hover:underline">
                    {listing.card?.name ?? listing.cardId} · {listing.printLabel}
                  </Link>{" "}
                  <span className="text-[#b3a694]">
                    {money(listing.priceCents / 100, "USD")} · {listing.status}
                  </span>
                </span>
                {listing.status === "active" || listing.status === "reserved" ? <CancelListingButton listingId={listing.id} /> : null}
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

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Order history</h3>
        <p className="mb-3 text-xs text-[#b3a694]">{SEED_ORDERS_NOTE}</p>
        <ul className="flex flex-col gap-3">
          {SEED_ORDERS.map((order) => (
            <li key={order.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className="text-[#f3ecdf]">
                {order.cardName} · {order.printLabel}{" "}
                <span className="text-[#b3a694]">
                  {order.role === "sold" ? "sold" : "bought"} · {order.date}
                </span>
              </span>
              <span className="flex items-baseline gap-3">
                <span className="text-xs text-[#b3a694]">{order.status}</span>
                <span className="font-serif text-lg text-[#f3ecdf]">{money(order.priceCents / 100, "USD")}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
