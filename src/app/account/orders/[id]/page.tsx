import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { OrderDetails, OrderNotFound } from "@/components/order-details";
import { getOrderById } from "@/lib/orders";
import { currentUser } from "@/lib/session";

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
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <Link href="/account/orders" className="text-sm text-[#d4a574] hover:underline">
            ← Order history
          </Link>
          <h1 className="mt-2 font-serif text-4xl leading-none tracking-tight sm:text-5xl">Order details</h1>
        </div>
        {order ? <OrderDetails order={order} /> : <OrderNotFound />}
        {order ? (
          <p className="text-sm text-[#b3a694]">
            Something wrong with this order?{" "}
            <Link href={`/support/tickets?order=${order.id}`} className="text-[#ecd0ab] hover:underline">
              Get help with this order →
            </Link>
          </p>
        ) : null}
      </main>
    </div>
  );
}
