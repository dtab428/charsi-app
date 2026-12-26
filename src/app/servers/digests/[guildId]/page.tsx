import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Search, Store } from "lucide-react";
import { SiteHeader } from "@/components/account-menu";
import { DigestRefreshButton } from "@/components/digest-refresh-button";
import { DatabaseSetupNotice } from "@/components/listings";
import { ServerIcon } from "@/components/server-icon";
import { DatabaseUnavailableError } from "@/lib/db";
import { fetchGuildMember } from "@/lib/discord-guild";
import { canManageServer, getGuildConfig, isCharsiAdmin, resolveStorefrontIconUrl } from "@/lib/guild-config";
import { formatPeriodRange, getOrGenerateDigest, periodLabel } from "@/lib/server-digest";
import {
  discordMessageUrl,
  getDigest,
  listDigests,
  searchDiscordContent,
  snowflakeTime,
  type DigestPeriod,
} from "@/lib/server-digest-store";
import { currentUser } from "@/lib/session";
import { CTA_LINK_CLASS } from "@/lib/cta-link";

type Params = Promise<{ guildId: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

const PERIODS: DigestPeriod[] = ["daily", "weekly", "monthly"];

function asPeriod(value: string | string[] | undefined): DigestPeriod {
  const first = Array.isArray(value) ? value[0] : value;
  return first === "daily" || first === "monthly" ? first : "weekly";
}

function asStart(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first && /^\d{4}-\d{2}-\d{2}$/.test(first) ? first : null;
}

function asQuery(value: string | string[] | undefined): string {
  const first = Array.isArray(value) ? value[0] : value;
  return (first ?? "").trim().slice(0, 100);
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { guildId } = await params;
  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config) return { title: "Server digest · Charsi" };
  return {
    title: `${config.name} digest · Charsi`,
    description: `The happenings in ${config.name} — new listings, sales, and firsts, summarized from the server's own posts.`,
  };
}

/**
 * One server's digest (spec §27 / slice 24): the latest digest for the
 * chosen cadence, its archive, and content search over what was said
 * in the server.
 *
 * The digest shown is the latest *complete* window (yesterday / last
 * week / last month). When none is stored yet, the page generates it
 * on demand — one Gemini call, bounded by the digest's UNIQUE, so the
 * daily cron and this backfill can never double-generate. A quiet
 * window (no messages, no listings) stores nothing and the page says
 * so instead of showing an empty digest.
 */
