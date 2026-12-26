import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { CardPicture } from "@/components/card-picture";
import { CouponForm } from "@/components/coupon-form";
import { GiveawayForm } from "@/components/giveaway-form";
import { Button } from "@/components/ui/button";
import { BadgeCheck } from "lucide-react";
import {
  GIVEAWAY_STATUS_TONES,
  ListRow,
  ListRowAside,
  ListRowBody,
  ListRowMeta,
  ListRowMetaText,
  ListRowPrice,
  ListRowTitle,
  ListRows,
  ORDER_STATUS_TONES,
  StatusPill,
} from "@/components/list-row";
import { GiveawayDrawButton, ReferralLinkBox } from "@/components/seller-growth-buttons";
import { Tooltip } from "@/components/tooltip";
import { DatabaseUnavailableError } from "@/lib/db";
import { listingPrice, money, relativeDateLabel } from "@/lib/format";
import { orderImageUrl } from "@/lib/order-images";
import { listCouponsForSeller } from "@/lib/coupons";
import { listListings } from "@/lib/marketplace-store";
import { listOrdersForUser } from "@/lib/order-store";
import { referralLinkForSeller } from "@/lib/referrals";
import { discordAccountAgeDays } from "@/lib/reputation";
import { badgeEligibility, badgeEligibilityNote, getSellerBadge, grantSellerBadge, sellerBadgeLine } from "@/lib/seller-badge";
import { feeFramingLine } from "@/lib/server-billing";
import { getSellerDashboard } from "@/lib/seller-analytics";
import { currentUser } from "@/lib/session";
import { listGiveawaysForSeller } from "@/lib/giveaways";

export const metadata: Metadata = { title: "Seller dashboard · Charsi" };

const BADGE_NOTICES: Record<string, string> = {
  granted: "Seller badge granted — it shows on your listings and in Discord alerts.",
  already: "You already have the Seller badge.",
  "too-new": "Your Discord account needs to be at least 30 days old before the Seller badge is available.",
  "unknown-age": "Charsi could not read your Discord account age, so the Seller badge is not available yet.",
  attestation: "Confirm the attestation to get the Seller badge.",
  error: "The Seller badge needs the database update (migration 020) before it can be granted.",
};

/**
 * Seller dashboard (slice 15, spec §16.3): the seller's own revenue,
 * orders, products and customers — payment-confirmed sales only — plus
 * coupons, the referral link, and giveaways. Everything here is the
 * caller's own data (§9 safety). When payments (009) is not applied
 * the page shows the setup notice instead of zeros; coupon numbers
 * read zero until 023 lands, referral numbers until 030 lands.
 */
export default async function SellerDashboardPage({ searchParams }: { searchParams?: Promise<{ badge?: string }> }) {
  const user = await currentUser();
  const { badge } = (await searchParams) ?? {};

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Seller dashboard</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Your sales, your coupons, your referral link, and your giveaways.</p>
          <p className="mt-2 text-sm text-[#b3a694]">
            Getting paid?{" "}
            <Link href="/account/payouts" className="text-[#ecd0ab] hover:underline">
              Payouts →
            </Link>{" "}
            — connect your bank through Stripe to receive your sales.
          </p>
          <p className="mt-2 text-sm text-[#b3a694]">
            Building with the API?{" "}
            <Link href="/developers" className="text-[#ecd0ab] hover:underline">
              Developers →
            </Link>{" "}
            — API keys, webhooks, and the buy button.
          </p>
        </div>
        <BadgeNotice badge={badge ?? null} />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your seller dashboard.</p>
            <SignInButton />
          </div>
        ) : (
          <>
            <SellerBadgeCard userId={user.id} />
            <SellerBody userId={user.id} />
          </>
        )}
      </main>
    </div>
  );
}

/** Slice 12: grant the Seller badge — Discord account 30+ days old + a one-click attestation. The grant itself goes through the single funnel grantSellerBadge (seller-badge.ts). Moved here from /account in IA slice 3 — the badge is a seller-identity signal, so it lives where seller identity lives. */
async function verifySellerBadge(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/seller?badge=error");
  const attested = formData.get("attested") === "on";
  try {
    const result = await grantSellerBadge(user.id, { attested });
    if (result.granted) redirect("/account/seller?badge=granted");
    if (result.badge) redirect("/account/seller?badge=already");
    if (!result.eligibility.eligible) {
      const reason = result.eligibility.reasons[0];
      redirect(`/account/seller?badge=${reason === "account-too-new" ? "too-new" : reason === "unknown-account-age" ? "unknown-age" : "attestation"}`);
    }
    // Eligible but no badge came back: the badge table is not there
    // yet (migration 020 not applied).
    redirect("/account/seller?badge=error");
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account/seller?badge=error");
    throw error;
  }
}

