import type { Metadata } from "next";
import Link from "next/link";
import { AccountMenu, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { DatabaseUnavailableError } from "@/lib/db";
import { money, relativeDateLabel } from "@/lib/format";
import { listOrdersForUser } from "@/lib/order-store";
import type { Order } from "@/lib/orders";
import { SEED_ORDERS, SEED_ORDERS_NOTE } from "@/lib/seed-orders";
import { currentUser } from "@/lib/session";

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

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Purchases</h3>
        {purchases.length > 0 ? (
          <OrderRows orders={purchases} />
        ) : (
          <p className="text-sm text-[#b3a694]">No purchases yet.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Sales</h3>
        {sales.length > 0 ? (
          <OrderRows orders={sales} />
        ) : (
          <p className="text-sm text-[#b3a694]">No sales yet.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Demo orders</h3>
        <p className="mb-3 text-xs text-[#b3a694]">{SEED_ORDERS_NOTE}</p>
        <OrderRows orders={SEED_ORDERS} />
      </section>
    </div>
  );
}

function OrderRows({ orders }: { orders: Order[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {orders.map((order) => (
        <li key={order.id}>
          <Link
            href={`/account/orders/${order.id}`}
            className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg px-2 py-1 text-sm hover:bg-white/5"
          >
            <span className="text-[#f3ecdf]">
              {order.cardName} · {order.printLabel}{" "}
              <span className="text-[#b3a694]">
                {order.role === "sold" ? "sold" : "bought"} · {relativeDateLabel(order.date)}
              </span>
            </span>
            <span className="flex items-baseline gap-3">
              <span className="text-xs text-[#b3a694]">{order.status}</span>
              <span className="font-serif text-lg text-[#f3ecdf]">{money(order.priceCents / 100, "USD")}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
