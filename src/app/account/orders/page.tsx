import type { Metadata } from "next";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { redirect } from "next/navigation";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { CardPicture } from "@/components/card-picture";
import { TicketStatusIcon } from "@/components/ticket-status-icon";
import { DatabaseUnavailableError } from "@/lib/db";
import { money, relativeDateLabel } from "@/lib/format";
import { orderImageUrl } from "@/lib/order-images";
import { deleteSampleOrdersForUser, listOrdersForUser } from "@/lib/order-store";
import type { Order, OrderStatus } from "@/lib/orders";
import { SEED_ORDERS } from "@/lib/seed-orders";
import { SUBSCRIPTION_PLAN_NAME, listSubscriptionPaymentsForOwner, subscriptionPeriodLabel, type SubscriptionPayment } from "@/lib/subscription-payments";
import { currentUser } from "@/lib/session";
import { defaultTicketStore, type TicketStatus } from "@/lib/tickets";

export const metadata: Metadata = { title: "Order History · Charsi" };

/**
 * Order History, split out of /account (spec §38.2), with the §32 polish:
 * purchases and sales in their own sections, relative dates, and the demo
 * rows clearly marked below the real ones.
 *
 * What each section is (Dan asked, Dec 25): Purchases and Sales are the
 * user's REAL orders from the database (migration 009) — bought vs sold.
 * "Sample orders" below them are built-in examples hard-coded in
 * seed-orders.ts, not from the database and never counted in the two
 * sections above. A real sample order seeded on the user's account
 * (migration 045, db/seeds/003_sample_orders_dan.sql) is different: it
 * lives in the database and shows inside Purchases/Sales, flagged with
 * a SAMPLE badge — and it can be cleared from the strip below.
 */
export default async function OrderHistoryPage({ searchParams }: { searchParams?: Promise<{ samples?: string }> }) {
  const user = await currentUser();
  const params = await searchParams;
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Order History</h1>
          <p className="mt-2 text-sm text-[#b3a694]">What you bought and sold on Charsi.</p>
        </div>
        <AccountTabs current="orders" />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your orders.</p>
            <SignInButton />
          </div>
        ) : (
          <OrderHistoryBody userId={user.id} samplesParam={params?.samples} />
        )}
      </main>
    </div>
  );
}

/** Clear the signed-in user's sample orders (and the sample listings behind them), then reload with a one-line outcome. */
async function clearSampleOrders() {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/orders?samples=error");
  let removed = 0;
  try {
    removed = await deleteSampleOrdersForUser(user.id);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
    redirect("/account/orders?samples=error");
  }
  redirect(`/account/orders?samples=${removed > 0 ? "cleared" : "none"}`);
}

