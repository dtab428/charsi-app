import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { ChannelName } from "@/components/channel-name";
import { PokeballIcon } from "@/components/charsi-icons";
import { DatabaseSetupNotice, ListingGrid } from "@/components/listings";
import { ServerIcon } from "@/components/server-icon";
import { fetchGuildChannels } from "@/lib/discord-guild";
import { DatabaseUnavailableError } from "@/lib/db";
import { botInstallUrl, categoryLabel, getGuildConfig, listMonitoredChannels, resolveCategories, resolveStorefrontIconUrl, storefrontStyle } from "@/lib/guild-config";
import { listListingsPage, type ListingPage } from "@/lib/marketplace-store";
import { CTA_LINK_CLASS } from "@/lib/cta-link";

type Params = Promise<{ guildId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { guildId } = await params;
  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config) return { title: "Storefront · Charsi" };
  return {
    title: `${config.name} storefront · Charsi`,
    description: `Cards listed by members of ${config.name} on Charsi — ${resolveCategories(config).map(categoryLabel).join(", ")}.`,
  };
}

/**
 * Per-server storefront (slice 11, spec §16.3): a branded store page for
 * one enlisted server — banner, icon, colors, theme — showing that
 * server's live listings. It is a per-server view over the same listings
 * data as /listings (same rows, same ListingGrid), not a second
 * marketplace, and it is for ALL members, not mods-only. Listings are
 * crawlable server-rendered HTML (spec §19.3 web visibility).
 */
export default async function StorefrontPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { guildId } = await params;
  const query = await searchParams;
  const pageParam = Number.parseInt(Array.isArray(query.page) ? (query.page[0] ?? "") : (query.page ?? ""), 10);
  const pageNumber = Number.isSafeInteger(pageParam) && pageParam > 0 ? pageParam : 1;

  let config: Awaited<ReturnType<typeof getGuildConfig>> = null;
  let page: ListingPage | null = null;
  let unconfigured = false;
  try {
    config = await getGuildConfig(guildId);
    if (config && config.enabled && config.storefrontEnabled) {
      page = await listListingsPage({ guildId, status: "active" }, pageNumber, 20);
    }
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  if (!config || !config.enabled || !config.storefrontEnabled) notFound();

  const categories = resolveCategories(config);
  const iconUrl = await resolveStorefrontIconUrl(config);
  const style = storefrontStyle(config.branding);
  const baseHref = `/servers/${config.guildId}`;
  // The channels the bot reads, by name (My servers flow, Dan Dec 25):
  // the scrape opt-in, live — so anyone opening the storefront can see
  // exactly where its listings come from. Best-effort: when Discord
  // cannot be reached the section falls back to the channel ids.
  const monitored = await listMonitoredChannels(guildId).catch(() => []);
  const readChannels = monitored.filter((channel) => channel.enabled);
  const readNames = new Map((await fetchGuildChannels(guildId).catch(() => [])).map((channel) => [channel.id, channel.name]));

  return (
    <div className="min-h-screen" style={style}>
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div aria-hidden="true" className="h-1 w-full rounded-full" style={{ backgroundColor: "var(--store-primary, #d4a574)" }} />
        {config.branding.bannerUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={config.branding.bannerUrl} alt="" className="h-36 w-full rounded-2xl object-cover sm:h-48" />
        ) : null}
        {/* Storefront hero: a pure vertical stack at every width — the
            icon, the title, the description, the chips, and the pills
            each take the full width, nothing shares a line with
            anything. The old `flex flex-wrap` row put the "All
            listings" pill on the same line as the icon + title column:
            the pill's content width (~240px) fit beside the icon, so
            the flexible text column was starved to ~30px — the
            description wrapped one word per line and the unbreakable
            title overflowed under the pill (Dan's Dec 25 screenshots,
            01:15am on "dan's server 2" and 04:04am on the "Charsi"
            server). The first stack attempt kept icon + title in one
            row; this one does not, so no server name, however long,
            can ever squeeze or collide again. */}
        <div className="flex flex-col gap-4">
          <ServerIcon name={config.name} iconUrl={iconUrl} className="h-16 w-16 shrink-0 rounded-2xl text-2xl" />
          <h1 className="break-words font-serif text-4xl leading-none tracking-tight sm:text-5xl">{config.name}</h1>
          <p className="text-sm text-[#b3a694]">
            A Charsi storefront — cards listed by members of this Discord server. Prices are in USD.
          </p>
          <div className="flex flex-wrap gap-2">
            {categories.map((category) => (
              <span key={category} className="rounded-full border border-white/15 px-2.5 py-1 text-xs text-[#ecd0ab]">
                {categoryLabel(category)}
              </span>
            ))}
            <span className="rounded-full border border-white/15 px-2.5 py-1 text-xs text-[#b3a694]">{config.vertical}</span>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Link href={`/listings?guild=${config.guildId}`} className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-center text-sm text-[#ecd0ab] sm:w-auto">
              All listings in the marketplace →
            </Link>
            <Link href={`/servers/digests/${config.guildId}`} className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-center text-sm text-[#ecd0ab] sm:w-auto">
              This server’s digest →
            </Link>
          </div>
        </div>
        {config.botRemovedAt ? (
          <p className="rounded-2xl border border-amber-400/40 bg-amber-950/40 p-4 text-sm text-amber-200">
            The Charsi bot isn&apos;t in this server right now — new posts aren&apos;t being read. The stakeholder can{" "}
            <a href={botInstallUrl(config.guildId)} target="_blank" rel="noreferrer" className="underline">
              re-add the bot
            </a>{" "}
            to bring it back.
          </p>
        ) : null}
        <section aria-label="Channels Charsi reads" className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
          <h2 className="text-sm font-medium text-[#ecd0ab]">Channels Charsi reads</h2>
          <p className="mt-1 text-sm text-[#b3a694]">
            {readChannels.length > 0 ? (
              <>
                The bot reads trade posts from:{" "}
                {readChannels.map((channel, index) => (
                  <span key={channel.channelId}>
                    {index > 0 ? ", " : null}
                    <ChannelName name={readNames.get(channel.channelId) ?? channel.channelId} channelId={channel.channelId} kind={channel.kind} />
                  </span>
                ))}
                .
              </>
            ) : (
              "The bot isn't reading any channels here yet — the stakeholder picks them in the storefront settings."
            )}
          </p>
        </section>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : page && page.total > 0 ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-[#b3a694]">
              {page.total} {page.total === 1 ? "listing" : "listings"}
              {page.totalPages > 1 ? ` · page ${page.page} of ${page.totalPages}` : ""}
            </p>
            <ListingGrid listings={page.items} />
            {page.totalPages > 1 ? (
              <nav aria-label="Storefront pages" className="flex items-center gap-3 text-sm">
                {page.page > 1 ? (
                  <Link href={`${baseHref}?page=${page.page - 1}`} className={CTA_LINK_CLASS}>
                    ← Prev
                  </Link>
                ) : null}
                {page.page < page.totalPages ? (
                  <Link href={`${baseHref}?page=${page.page + 1}`} className={CTA_LINK_CLASS}>
                    Next →
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
            <PokeballIcon className="size-10 shrink-0 text-[#d4a574]" label="No listings yet" />
            <p>
              Nothing listed from this server yet. Members list cards from their collection, or post in the server&apos;s trade channels and the bot drafts a listing.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
