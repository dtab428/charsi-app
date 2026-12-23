import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { SERVER_CATEGORIES, SERVER_PER_SALE_BPS, SERVER_SUBSCRIPTION_MONTHLY_CENTS, botInstallUrl } from "@/lib/guild-config";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Add your server · Charsi" };

const FIELD = "w-full rounded-lg border border-white/10 bg-[#1c1814] px-2.5 py-2 text-sm text-[#f3ecdf]";
const LABEL = "mb-1 block text-xs font-medium tracking-wide text-[#b3a694] uppercase";

/**
 * Owner sign-up page (slice 11, spec §26 A1) — the destination slice 25's
 * landing-page "Add Charsi to your server" CTA points at. A Discord
 * server owner joins the network here:
 *   1. Install the bot in the server (owner OAuth, via the bot's own
 *      authorize URL — the bot joins that way, never via an invite link).
 *   2. Submit the server id + categories. Declared categories win over
 *      auto-detection; with none declared, Charsi detects them from the
 *      server's channel names.
 *   3. The storefront goes live immediately; billing is a free 30-day
 *      pilot, then $19/mo + 2% per sale paid by the seller, + Stripe
 *      ~2.9% + 30¢ — about 5% total on a sale. The server owner pays
 *      ONLY the $19/month subscription, never the per-sale cut.
 *      Members use the site free, and paid perks come later. No
 *      payment is collected here (slice 12).
 */
export default async function JoinServerPage() {
  const user = await currentUser();
  const monthlyDollars = (SERVER_SUBSCRIPTION_MONTHLY_CENTS / 100).toFixed(0);
  const perSalePercent = (SERVER_PER_SALE_BPS / 100).toFixed(0);

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Add your server</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Turn your Discord server into a marketplace. Your members&apos; trade posts become listings, and your server gets a branded
            storefront on Charsi — free for 30 days, then ${monthlyDollars}/month + {perSalePercent}% per sale, paid by the seller,
            plus Stripe ~2.9% + 30¢ (about 5% total on a sale — on $100, about $3.20 Stripe + $2.00 Charsi = ~$5.20). The server owner
            pays only the ${monthlyDollars}/month subscription, never the per-sale cut. Your members use the site free, and paid perks
            come later.
          </p>
        </div>
        <ol className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm">
          <li>
            <strong className="text-[#ecd0ab]">1. Install the bot.</strong> You need Manage Server in the server. The bot reads your
            opted-in sell/trade channels and answers price and listing questions.
          </li>
          <li>
            <strong className="text-[#ecd0ab]">2. Sign up below.</strong> Only the server owner can enlist a server — Charsi checks
            ownership with Discord before the storefront goes live.
          </li>
          <li>
            <strong className="text-[#ecd0ab]">3. Opt channels in.</strong> After sign-up, pick which channels the bot listens to from the
            storefront settings. A server that never opts a channel in is never read.
          </li>
        </ol>
        {!user ? (
          <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm">
            Sign in with Discord first — the account you sign in with must own the server.{" "}
            <Link href="/api/auth/discord" className="text-[#ecd0ab] hover:underline">
              Sign in with Discord →
            </Link>
          </p>
        ) : (
          <form method="post" action="/api/servers" className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#1c1814] p-4">
            <p className="text-sm text-[#b3a694]">
              Signing up as <span className="text-[#f3ecdf]">{user.name}</span>.
            </p>
            <div>
              <label htmlFor="join-guild" className={LABEL}>
                Discord server id
              </label>
              <input
                id="join-guild"
                name="guildId"
                inputMode="numeric"
                pattern="[0-9]{17,20}"
                required
                placeholder="e.g. 1169678288780804176"
                className={FIELD}
              />
              <p className="mt-1 text-xs text-[#b3a694]">
                Right-click the server in Discord with Developer Mode on → Copy Server ID. Then{" "}
                <a href={botInstallUrl()} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                  install the Charsi bot
                </a>{" "}
                in that server first if you have not already.
              </p>
            </div>
            <fieldset>
              <legend className={LABEL}>Categories — pick what your server sells</legend>
              <p className="mb-2 text-xs text-[#b3a694]">Leave them all blank and Charsi detects them from your channel names. What you pick here wins.</p>
              <div className="flex flex-wrap gap-2">
                {SERVER_CATEGORIES.map((category) => (
                  <label key={category.id} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 px-2.5 py-1 text-sm">
                    <input type="checkbox" name="categories" value={category.id} className="accent-[#d4a574]" />
                    {category.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <button type="submit" className="rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
              Enlist my server
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
