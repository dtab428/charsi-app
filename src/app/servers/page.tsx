import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { DatabaseUnavailableError } from "@/lib/db";
import { categoryLabel, listStorefronts, resolveCategories } from "@/lib/guild-config";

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

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Server storefronts</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Every Discord server on Charsi rails gets its own branded store. One marketplace, per-server storefronts — not walled gardens.{" "}
            <Link href="/servers/join" className="text-[#ecd0ab] hover:underline">
              Add your server →
            </Link>
          </p>
        </div>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : servers.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
            No server storefronts yet.{" "}
            <Link href="/servers/join" className="text-[#ecd0ab] hover:underline">
              Be the first to add your server.
            </Link>
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {servers.map((server) => (
              <Link key={server.guildId} href={`/servers/${server.guildId}`} className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 hover:border-white/25">
                <div className="flex items-center gap-3">
                  {server.branding.iconUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={server.branding.iconUrl} alt="" className="h-10 w-10 rounded-xl object-cover" />
                  ) : null}
                  <span className="font-serif text-xl leading-tight">{server.name}</span>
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
