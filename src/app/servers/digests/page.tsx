import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { DatabaseUnavailableError } from "@/lib/db";
import { listStorefronts } from "@/lib/guild-config";

export const metadata: Metadata = { title: "Server digests · Charsi" };

/**
 * Server digests — nav home (§38.4, §27 / slice 24).
 *
 * The digest itself is NOT built (slice 24, queued): this page is the
 * nav home the digest needs, listing every registered server with its
 * digest state marked honestly as coming, and a link into that server's
 * listings in the meantime. It must never present a digest that does
 * not exist.
 */
export default async function ServerDigestsPage() {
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
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Server digests</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            The week in each server, in one digest — top listings, fresh posts, and what sold. Digests are coming with slice 24; until then, each server below links to its live listings.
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
          <ul className="flex flex-col gap-4">
            {servers.map((server) => (
              <li key={server.guildId} className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-serif text-xl leading-tight">{server.name}</span>
                  <span className="rounded-full border border-white/15 px-2.5 py-1 text-xs text-[#b3a694]">Digest coming — slice 24</span>
                </div>
                <p className="mt-2 text-sm">
                  <Link href={`/servers/${server.guildId}`} className="text-[#ecd0ab] hover:underline">
                    See this server’s listings →
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
