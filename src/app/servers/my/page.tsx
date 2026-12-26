import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChannelName } from "@/components/channel-name";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { ServerIcon } from "@/components/server-icon";
import { Tooltip } from "@/components/tooltip";
import { billingStateLabel } from "@/lib/billing-state-label";
import { fetchGuildChannels, fetchGuildPresence } from "@/lib/discord-guild";
import { DatabaseUnavailableError } from "@/lib/db";
import {
  botInstallUrl,
  clearBotRemoved,
  enlistDateLabel,
  getGuildConfig,
  GuildNotFoundError,
  listMonitoredChannels,
  listServersOwnedBy,
  markBotRemoved,
  NotManagerError,
  resolveStorefrontIconUrl,
  unenlistServer,
  type GuildConfig,
} from "@/lib/guild-config";
import { listSharedServers, removeSharedServer } from "@/lib/seller-loop";
import { getSellerUsername } from "@/lib/seller-username";
import { currentUser } from "@/lib/session";
import { CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "My servers · Charsi" };

export const dynamic = "force-dynamic";

/**
 * My servers (Dan Dec 25 ~3:52pm): the one place to see the servers
 * YOU enlisted — the old "Add your server" page doubled as the
 * existing-servers list, which is why Dan could not find this flow.
 * Each server shows its stakeholder, enlist date, subscription
 * status, and the channels the bot is reading, by name, live. Only
 * the stakeholder sees a server here as manageable; servers the
 * viewer is merely in list read-only below.
 *
 * Unsubscribe is a real unsubscribe with a confirmation screen
 * (below): only the stakeholder, and it states exactly what happens
 * — storefront dark, billing ends, the bot leaves the Discord
 * server, ALL of the server's content is removed. The bot-kicked
 * state is marked here too: if Discord says the bot is no longer in
 * the guild, the server shows "Bot removed" instead of listing as
 * live, with a re-add link.
 */

/** Unsubscribe a server the caller enlisted (§38.2, §35): stakeholder-only, via the confirm screen. */
async function unsubscribeServer(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/servers/my?unsubscribe-error=signin");
  const guildId = String(formData.get("guild_id") ?? "");
  if (!guildId) redirect("/servers/my?unsubscribe-error=missing");
  try {
    const { removed, botLeft } = await unenlistServer(guildId, user.id, null);
    if (!removed) redirect("/servers/my?unsubscribed=error");
    redirect(botLeft ? "/servers/my?unsubscribed=1" : "/servers/my?unsubscribed=1&bot=still-there");
  } catch (error) {
    if (error instanceof NotManagerError) redirect("/servers/my?unsubscribe-error=not-stakeholder");
    if (error instanceof GuildNotFoundError) redirect("/servers/my?unsubscribe-error=not-found");
    throw error;
  }
}

/** Leave a shared server on Charsi: removes only the caller's own membership row — the server itself is untouched.
 * The stakeholder can never take this path: if the caller enlisted the server, the only way out is
 * Unsubscribe (which cancels billing, removes content, and makes the bot leave). A stakeholder who
 * member-left would keep paying $19/mo for a server that still lists them as gone — exactly the
 * live repro, Dan Dec 25 ~4:44pm. */
async function leaveServer(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/servers/my?left=error");
  const guildId = String(formData.get("guild_id") ?? "");
  if (!guildId) redirect("/servers/my?left=error");
  const config = await getGuildConfig(guildId).catch(() => null);
  if (config?.ownerId === user.id) redirect("/servers/my?leave-error=stakeholder");
  const removed = await removeSharedServer(user.id, guildId);
  redirect(`/servers/my?left=${removed ? "1" : "error"}`);
}

type OwnedServerView = {
  config: GuildConfig;
  iconUrl: string | null;
  channels: { id: string; name: string; kind: string }[];
  botRemoved: boolean;
};