export default async function ServerDigestPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { guildId } = await params;
  const query = await searchParams;
  const period = asPeriod(query.period);
  const start = asStart(query.start);
  const searchText = asQuery(query.q);

  let config: Awaited<ReturnType<typeof getGuildConfig>> = null;
  let unconfigured = false;
  try {
    config = await getGuildConfig(guildId);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  if (unconfigured) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <DatabaseSetupNotice />
        </main>
      </div>
    );
  }
  if (!config) notFound();

  const digest = start
    ? await getDigest(guildId, period, start).catch(() => null)
    : await getOrGenerateDigest(guildId, period, config.name).catch(() => null);
  const archive = await listDigests(guildId, period, 12).catch(() => []);
  const searchResults = searchText ? await searchDiscordContent(guildId, searchText, 20).catch(() => []) : [];
  const iconUrl = await resolveStorefrontIconUrl(config).catch(() => null);

  // The "Check again" button is for the server's owner / staff / the
  // Charsi admin only — everyone else reads the digest as-is. The
  // refresh route enforces the same check again before regenerating.
  let canRefresh = false;
  const viewer = await currentUser().catch(() => null);
  if (viewer) {
    const member = await fetchGuildMember(guildId, viewer.id).catch(() => null);
    canRefresh = canManageServer(viewer.id, config, member?.roles ?? null) || isCharsiAdmin(viewer.id);
  }

  const baseHref = `/servers/digests/${guildId}`;
  const periodHref = (next: DigestPeriod): string => `${baseHref}?period=${next}`;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <p className="text-sm">
            <Link href="/servers/digests" className={CTA_LINK_CLASS}>
              ← All server digests
            </Link>
          </p>
          <div className="mt-2 flex items-center gap-3">
            <ServerIcon name={config.name} iconUrl={iconUrl} className="h-16 w-16 rounded-2xl text-2xl" />
            <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">{config.name}</h1>
          </div>
          <p className="mt-2 text-sm text-[#b3a694]">
            The happenings in this server, summarized from its own posts — new listings, sales, and firsts. Every
            claim links back to the Discord message behind it.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {PERIODS.map((next) => (
              <Link
                key={next}
                href={periodHref(next)}
                aria-current={next === period ? "page" : undefined}
                className={
                  next === period
                    ? "rounded-full bg-[#ecd0ab] px-3 py-1 text-xs font-semibold text-black"
                    : "rounded-full border border-white/15 px-3 py-1 text-xs text-[#b3a694] hover:text-white"
                }
              >
                {periodLabel(next)}
              </Link>
            ))}
            <Link
              href={`/servers/${guildId}`}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-xs text-[#b3a694] hover:text-white"
            >
              <Store className="size-4 shrink-0" aria-hidden />
              See this server’s listings
            </Link>
            {canRefresh && !start ? <DigestRefreshButton guildId={guildId} period={period} /> : null}
          </div>
        </div>

        {digest ? (
          <section className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-serif text-2xl leading-tight">
                {periodLabel(period)} digest · {formatPeriodRange(digest.periodStart, digest.periodEnd)}
              </h2>
              <span className="text-xs text-[#b3a694]">
                {digest.stats.messages} messages · {digest.stats.newListings} new listings · {digest.stats.soldListings}{" "}
                sold
              </span>
            </div>
            <p className="mt-3 text-sm leading-relaxed">{digest.summary}</p>

            {digest.highlights.length > 0 ? (
              <div className="mt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#b3a694]">Highlights</h3>
                <ul className="mt-2 flex flex-col gap-3">
                  {digest.highlights.map((highlight, index) => {
                    const href =
                      highlight.messageId && highlight.channelId
                        ? discordMessageUrl(guildId, highlight.channelId, highlight.messageId)
                        : null;
                    return (
                      <li key={`${highlight.messageId ?? highlight.title}-${index}`} className="rounded-xl border border-white/10 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full border border-[#ecd0ab]/40 px-2 py-0.5 text-[11px] text-[#ecd0ab]">
                            {highlight.kind === "first-ever" ? "First ever" : highlight.kind === "top-sale" ? "Top sale" : highlight.kind === "top-listing" ? "Top listing" : "Notable"}
                          </span>
                          <span className="font-semibold text-sm">{highlight.title}</span>
                        </div>
                        <p className="mt-1 text-sm text-[#d8cfc2]">{highlight.detail}</p>
                        {href ? (
                          <p className="mt-1 text-xs">
                            <a href={href} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                              See the original post in Discord →
                            </a>
                            {highlight.authorName ? <span className="text-[#b3a694]"> · {highlight.authorName}</span> : null}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {digest.notes.length > 0 ? (
              <div className="mt-5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#b3a694]">Needs verification</h3>
                <ul className="mt-2 flex flex-col gap-2">
                  {digest.notes.map((note, index) => {
                    const href =
                      note.messageId && note.channelId
                        ? discordMessageUrl(guildId, note.channelId, note.messageId)
                        : null;
                    return (
                      <li key={`${note.messageId ?? note.text}-${index}`} className="text-sm text-[#d8cfc2]">
                        {note.text}{" "}
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer" className="text-xs text-[#ecd0ab] hover:underline">
                            Check the post →
                          </a>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1 text-xs text-[#b3a694]">
                  These are flags, not fact-checks — the digest never presents a doubtful claim as true.
                </p>
              </div>
            ) : null}
          </section>
        ) : (
          <section className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
            No activity in this server {period === "daily" ? "yesterday" : period === "weekly" ? "last week" : "last month"} — nothing to digest yet.
            The next {periodLabel(period).toLowerCase()} digest appears once the server has posts or listings.
          </section>
        )}

        <section className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 sm:p-6">
          <h2 className="font-serif text-2xl leading-tight">Search what was said</h2>
          <p className="mt-1 text-sm text-[#b3a694]">
            Content search — posts, discussions, callouts — with a link back to each message.
          </p>
          <form method="get" action={baseHref} className="mt-3 flex gap-2">
            <input type="hidden" name="period" value={period} />
            <label className="sr-only" htmlFor="digest-search">
              Search this server’s posts
            </label>
            <input
              id="digest-search"
              name="q"
              type="search"
              defaultValue={searchText}
              placeholder="e.g. Gold Star Espeon"
              className="min-w-0 flex-1 rounded-xl border border-white/15 bg-transparent px-3 py-2 text-sm placeholder:text-[#b3a694]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#ecd0ab] px-4 py-2 text-sm font-semibold text-black"
            >
              <Search className="size-4 shrink-0" aria-hidden />
              Search
            </button>
          </form>
          {searchText ? (
            searchResults.length === 0 ? (
              <p className="mt-3 text-sm text-[#b3a694]">Nothing in this server mentions “{searchText}”.</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-3">
                {searchResults.map((result) => {
                  const posted = snowflakeTime(result.messageId);
                  return (
                    <li key={result.messageId} className="rounded-xl border border-white/10 p-3">
                      <p className="text-sm">{result.messageText.slice(0, 300)}</p>
                      <p className="mt-1 text-xs text-[#b3a694]">
                        {result.authorName ?? "Discord user"}
                        {posted ? ` · ${posted.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}{" "}
                        ·{" "}
                        <a href={result.messageUrl} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                          Open in Discord →
                        </a>
                      </p>
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}
        </section>

        {archive.length > 1 ? (
          <section>
            <h2 className="font-serif text-2xl leading-tight">Archive</h2>
            <ul className="mt-3 flex flex-col gap-2">
              {archive.map((entry) => (
                <li key={`${entry.period}-${entry.periodStart}`} className="rounded-xl border border-white/10 bg-[#1c1814] px-3 py-2 text-sm">
                  <Link href={`${baseHref}?period=${period}&start=${entry.periodStart}`} className="text-[#ecd0ab] hover:underline">
                    {formatPeriodRange(entry.periodStart, entry.periodEnd)}
                  </Link>
                  <span className="text-[#b3a694]">
                    {" "}
                    · {entry.stats.messages} messages · {entry.stats.newListings} new listings
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
