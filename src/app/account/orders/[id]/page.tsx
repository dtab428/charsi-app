import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { OrderDetails, OrderNotFound } from "@/components/order-details";
import { TicketStatusIcon } from "@/components/ticket-status-icon";
import { CTA_LINK_CLASS } from "@/lib/cta-link";
import { getOrderById } from "@/lib/orders";
import { currentUser } from "@/lib/session";
import { defaultTicketStore } from "@/lib/tickets";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const user = await currentUser();
  const order = await getOrderById(id, user?.id);
  if (!order) return { title: "Order not found · Charsi" };
  return { title: `Order ${order.id} · ${order.cardName} · Charsi` };
}

export default async function OrderPage({ params }: { params: Params }) {
  const { id } = await params;
  const user = await currentUser();
  const order = await getOrderById(id, user?.id);
  // The reporter's open ticket for this order, if any — the bar
  // below links straight to it. A missing/unreachable ticket store
  // never breaks the order page; the bar just stays hidden.
  const openTicket =
    user && order ? await defaultTicketStore.findOpenForOrder(id, user.id).catch(() => null) : null;
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <Link href="/account/orders" className={CTA_LINK_CLASS}>
            ← Order history
          </Link>
          <h1 className="mt-2 font-serif text-4xl leading-none tracking-tight sm:text-5xl">Order details</h1>
        </div>
        {openTicket ? (
          <Link
            href={`/support/tickets?id=${openTicket.id}`}
            className="flex items-center gap-2 rounded-2xl border border-[#d4a574]/60 bg-[#d4a574]/10 px-4 py-3 text-sm text-[#f3ecdf] hover:bg-[#d4a574]/20"
          >
            <TicketStatusIcon status={openTicket.status} />
            <span className="min-w-0 flex-1 truncate">
              Support ticket open{openTicket.subject ? ` — ${openTicket.subject}` : ""}
            </span>
            <span className="shrink-0 text-[#ecd0ab]">View ticket →</span>
          </Link>
        ) : null}
        {order ? <OrderDetails order={order} /> : <OrderNotFound />}
        {order ? (
          openTicket ? (
            <p className="text-sm text-[#b3a694]">
              You have an open ticket for this order —{" "}
              <Link href={`/support/tickets?id=${openTicket.id}`} className="text-[#ecd0ab] hover:underline">
                View your open ticket →
              </Link>
            </p>
          ) : (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-[#b3a694]">Something wrong with this order?</p>
              <Link href={`/support/tickets?order=${order.id}`} className={CTA_LINK_CLASS}>
                Get help with this order →
              </Link>
            </div>
          )
        ) : null}
      </main>
    </div>
  );
}
