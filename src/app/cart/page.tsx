import type { Metadata } from "next";
import { SiteHeader } from "@/components/account-menu";
import { CartPage } from "@/components/cart-page";

export const metadata: Metadata = { title: "Cart · Charsi" };

/**
 * Cart (Dec 25): the cart lives in the browser (localStorage), so the
 * page itself is a client component — this wrapper only carries the
 * title and the header. Checkout is test mode only until the live
 * flip: Stripe opens a test Checkout page and no real money moves.
 */
export default function CartRoute() {
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Cart</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Review what you’re buying — each seller checks out separately, and you pay the subtotal with no buyer-side markup.</p>
        </div>
        <CartPage />
      </main>
    </div>
  );
}
