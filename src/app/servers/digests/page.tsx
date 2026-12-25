import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Store } from "lucide-react";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { ServerIcon } from "@/components/server-icon";
import { DatabaseUnavailableError } from "@/lib/db";
import { listStorefronts, resolveStorefrontIconUrl } from "@/lib/guild-config";
import { formatPeriodRange, periodLabel } from "@/lib/server-digest";
import { getLatestDigestAny } from "@/lib/server-digest-store";

export const metadata: Metadata = { title: "Server digests · Charsi" };

/**
 * Server digests — nav home (§38.4, §27 / slice 24).
 *
 * One row per registered server: its latest digest (daily, weekly or
 * monthly — whichever generated most recently), with a link into the
 * per-server digest page for the full text, highlights, archive and
 * content search. A server with no digest yet says so honestly — a
 * digest only exists once the server has posts or listings to
 * summarize, and it never presents a digest that does not exist.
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

  const digests = new Map<string, Awaited<ReturnType<typeof getLatestDigestAny>>>();
  const icons = new Map<string, string | null>();
  if (!unconfigured) {
    await Promise.all(
      servers.map(async (server) => {
        const digest = await getLatestDigestAny(server.guildId).catch(() => null);
        digests.set(server.guildId, digest);
        icons.set(server.guildId, await resolveStorefrontIconUrl(server).catch(() => null));
      }),
    );
  }

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Server digests</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            The week in each server, in one digest — top listings, fresh posts, and what sold. Digests are generated
            daily, weekly, and monthly from each server’s own posts, and every claim links back to the Discord
            message behind it.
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
            {servers.map((server) => {
              const digest = digests.get(server.guildId);
              return (
                <li key={server.guildId} className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <ServerIcon name={server.name} iconUrl={icons.get(server.guildId) ?? null} className="h-10 w-10 rounded-xl text-xl" />
                      <span className="font-serif text-xl leading-tight">{server.name}</span>
                    </span>
                    {digest ? (
                      <span className="rounded-full border border-white/15 px-2.5 py-1 text-xs text-[#b3a694]">
                        {periodLabel(digest.period)} · {formatPeriodRange(digest.periodStart, digest.periodEnd)}
                      </span>
                    ) : (
                      <span className="rounded-full border border-white/15 px-2.5 py-1 text-xs text-[#b3a694]">
                        No digest yet
                      </span>
                    )}
                  </div>
                  {digest ? (
                    <p className="mt-2 line-clamp-3 text-sm text-[#d8cfc2]">{digest.summary}</p>
                  ) : (
                    <p className="mt-2 text-sm text-[#b3a694]">
                      Nothing to summarize yet — the next digest appears once this server has posts or listings.
                    </p>
                  )}
                  <p className="mt-2 text-sm">
                    <Link
                      href={`/servers/digests/${server.guildId}`}
                      className="inline-flex items-center gap-1 text-[#ecd0ab] hover:underline"
                    >
                      {digest ? "Read the digest" : "See this server’s digest page"}
                      <ArrowRight className="size-4 shrink-0" aria-hidden />
                    </Link>{" "}
                    <span className="text-[#b3a694]">·</span>{" "}
                    <Link
                      href={`/servers/${server.guildId}`}
                      className="inline-flex items-center gap-1 text-[#ecd0ab] hover:underline"
                    >
                      <Store className="size-4 shrink-0" aria-hidden />
                      See this server’s listings
                    </Link>
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </div>
  );
}
