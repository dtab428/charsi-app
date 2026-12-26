import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { ServerIcon } from "@/components/server-icon";
import { DatabaseUnavailableError } from "@/lib/db";
import { categoryLabel, listStorefronts, resolveCategories, resolveStorefrontIconUrl } from "@/lib/guild-config";
import { CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Server storefronts · Charsi" };

/**
 * Storefront directory (slice 11): every enlisted server's branded store,
 * in one place. Each card links to that server's storefront.
 */
export default async function ServersPage() {
  let servers: Awaited<ReturnType<typeof listStorefronts>> = [];
  let unconfigured = false;
  try {
    servers = await listStorefronts();
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  // The server's real Discord avatar first, else a custom branding icon,
  // else a letter tile — resolved up front so the cards never render a
  // bare name.
  const serversWithIcons = await Promise.all(
    servers.map(async (server) => ({ server, iconUrl: await resolveStorefrontIconUrl(server) })),
  );

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Server storefronts</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Every Discord server on Charsi rails gets its own branded store. One marketplace, per-server storefronts — not walled gardens.
          </p>
          <div className="mt-3">
            <Link href="/servers/join" className={CTA_LINK_CLASS}>
              Add your server →
            </Link>
          </div>
        </div>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : servers.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
            <p>No server storefronts yet.</p>
            <Link href="/servers/join" className={CTA_LINK_PRIMARY_CLASS}>
              Be the first to add your server.
            </Link>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {serversWithIcons.map(({ server, iconUrl }) => (
              <Link key={server.guildId} href={`/servers/${server.guildId}`} className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 hover:border-white/25">
                <div className="flex items-center gap-3">
                  <ServerIcon name={server.name} iconUrl={iconUrl} className="h-10 w-10 rounded-xl text-xl" />
                  <span className="font-serif text-xl leading-tight">{server.name}</span>
                  {server.botRemovedAt ? (
                    <span className="ml-auto shrink-0 rounded-full border border-amber-400/40 bg-amber-950/40 px-2 py-0.5 text-xs text-amber-200">Bot removed</span>
                  ) : null}
                </div>
                <p className="mt-3 text-sm text-[#b3a694]">{resolveCategories(server).map(categoryLabel).join(" · ")}</p>
              </Link>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