/** Slice 12: the Seller-badge grant notice, read from ?badge=... . */
function BadgeNotice({ badge }: { badge: string | null }) {
  const notice = badge ? (BADGE_NOTICES[badge] ?? null) : null;
  return notice ? <p className="text-sm text-[#ecd0ab]">{notice}</p> : null;
}

/**
 * Seller badge status card (IA slice 3, moved from /account §5 as-is):
 * badge status, the grant flow, and the eligibility explainer. The
 * account hub keeps only the one-line status, linking here
 * (#seller-badge). Reads as "no badge" until migration 020 is
 * applied — never an error page — and renders even when the dashboard
 * data itself is unconfigured, so the badge is never hidden behind
 * a sales-data setup notice.
 */
async function SellerBadgeCard({ userId }: { userId: string }) {
  let sellerBadge = null as Awaited<ReturnType<typeof getSellerBadge>> | null;
  let sellerAccountAgeDays: number | null = null;
  try {
    sellerBadge = await getSellerBadge(userId);
    sellerAccountAgeDays = discordAccountAgeDays(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  const sellerBadgeEligibility = badgeEligibility({ accountAgeDays: sellerAccountAgeDays, attested: false, alreadyBadged: sellerBadge !== null });

  return (
    <section id="seller-badge" className="scroll-mt-6 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
        Seller badge{" "}
        {/* IA slice 5 (§4.4): the badge explainer lives in this tooltip on
            the badge card — same wording, one tap away, in both the
            badged and unbadged states. The unbadged branch used to
            restate it reordered ("It is free — … — and it is a trust
            signal"); that rewording is folded into this one copy. */}
        <Tooltip label="What the badge means">
          The badge shows on your listings and in Discord alerts. It is a trust signal, not a guarantee — and it is free; roles and the
          Seller badge are never sold to individual users.
        </Tooltip>
      </h3>
      {sellerBadge ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-[#f3ecdf]">{sellerBadgeLine(sellerBadge)}</p>
        </div>
      ) : (
        <form action={verifySellerBadge} className="flex flex-col items-start gap-3">
          <p className="text-sm text-[#b3a694]">{badgeEligibilityNote(sellerBadgeEligibility)}</p>
          <p className="text-sm text-[#b3a694]">{feeFramingLine()}</p>
          <label className="flex items-center gap-2 text-sm text-[#f3ecdf]">
            <input type="checkbox" name="attested" />I confirm the cards I list are mine to sell, and I agree to Charsi’s seller terms.
          </label>
          <Button type="submit"><BadgeCheck className="size-4 shrink-0" aria-hidden />Verify me as a seller</Button>
        </form>
      )}
    </section>
  );
}

async function SellerBody({ userId }: { userId: string }) {
  let dashboard = null as Awaited<ReturnType<typeof getSellerDashboard>>;
  let unconfigured = false;
  try {
    dashboard = await getSellerDashboard(userId);
    if (!dashboard) unconfigured = true;
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  if (unconfigured || !dashboard) {
    return (
      <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <p className="text-sm text-[#f3ecdf]">Sales live in the database, which isn’t configured yet.</p>
        <p className="mt-1 text-sm text-[#b3a694]">Apply db/migrations/009_payments.sql in the Neon SQL Editor, then redeploy.</p>
      </div>
    );
  }

  const [coupons, giveaways, recent, prizeListings] = await Promise.all([
    listCouponsForSeller(userId),
    listGiveawaysForSeller(userId),
    listOrdersForUser(userId).then((orders) => orders.filter((order) => order.role === "sold").slice(0, 10)),
    listListings({ sellerId: userId, status: "active", limit: 50 }),
  ]);
  const origin = process.env.APP_URL?.trim().replace(/\/+$/, "") || "https://charsi-app.vercel.app";
  const stats = [
    { label: "Revenue", value: money(dashboard.revenueCents / 100, "USD"), note: "Payment-confirmed sales" },
    { label: "Orders", value: String(dashboard.orderCount), note: `Avg ${money(dashboard.averageOrderCents / 100, "USD")} per order` },
    { label: "Products sold", value: String(dashboard.productCount), note: "Distinct listings with a sale" },
    { label: "Customers", value: String(dashboard.customerCount), note: "Distinct buyers" },
  ];

  return (
    <div className="flex flex-col gap-6">
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            <h3 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">{stat.label}</h3>
            <p className="mt-1 font-serif text-3xl text-[#f3ecdf]">{stat.value}</p>
            <p className="mt-1 text-xs text-[#b3a694]">{stat.note}</p>
          </div>
        ))}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
          Referrals{" "}
          {/* IA slice 5 (§4.4): the referral explainer lives in this
              tooltip on the Referrals heading — same wording, one tap
              away. The counts line stays visible. */}
          <Tooltip label="How referrals count">
            Referrals count at sign-up: someone who creates their Charsi account through your link is yours, and their first sale or
            purchase is what a future reward would trigger on. The reward itself hasn&apos;t been decided yet.
          </Tooltip>
        </h3>
        <p className="text-sm text-[#f3ecdf]">
          {dashboard.referralSignupCount} {dashboard.referralSignupCount === 1 ? "person" : "people"} signed up through your link ·{" "}
          {dashboard.referralActivatedCount} completed a first sale or purchase
        </p>
        {!dashboard.referralAvailable ? (
          <p className="mt-2 text-xs text-[#b3a694]">Referral numbers need migration 030 — apply it in Neon and they start counting.</p>
        ) : null}
        <div className="mt-3">
          <ReferralLinkBox referralLink={referralLinkForSeller(origin, userId)} />
        </div>
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Coupons</h3>
        <p className="mb-3 text-sm text-[#b3a694]">
          {dashboard.couponOrderCount} sale{dashboard.couponOrderCount === 1 ? "" : "s"} used a coupon · {money(dashboard.couponDiscountCents / 100, "USD")} given away. A coupon
          use is counted when checkout starts — if a buyer abandons checkout, the use stays spent.
        </p>
        <CouponForm />
        {coupons.length > 0 ? (
          <ul className="mt-4 flex flex-col gap-2">
            {coupons.map((coupon) => (
              <li key={coupon.id} className="flex flex-wrap items-baseline gap-x-3 rounded-xl border border-white/10 p-3 text-sm">
                <span className="font-medium text-[#f3ecdf]">{coupon.code}</span>
                <span className="text-[#b3a694]">
                  {coupon.kind === "percent" ? `${coupon.amount}% off` : `${money(coupon.amount / 100, "USD")} off`}
                  {coupon.expiresAt ? ` · expires ${new Date(coupon.expiresAt).toLocaleDateString()}` : ""}
                  {coupon.usageLimit !== null ? ` · ${coupon.usedCount}/${coupon.usageLimit} used` : ` · ${coupon.usedCount} used`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 text-sm text-[#b3a694]">No coupons yet — create one above. Buyers apply it at checkout on your fixed-price listings.</p>
        )}
        {!dashboard.attributionAvailable ? (
          <p className="mt-3 text-xs text-[#b3a694]">Coupon numbers need migration 023 — apply it in Neon and they start counting.</p>
        ) : null}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Giveaways</h3>
        <GiveawayForm
          listings={prizeListings.map((listing) => ({
            id: listing.id,
            label: `${listing.card?.name ?? listing.cardId} — ${listing.printLabel} · ${listingPrice(listing.priceCents)}`,
          }))}
        />
        {giveaways.length > 0 ? (
          <ul className="mt-4 flex flex-col gap-2">
            {giveaways.map((giveaway) => (
              <li key={giveaway.id} className="flex flex-wrap items-center gap-x-3 rounded-xl border border-white/10 p-3 text-sm">
                <Link href={`/giveaways/${giveaway.id}`} className="font-medium text-[#f3ecdf] hover:underline">
                  {giveaway.title}
                </Link>
                <StatusPill label={giveaway.status} tone={GIVEAWAY_STATUS_TONES[giveaway.status]} />
                <span className="text-xs text-[#b3a694]">
                  {giveaway.entryCount} {giveaway.entryCount === 1 ? "entry" : "entries"}
                  {giveaway.status === "drawn" && giveaway.winnerId ? ` · winner: ${giveaway.winnerId}` : ""}
                </span>
                <span className="ml-auto">
                  <GiveawayDrawButton giveawayId={giveaway.id} disabled={giveaway.status !== "open" || giveaway.entryCount === 0} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 text-sm text-[#b3a694]">No giveaways yet.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Recent sales</h3>
        {recent.length === 0 ? (
          <p className="text-sm text-[#b3a694]">No sales yet — your payment-confirmed sales show up here.</p>
        ) : (
          <ListRows>
            {recent.map((order) => (
              <ListRow key={order.id}>
                <span className="w-11 shrink-0">
                  <CardPicture src={orderImageUrl(order) ?? ""} alt={order.cardName} finish={null} width={63} height={88} />
                </span>
                <ListRowBody>
                  <ListRowTitle>
                    <Link href={`/account/orders/${order.id}`} className="hover:underline">
                      {order.cardName} — {order.printLabel}
                    </Link>
                  </ListRowTitle>
                  <ListRowMeta>
                    <StatusPill label={order.status} tone={ORDER_STATUS_TONES[order.status]} />
                    <ListRowMetaText>{relativeDateLabel(order.date)}</ListRowMetaText>
                  </ListRowMeta>
                </ListRowBody>
                <ListRowAside>
                  <ListRowPrice>{money(order.priceCents / 100, "USD")}</ListRowPrice>
                </ListRowAside>
              </ListRow>
            ))}
          </ListRows>
        )}
      </section>
    </div>
  );
}
