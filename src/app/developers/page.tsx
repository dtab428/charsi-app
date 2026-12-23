import type { Metadata } from "next";
import { headers } from "next/headers";
import { SiteHeader } from "@/components/account-menu";
import { DeveloperTools } from "@/components/developer-tools";

export const metadata: Metadata = { title: "Developers · Charsi" };

/**
 * Developers page (slice 16, spec §16.3): the Buy button embed, the
 * public REST API, and webhooks — one page, in the order a seller
 * uses them. UI direction (spec §31): Cosmo's "Your site. Cosmo's
 * checkout" structure (embed snippet → API curl examples → webhook
 * events), simplified to plain language and one page instead of a
 * docs maze. No branding, copy, or assets copied from any reference.
 */
export default async function DevelopersPage() {
  const headerList = await headers();
  const host = headerList.get("host") ?? "charsi-app.vercel.app";
  const proto = headerList.get("x-forwarded-proto") ?? "https";
  const origin = `${proto}://${host}`;

  const embedSnippet = `<!-- once per page -->\n<script src="${origin}/buy.js" async></script>\n\n<!-- anywhere you want a button -->\n<div data-charsi-buy data-listing="LISTING_ID"></div>`;

  const apiSnippet = `# Create a checkout for a listing (your API key acts as you, the seller)\ncurl -X POST ${origin}/api/v1/checkouts \\\n  -H "Authorization: Bearer ck_…" \\\n  -H "Content-Type: application/json" \\\n  -d '{"listingId": "LISTING_ID", "buyerId": "BUYER_DISCORD_ID"}'\n\n# Confirm the payment once the buyer pays\ncurl -X POST ${origin}/api/v1/checkouts/ORDER_ID/confirm \\\n  -H "Authorization: Bearer ck_…"\n\n# Read an order or a listing\ncurl ${origin}/api/v1/orders/ORDER_ID -H "Authorization: Bearer ck_…"\ncurl ${origin}/api/v1/listings/LISTING_ID -H "Authorization: Bearer ck_…"`;

  const webhookSnippet = `// Verify a webhook: HMAC-SHA256 over "timestamp.body"\nimport { createHmac, timingSafeEqual } from "node:crypto";\n\nconst signature = req.headers["x-charsi-signature"]; // "sha256=…"\nconst timestamp = req.headers["x-charsi-timestamp"];\nconst body = JSON.stringify(req.body); // the raw body, as received\nconst expected = "sha256=" + createHmac("sha256", secret)\n  .update(timestamp + "." + body).digest("hex");\nconst ok = timingSafeEqual(Buffer.from(expected), Buffer.from(signature));`;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Developers</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Sell Charsi listings on any website. The Buy button needs no key; the API and webhooks use the keys below. Test mode only — no real money moves.
          </p>
        </div>

        <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
          <h2 className="font-serif text-2xl">Buy button</h2>
          <p className="mt-1 text-sm text-[#b3a694]">
            Paste two lines on any page. The button shows the listing&apos;s price and seller, and opens the Charsi listing page — the buyer signs in with Discord there and pays through Charsi&apos;s existing checkout. No key to leak, no second checkout to maintain. A sold listing renders as &ldquo;Sold&rdquo;, never a dead button.
          </p>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-black/40 p-3 text-xs leading-relaxed text-[#f3ecdf]">{embedSnippet}</pre>
        </section>

        <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
          <h2 className="font-serif text-2xl">REST API</h2>
          <p className="mt-1 text-sm text-[#b3a694]">
            Create a checkout, confirm the payment, read the order or listing — the same checkout the web app runs. 60 requests per minute per key. The buyer is identified by their Discord user id; the key identifies you, the seller, and an order is only visible to its own seller.
          </p>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-black/40 p-3 text-xs leading-relaxed text-[#f3ecdf]">{apiSnippet}</pre>
        </section>

        <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
          <h2 className="font-serif text-2xl">Webhooks</h2>
          <p className="mt-1 text-sm text-[#b3a694]">
            Charsi posts a signed event to your URL for every sale, renewal, and cancellation. Deliveries retry twice (after 5 minutes, then 30) and failures are kept on record — nothing is silently dropped.
          </p>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            <li className="rounded-xl border border-white/10 p-3">
              <code className="font-semibold text-[#f3ecdf]">sale.completed</code>
              <span className="text-[#b3a694]"> — a Charsi order flipped to paid. Fired once per order, even if Stripe redelivers the webhook.</span>
            </li>
            <li className="rounded-xl border border-white/10 p-3">
              <code className="font-semibold text-[#f3ecdf]">subscription.renewed</code>
              <span className="text-[#b3a694]"> — a server subscription payment cleared. Recorded only; Charsi never creates a charge here.</span>
            </li>
            <li className="rounded-xl border border-white/10 p-3">
              <code className="font-semibold text-[#f3ecdf]">subscription.cancelled</code>
              <span className="text-[#b3a694]"> — a server subscription was cancelled. Recorded only.</span>
            </li>
          </ul>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-black/40 p-3 text-xs leading-relaxed text-[#f3ecdf]">{webhookSnippet}</pre>
        </section>

        <DeveloperTools />
      </main>
    </div>
  );
}