async function OrderHistoryBody({ userId, samplesParam }: { userId: string; samplesParam?: string }) {
  let realOrders: Order[] = [];
  try {
    realOrders = await listOrdersForUser(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  const purchases = realOrders.filter((order) => order.role !== "sold");
  const sales = realOrders.filter((order) => order.role === "sold");
  // Migration 039: the owner's plan payments — reads as [] until 039
  // is applied, so the section simply stays empty meanwhile.
  const planPayments = await listSubscriptionPaymentsForOwner(userId);
  const sampleCount = realOrders.filter((order) => order.isDemo).length;
  // The strip stays visible after a clear, so the outcome line ("Sample
  // orders cleared.") has somewhere to land even once the count is 0.
  const showSampleStrip = sampleCount > 0 || samplesParam !== undefined;
  // One open ticket per order: the rows show a chip for orders
  // with one, so an open ticket is visible from the history itself
  // — the row opens the order, and the bar there links to the
  // ticket. Keyed by the order link or the snapshot's order id, so
  // demo orders (stored unlinked) match too. A missing or
  // unreachable ticket store never breaks history.
  const openTicketByOrder = new Map<string, { id: string; status: TicketStatus }>();
  try {
    const tickets = await defaultTicketStore.listForUser(userId);
    for (const ticket of tickets) {
      if (ticket.status === "closed") continue;
      const key = ticket.orderId ?? ticket.orderSnapshot?.orderId;
      if (key && !openTicketByOrder.has(key)) openTicketByOrder.set(key, { id: ticket.id, status: ticket.status });
    }
  } catch {
    // No chip — history still renders.
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Purchases · {purchases.length}</h3>
        {purchases.length > 0 ? (
          <OrderRows orders={purchases} openTicketByOrder={openTicketByOrder} />
        ) : (
          <p className="text-sm text-[#b3a694]">No purchases yet.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Sales · {sales.length}</h3>
        {sales.length > 0 ? (
          <OrderRows orders={sales} openTicketByOrder={openTicketByOrder} />
        ) : (
          <p className="text-sm text-[#b3a694]">No sales yet.</p>
        )}
      </section>

      {showSampleStrip ? (
        <section className="rounded-2xl border border-dashed border-[#d4a574]/40 bg-[#1c1814]/40 p-4">
          <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Sample data on your account</h3>
          {sampleCount > 0 ? (
            <p className="text-sm text-[#f3ecdf]">
              {sampleCount} sample order{sampleCount === 1 ? "" : "s"} on your account — test data, not real orders. Sample rows are marked SAMPLE above.
            </p>
          ) : null}
          <p className="mt-1 text-xs text-[#b3a694]">
            Clearing removes the sample orders and the sample listings behind them. Your real orders are never touched.
          </p>
          <form action={clearSampleOrders} className="mt-3">
            <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-sm text-[#f3ecdf] hover:bg-white/5">
              <Trash2 className="size-4 shrink-0" aria-hidden />
              Clear sample orders
            </button>
          </form>
          {samplesParam === "cleared" ? <p className="mt-2 text-sm text-[#ecd0ab]">Sample orders cleared.</p> : null}
          {samplesParam === "none" ? <p className="mt-2 text-sm text-[#b3a694]">No sample orders to clear.</p> : null}
          {samplesParam === "error" ? <p className="mt-2 text-sm text-red-200">Couldn’t clear sample orders — try again.</p> : null}
        </section>
      ) : null}

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Server subscriptions · {planPayments.length}</h3>
        {planPayments.length > 0 ? (
          <SubscriptionRows payments={planPayments} />
        ) : (
          <p className="text-sm text-[#b3a694]">No plan payments yet — your server&apos;s $19/month charges and renewals will show here, with a receipt for each.</p>
        )}
      </section>

      <section className="rounded-2xl border border-dashed border-white/15 bg-transparent p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Sample orders · {SEED_ORDERS.length} built-in examples</h3>
        <p className="mb-3 text-xs text-[#b3a694]">
          Built-in examples so you can preview the layout — not your orders, not from the database, and never counted in Purchases or Sales above.
        </p>
        <OrderRows orders={SEED_ORDERS} openTicketByOrder={openTicketByOrder} />
      </section>
    </div>
  );
}

/**
 * The status as its own pill, on its own line under the card name — the
 * old row ran it as small grey text on the same baseline as the name,
 * so "delivered" blurred into the title and the row read as one long
 * line. A pill reads at a glance, the way eBay's purchase history and
 * the order-history pattern (status badge + thumbnail + total) do it.
 */
const STATUS_PILL: Record<OrderStatus, string> = {
  delivered: "bg-[#d4a574]/25 text-[#ecd0ab]",
  shipped: "bg-white/10 text-[#f3ecdf]",
  paid: "bg-white/10 text-[#f3ecdf]",
  unpaid: "bg-white/10 text-[#f3ecdf]",
  refunded: "bg-white/5 text-[#b3a694]",
  cancelled: "bg-white/5 text-[#b3a694]",
  disputed: "bg-red-400/10 text-red-200",
};

function StatusPill({ status }: { status: OrderStatus }) {
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium tracking-[0.12em] uppercase ${STATUS_PILL[status]}`}>
      {status}
    </span>
  );
}

/** A sample (test) order — a built-in example or a seeded row on the user's account — never a real order. */
function SamplePill() {
  return (
    <span className="shrink-0 rounded-full border border-dashed border-[#d4a574]/60 px-2 py-0.5 text-[10px] font-medium tracking-[0.12em] text-[#ecd0ab] uppercase">
      Sample
    </span>
  );
}

/**
 * One order per row: thumbnail, name, status pill + meta, price. The
 * rows share dividers instead of floating apart in a gap, so four
 * orders read as four bounded rows and the count in the section header
 * matches what the eye sees. The thumbnail is the catalog art for the
 * card (order-images.ts); with no match the name tile renders instead
 * of a broken image.
 */
function OrderRows({ orders, openTicketByOrder }: { orders: Order[]; openTicketByOrder?: Map<string, { id: string; status: TicketStatus }> }) {
  return (
    <ul className="flex flex-col divide-y divide-white/10">
      {orders.map((order) => (
        <li key={order.id}>
          <Link
            href={`/account/orders/${order.id}`}
            className="flex items-center gap-3 px-1 py-2.5 text-sm hover:bg-white/5"
          >
            <span className="w-11 shrink-0">
              <CardPicture src={orderImageUrl(order) ?? ""} alt={order.cardName} finish={null} width={63} height={88} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-[#f3ecdf]">
                {order.cardName}
                {order.printLabel ? ` · ${order.printLabel}` : ""}
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                <StatusPill status={order.status} />
                {order.isDemo ? <SamplePill /> : null}
                {openTicketByOrder?.get(order.id) ? (
                  <span className="flex items-center gap-1 text-xs text-[#ecd0ab]">
                    <TicketStatusIcon status={openTicketByOrder.get(order.id)?.status ?? "open"} className="h-3.5 w-3.5 shrink-0" />
                    Ticket open
                  </span>
                ) : null}
                <span className="text-xs text-[#b3a694]">
                  {order.role === "sold" ? "Sold" : "Bought"} · {relativeDateLabel(order.date)}
                  {order.condition ? ` · ${order.condition}` : ""}
                </span>
              </span>
            </span>
            <span className="shrink-0 font-serif text-lg text-[#f3ecdf]">{money(order.priceCents / 100, "USD")}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Plan payments, one row each — same shape as a card order row, with a
 * plain "Plan" tile instead of card art and the billed period in the
 * meta line. Each row opens its receipt.
 */
function SubscriptionRows({ payments }: { payments: SubscriptionPayment[] }) {
  return (
    <ul className="flex flex-col divide-y divide-white/10">
      {payments.map((payment) => {
        const period = subscriptionPeriodLabel(payment);
        return (
          <li key={payment.id}>
            <Link href={`/account/subscriptions/${payment.id}`} className="flex items-center gap-3 px-1 py-2.5 text-sm hover:bg-white/5">
              <span className="flex w-11 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 py-3 text-[10px] font-medium tracking-wide text-[#d4a574] uppercase">
                Plan
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-[#f3ecdf]">
                  {payment.serverName} · {SUBSCRIPTION_PLAN_NAME}
                </span>
                <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <StatusPill status={payment.status} />
                  <span className="text-xs text-[#b3a694]">
                    {payment.kind === "initial" ? "First charge" : "Renewal"} · {relativeDateLabel(payment.paidAt.toISOString())}
                    {period ? ` · ${period}` : ""}
                  </span>
                </span>
              </span>
              <span className="shrink-0 font-serif text-lg text-[#f3ecdf]">{money(payment.amountCents / 100, payment.currency.toUpperCase())}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
