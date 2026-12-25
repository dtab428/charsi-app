import type { Metadata } from "next";
import Link from "next/link";
import { AccountMenu, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { CardPicture } from "@/components/card-picture";
import { TicketStatusIcon } from "@/components/ticket-status-icon";
import { DatabaseUnavailableError } from "@/lib/db";
import { money, relativeDateLabel } from "@/lib/format";
import { orderImageUrl } from "@/lib/order-images";
import { listOrdersForUser } from "@/lib/order-store";
import type { Order, OrderStatus } from "@/lib/orders";
import { SEED_ORDERS, SEED_ORDERS_NOTE } from "@/lib/seed-orders";
import { SUBSCRIPTION_PLAN_NAME, listSubscriptionPaymentsForOwner, subscriptionPeriodLabel, type SubscriptionPayment } from "@/lib/subscription-payments";
import { currentUser } from "@/lib/session";
import { defaultTicketStore, type TicketStatus } from "@/lib/tickets";

export const metadata: Metadata = { title: "Order History · Charsi" };

/**
 * Order History, split out of /account (spec §38.2), with the §32 polish:
 * purchases and sales in their own sections, relative dates, and the demo
 * rows clearly marked below the real ones.
 */
export default async function OrderHistoryPage() {
  const user = await currentUser();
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
            <AccountMenu />
          </div>
        ) : (
          <OrderHistoryBody userId={user.id} />
        )}
      </main>
    </div>
  );
}

async function OrderHistoryBody({ userId }: { userId: string }) {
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

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Server subscriptions · {planPayments.length}</h3>
        {planPayments.length > 0 ? (
          <SubscriptionRows payments={planPayments} />
        ) : (
          <p className="text-sm text-[#b3a694]">No plan payments yet — your server&apos;s $19/month charges and renewals will show here, with a receipt for each.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Demo orders · {SEED_ORDERS.length}</h3>
        <p className="mb-3 text-xs text-[#b3a694]">{SEED_ORDERS_NOTE}</p>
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