export default async function MyServersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const unsubscribeId = typeof query.unsubscribe === "string" ? query.unsubscribe : "";
  const unsubscribed = query.unsubscribed === "1";
  const botStillThere = query.bot === "still-there";
  const alreadyEnlisted = typeof query.alreadyEnlisted === "string" ? query.alreadyEnlisted : "";
  const left = query.left === "1";
  const leaveId = typeof query.leave === "string" ? query.leave : "";
  const leaveError = typeof query["leave-error"] === "string" ? query["leave-error"] : "";
  const unsubscribeError = typeof query["unsubscribe-error"] === "string" ? query["unsubscribe-error"] : "";

  const user = await currentUser();
  if (!user) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">My servers</h1>
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-white/10 bg-[#1c1814] p-4">
            <p className="text-sm text-[#b3a694]">Sign in with Discord to see the servers you enlisted.</p>
            <Link href="/api/auth/discord?next=%2Fservers%2Fmy" className={CTA_LINK_PRIMARY_CLASS}>
              Sign in with Discord →
            </Link>
          </div>
        </main>
      </div>
    );
  }

  let unconfigured = false;
  let owned: GuildConfig[] = [];
  try {
    owned = await listServersOwnedBy(user.id);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }

  // Per-server live detail: the channels the bot reads (by name) and
  // whether the bot is still in the guild. A presence check that says
  // the bot is gone stamps the row (markBotRemoved) so the server
  // stays marked even when the page is not the one looking; a check
  // that says the bot is back clears a stale stamp.
  const ownedViews: OwnedServerView[] = [];
  for (const config of owned) {
    const monitored = await listMonitoredChannels(config.guildId).catch(() => []);
    const enabled = monitored.filter((channel) => channel.enabled);
    const names = new Map((await fetchGuildChannels(config.guildId).catch(() => [])).map((channel) => [channel.id, channel.name]));
    const presence = await fetchGuildPresence(config.guildId).catch(() => "unknown" as const);
    let botRemoved = config.botRemovedAt !== null;
    if (presence === "not-in" && !botRemoved) {
      await markBotRemoved(config.guildId).catch(() => false);
      botRemoved = true;
    } else if (presence === "in" && botRemoved) {
      await clearBotRemoved(config.guildId).catch(() => false);
      botRemoved = false;
    }
    ownedViews.push({
      config,
      iconUrl: await resolveStorefrontIconUrl({ guildId: config.guildId, branding: config.branding }).catch(() => null),
      channels: enabled.map((channel) => ({ id: channel.channelId, name: names.get(channel.channelId) ?? channel.channelId, kind: channel.kind })),
      botRemoved,
    });
  }

  // Servers the viewer is in but did not enlist: read-only rows.
  let shared: Awaited<ReturnType<typeof listSharedServers>> = [];
  try {
    const allShared = await listSharedServers(user.id);
    const ownedIds = new Set(owned.map((server) => server.guildId));
    shared = allShared.filter((server) => !ownedIds.has(server.guildId));
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }

  // Who enlisted each shared server (role clarity, Dec 25): the member
  // rows must name the stakeholder and the enlist date, not just say
  // "You're in this server". A server with no recorded stakeholder
  // (grandfathered test server) says so plainly.
  const sharedStakeholders = new Map<string, { handle: string | null; addedAt: string }>();
  for (const server of shared) {
    const config = await getGuildConfig(server.guildId).catch(() => null);
    if (!config) continue;
    const handle = config.ownerId ? ((await getSellerUsername(config.ownerId).catch(() => null)) ?? "another member") : null;
    sharedStakeholders.set(server.guildId, { handle, addedAt: config.addedAt });
  }

  // The unsubscribe confirm screen: only for a server this user
  // enlisted. A crafted ?unsubscribe= for someone else's server
  // renders nothing here, and the server action re-checks ownership.
  let unsubscribeTarget: GuildConfig | null = null;
  if (unsubscribeId) {
    const config = await getGuildConfig(unsubscribeId).catch(() => null);
    if (config?.enabled && config.ownerId === user.id) unsubscribeTarget = config;
  }

  // The member-leave confirm screen: only for a server the viewer is
  // in but did NOT enlist. Leaving never fires on the first tap any
  // more (live repro, Dan Dec 25 ~4:44pm) — this screen states
  // exactly what leaving does, and the server action re-checks the
  // stakeholder gate. A crafted ?leave= for an owned server renders
  // nothing here.
  let leaveTarget: { guildId: string; name: string } | null = null;
  if (leaveId) {
    const sharedTarget = shared.find((server) => server.guildId === leaveId);
    if (sharedTarget) {
      const config = await getGuildConfig(leaveId).catch(() => null);
      if (!config || config.ownerId !== user.id) leaveTarget = sharedTarget;
    }
  }

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">My servers</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            The servers you enlisted on Charsi — who the stakeholder is, when each was enlisted, what the subscription is doing, and
            the channels the bot reads.
          </p>
          <div className="mt-3">
            <Link href="/servers/join" className={CTA_LINK_CLASS}>
              Enlist another server →
            </Link>
          </div>
        </div>

        {unsubscribed ? (
          <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm text-[#f3ecdf]" role="status">
            Server removed — its storefront is dark, the bot stopped reading it, billing ended, and all of its content was removed
            from Charsi.
            {botStillThere ? (
              <>
                {" "}
                The bot could not leave your Discord server on its own (Discord did not answer or the token is stale) — it is still
                a member there. Remove it from Discord yourself (Server Settings → Members), or leave it; Charsi will not read
                anything from it.
              </>
            ) : (
              <> The Charsi bot has left the server — check the member list to confirm it is gone.</>
            )}
          </p>
        ) : null}
        {alreadyEnlisted ? (
          <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm text-[#f3ecdf]" role="status">
            That server is already enlisted on Charsi — it shows below, and it can&apos;t be added again.
          </p>
        ) : null}
        {left ? (
          <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm text-[#f3ecdf]" role="status">
            Left that server on Charsi — your membership is gone; the server, its subscription, the bot, and its listings are
            untouched.
          </p>
        ) : null}
        {leaveError === "stakeholder" ? (
          <p className="rounded-2xl border border-red-400/40 bg-red-950/40 p-4 text-sm text-red-200" role="alert">
            You&apos;re the stakeholder of that server — leaving would only remove your membership while the $19/month subscription
            keeps billing. Unsubscribe it instead.
          </p>
        ) : null}
        {unsubscribeError ? (
          <p className="rounded-2xl border border-red-400/40 bg-red-950/40 p-4 text-sm text-red-200" role="alert">
            {unsubscribeError === "not-stakeholder"
              ? "Only the stakeholder who enlisted a server can unsubscribe it."
              : "Could not unsubscribe that server — try again."}
          </p>
        ) : null}

        {unsubscribeTarget ? (
          <section className="rounded-2xl border border-red-400/40 bg-red-950/40 p-4" aria-label={`Unsubscribe ${unsubscribeTarget.name}`}>
            <h2 className="text-base font-medium text-red-200">Unsubscribe {unsubscribeTarget.name}?</h2>
            <p className="mt-2 text-sm text-red-200/90">This removes the server from Charsi, and it can&apos;t be undone:</p>
            <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-sm text-red-200/90">
              <li>The $19/month subscription ends — billing stops, no further charges.</li>
              <li>The storefront goes dark immediately — no one can browse or buy from it.</li>
              <li>The Charsi bot leaves your Discord server — check the member list after to confirm it is gone.</li>
              <li>All of this server&apos;s content is removed from Charsi — its listings leave the marketplace and its digests are deleted.</li>
            </ul>
            <p className="mt-2 text-sm text-red-200/90">
              Re-enlisting later starts over as a brand-new server with a fresh 30-day pilot — nothing is restored.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <form action={unsubscribeServer}>
                <input type="hidden" name="guild_id" value={unsubscribeTarget.guildId} />
                <button type="submit" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-red-400 px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-red-300">
                  Unsubscribe {unsubscribeTarget.name} — remove everything
                </button>
              </form>
              <Link href="/servers/my" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10">
                Keep it
              </Link>
            </div>
          </section>
        ) : null}

        {leaveTarget ? (
          <section className="rounded-2xl border border-white/10 bg-[#1c1814] p-4" aria-label={`Leave ${leaveTarget.name}`}>
            <h2 className="text-base font-medium text-[#f3ecdf]">Leave {leaveTarget.name}?</h2>
            <p className="mt-2 text-sm text-[#b3a694]">This removes only YOUR membership on Charsi — and nothing else:</p>
            <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-sm text-[#b3a694]">
              <li>The server stays enlisted, and its subscription keeps billing.</li>
              <li>The Charsi bot stays in the Discord server and keeps reading its channels.</li>
              <li>The server&apos;s listings stay live, and its other members are untouched.</li>
            </ul>
            <p className="mt-2 text-sm text-[#b3a694]">
              If you are the stakeholder and meant to cancel the subscription, leave is the wrong action — unsubscribe the server
              instead.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <form action={leaveServer}>
                <input type="hidden" name="guild_id" value={leaveTarget.guildId} />
                <button type="submit" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                  Leave {leaveTarget.name}
                </button>
              </form>
              <Link href="/servers/my" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10">
                Stay
              </Link>
            </div>
          </section>
        ) : null}

        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : ownedViews.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
            <p>You haven&apos;t enlisted a server yet.</p>
            <Link href="/servers/join" className={CTA_LINK_PRIMARY_CLASS}>
              Enlist your first server →
            </Link>
          </div>
        ) : (
          <section className="flex flex-col gap-4" aria-label="Servers you enlisted">
            <h2 className="text-base font-medium">Servers you enlisted</h2>
            <ul className="flex flex-col gap-3">
              {ownedViews.map(({ config, iconUrl, channels, botRemoved }) => (
                <li key={config.guildId} className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
                  <div className="flex items-center gap-3">
                    <ServerIcon name={config.name} iconUrl={iconUrl} className="h-10 w-10 rounded-xl text-xl" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-[#f3ecdf]">{config.name}</p>
                      <p className="mt-0.5 text-xs text-[#b3a694]">
                        Stakeholder: you · Enlisted {enlistDateLabel(config.addedAt)}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-white/15 px-2 py-0.5 text-xs text-[#ecd0ab]">Stakeholder</span>
                  </div>
                  {/* IA slice 5 (§4.4): the fee math lives in the "Plan
                      pricing" tooltip on the billing line, not as a
                      visible paragraph — same wording, one tap away. */}
                  <p className="mt-3 text-sm text-[#b3a694]">
                    {billingStateLabel(config)}{" "}
                    <Tooltip label="Plan pricing">$19/mo + 2% per sale (seller pays, ~5% total with Stripe).</Tooltip>
                  </p>
                  {botRemoved ? (
                    <p className="mt-2 rounded-lg border border-amber-400/40 bg-amber-950/40 p-3 text-sm text-amber-200">
                      The Charsi bot isn&apos;t in this server any more — new posts aren&apos;t being read and the storefront is not live
                      until it&apos;s back.{" "}
                      <a href={botInstallUrl(config.guildId)} target="_blank" rel="noreferrer" className="underline">
                        Re-add the bot →
                      </a>
                    </p>
                  ) : (
                    <p className="mt-2 text-sm text-[#b3a694]">
                      {channels.length > 0 ? (
                        <>
                          Bot live — reading:{" "}
                          {channels.map((channel, index) => (
                            <span key={channel.id}>
                              {index > 0 ? ", " : null}
                              <ChannelName name={channel.name} channelId={channel.id} kind={channel.kind} />
                            </span>
                          ))}
                        </>
                      ) : (
                        "Bot live — not reading any channels yet."
                      )}{" "}
                      <Link href={`/servers/${config.guildId}/settings`} className="text-[#ecd0ab] hover:underline">
                        Change channels in settings →
                      </Link>
                    </p>
                  )}
                  <p className="mt-2 flex flex-wrap gap-3 text-sm">
                    <Link href={`/servers/${config.guildId}`} className="text-[#ecd0ab] hover:underline">
                      View storefront →
                    </Link>
                    <Link href={`/servers/${config.guildId}/settings`} className="text-[#ecd0ab] hover:underline">
                      Server settings
                    </Link>
                    <Link href={`/servers/my?unsubscribe=${config.guildId}`} className="text-[#ecd0ab] hover:underline">
                      Unsubscribe
                    </Link>
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {shared.length > 0 ? (
          <section className="flex flex-col gap-4" aria-label="Servers you're in">
            <h2 className="text-base font-medium">Servers you&apos;re in</h2>
            <p className="text-sm text-[#b3a694]">
              These servers are enlisted by someone else — you can see them here, but only their stakeholder can manage or remove
              them.
            </p>
            <ul className="flex flex-col gap-3">
              {shared.map((server) => {
                const stakeholder = sharedStakeholders.get(server.guildId);
                return (
                  <li key={server.guildId} className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-[#f3ecdf]">{server.name}</p>
                        <p className="mt-0.5 text-xs text-[#b3a694]">
                          {stakeholder?.handle
                            ? `Enlisted by ${stakeholder.handle} on ${enlistDateLabel(stakeholder.addedAt)}`
                            : stakeholder
                              ? "No stakeholder is recorded for this server (enlisted before stakeholder tracking)"
                              : "You're in this server"}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-white/15 px-2 py-0.5 text-xs text-[#ecd0ab]">Member</span>
                    </div>
                    <p className="mt-2 text-xs text-[#b3a694]">
                      You&apos;re a member — only the stakeholder can manage billing or remove this server.
                    </p>
                    <p className="mt-2 flex flex-wrap gap-3 text-sm">
                      <Link href={`/servers/${server.guildId}`} className="text-[#ecd0ab] hover:underline">
                        View storefront →
                      </Link>
                      <Link href={`/servers/my?leave=${server.guildId}`} className="text-[#ecd0ab] hover:underline">
                        Leave this server →
                      </Link>
                    </p>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
