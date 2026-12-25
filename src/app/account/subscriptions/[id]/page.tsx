import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { money, relativeDateLabel } from "@/lib/format";
import { SUBSCRIPTION_PLAN_NAME, getSubscriptionPayment, subscriptionPeriodLabel, type SubscriptionPayment } from "@/lib/subscription-payments";
import { currentUser } from "@/lib/session";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const user = await currentUser();
  const payment = user ? await getSubscriptionPayment(id, user.id) : null;
  if (!payment) return { title: "Receipt not found · Charsi" };
  return { title: `Receipt · ${payment.serverName} plan · Charsi` };
}

/**
 * Plan payment receipt (migration 039) — what was paid, for which
 * server, and which period it covers. The owner only: another user's
 * receipt id reads as not found. Reads as not found until migration
 * 039 is applied.
 */
export default async function SubscriptionReceiptPage({ params }: { params: Params }) {
  const { id } = await params;
  const user = await currentUser();
  const payment = user ? await getSubscriptionPayment(id, user.id) : null;
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
        <div>
          <Link href="/account/orders" className="text-sm text-[#d4a574] hover:underline">
            ← Order history
          </Link>
          <h1 className="mt-2 font-serif text-4xl leading-none tracking-tight sm:text-5xl">Receipt</h1>
        </div>
        {payment ? <Receipt payment={payment} /> : <ReceiptNotFound />}
      </main>
    </div>
  );
}

function Receipt({ payment }: { payment: SubscriptionPayment }) {
  const period = subscriptionPeriodLabel(payment);
  const paidDate = payment.paidAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <div>
        <h2 className="font-serif text-2xl">{payment.serverName}</h2>
        <p className="mt-1 text-sm text-[#b3a694]">{SUBSCRIPTION_PLAN_NAME}</p>
      </div>
      <dl className="flex flex-col gap-2 text-sm">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-[#b3a694]">Amount paid</dt>
          <dd className="font-serif text-2xl text-[#f3ecdf]">{money(payment.amountCents / 100, payment.currency.toUpperCase())}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-[#b3a694]">Status</dt>
          <dd className="text-[#f3ecdf]">{payment.status === "paid" ? "Paid" : "Refunded"}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-[#b3a694]">Charge</dt>
          <dd className="text-[#f3ecdf]">{payment.kind === "initial" ? "First charge" : "Monthly renewal"}</dd>
        </div>
        {period ? (
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-[#b3a694]">Period covered</dt>
            <dd className="text-[#f3ecdf]">{period}</dd>
          </div>
        ) : null}
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-[#b3a694]">Paid on</dt>
          <dd className="text-[#f3ecdf]">
            {paidDate} · {relativeDateLabel(payment.paidAt.toISOString())}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-[#b3a694]">Stripe invoice</dt>
          <dd className="font-mono text-xs text-[#f3ecdf]">{payment.stripeInvoiceId}</dd>
        </div>
      </dl>
      <p className="text-sm text-[#b3a694]">
        This charge covers the Charsi plan for {payment.serverName}: $19/month + 2% per sale (seller pays, ~5% total with Stripe). Members
        use the site free.
      </p>
      <p className="text-sm">
        <Link href={`/servers/${payment.guildId}/settings`} className="text-[#ecd0ab] hover:underline">
          Manage this server&apos;s plan →
        </Link>
      </p>
    </section>
  );
}

function ReceiptNotFound() {
  return (
    <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
      <p className="text-[#f3ecdf]">No receipt here — it may belong to another account, or plan payments are not set up yet.</p>
      <Link href="/account/orders" className="text-sm text-[#ecd0ab] hover:underline">
        Back to order history →
      </Link>
    </div>
  );
}
