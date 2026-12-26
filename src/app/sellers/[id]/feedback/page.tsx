import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { DatabaseUnavailableError } from "@/lib/db";
import { formatPositivePercent, type SellerFeedback } from "@/lib/seller-feedback";
import { getSellerFeedback } from "@/lib/seller-feedback-store";
import { resolveSellerProfile, sellerHref } from "@/lib/seller-profile";
import { getSellerUserRow } from "@/lib/seller-profile-store";
import { listListingsPage } from "@/lib/marketplace-store";

type Params = Promise<{ id: string }>;

/**
 * Seller feedback detail (Dec 25, 2026 — the eBay-style replacement
 * for the removed reputation tiers). The breakdown behind the
 * listing-page chip: score, positive percent, count, and the order
 * outcomes they come from — plus the derivation, stated plainly,
 * because Charsi records no per-transaction ratings and invents
 * none. Unknown sellers 404.
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const user = await getSellerUserRow(id).catch(() => null);
  const name = user?.name.trim() ? user.name : "Seller";
  return { title: `${name} · Feedback · Charsi` };
}

function BreakdownRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-white/10 py-3 last:border-b-0">
      <span className="text-sm text-[#b3a694]">{label}</span>
      <span className="text-sm font-medium text-[#f3ecdf]">{value}</span>
    </div>
  );
}

export default async function SellerFeedbackPage({ params }: { params: Params }) {
  const { id } = await params;
  let user = null as Awaited<ReturnType<typeof getSellerUserRow>>;
  let feedback = null as SellerFeedback | null;
  let unconfigured = false;
  try {
    user = await getSellerUserRow(id);
    feedback = await getSellerFeedback(id);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }

  if (unconfigured) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto w-full max-w-[1200px] px-4 py-6">
          <DatabaseSetupNotice />
        </main>
      </div>
    );
  }

  let identity = resolveSellerProfile({ user, latestListing: null });
  if (!identity.known) {
    // No users row and no latest listing: the seller may still exist
    // with only sold/cancelled listings. One cheap check before 404ing.
    const any = await listListingsPage({ sellerId: id, status: "all" }, 1, 10).catch(() => null);
    identity = resolveSellerProfile({ user, latestListing: any?.items[0] ?? null });
  }
  if (!identity.known) notFound();

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Feedback for {identity.name}</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            <Link href={sellerHref(id)} className="text-[#ecd0ab] hover:underline">
              ← Back to {identity.name}&rsquo;s listings
            </Link>
          </p>
        </div>

        {feedback && feedback.positivePercent != null ? (
          <p className="text-lg text-[#f3ecdf]">
            <span className="font-medium">{formatPositivePercent(feedback.positivePercent)} positive feedback</span>
            {" · "}
            {feedback.feedbackCount} feedback · score {feedback.feedbackScore}
          </p>
        ) : (
          <p className="text-lg text-[#f3ecdf]">No feedback yet — this seller has no completed sales or disputes on Charsi.</p>
        )}

        {feedback ? (
          <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 sm:p-6">
            <h2 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Breakdown</h2>
            <BreakdownRow label="Completed sales" value={`${feedback.completedSales}`} />
            <BreakdownRow label="Disputed orders" value={`${feedback.disputes}`} />
            <BreakdownRow label="Refunded orders" value={`${feedback.refunds}`} />
            <BreakdownRow label="Feedback score" value={`${feedback.feedbackScore}`} />
          </section>
        ) : null}

        <p className="max-w-[65ch] text-sm leading-relaxed text-[#b3a694]">
          How this is counted: Charsi has no per-transaction ratings, so feedback comes from completed orders only. Each completed sale
          counts as positive, each disputed order as negative; the score is positives minus negatives, and the percent is positives out
          of all completed-plus-disputed orders. Refunded orders are shown separately — a refund is not counted as negative feedback.
        </p>
      </main>
    </div>
  );
}
