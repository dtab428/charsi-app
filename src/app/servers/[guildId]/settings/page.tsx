import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { backfillSummary, listBackfillRuns, type BackfillRun } from "@/lib/discord-backfill";
import { fetchGuildMember } from "@/lib/discord-guild";
import { billingLabel, canManageServer, getGuildConfig, listMonitoredChannels } from "@/lib/guild-config";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Storefront settings · Charsi" };

const FIELD = "w-full rounded-lg border border-white/10 bg-[#1c1814] px-2.5 py-2 text-sm text-[#f3ecdf]";
const LABEL = "mb-1 block text-xs font-medium tracking-wide text-[#b3a694] uppercase";

/**
 * Storefront settings (slice 11): the server owner and its mods manage
 * branding and monitored channels. Custom domain is a paid-tier feature
 * — later, not here. Billing is shown, never edited here (slice 12).
 */
export default async function StorefrontSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ guildId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { guildId } = await params;
  const query = await searchParams;
  const user = await currentUser();
  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config || !config.enabled || !config.storefrontEnabled) notFound();
  const member = user ? await fetchGuildMember(guildId, user.id).catch(() => null) : null;
  const canManage = user ? canManageServer(user.id, config, member?.roles ?? null) : false;
  const channels = canManage ? await listMonitoredChannels(guildId).catch(() => []) : [];
  const backfillRuns: BackfillRun[] = canManage ? await listBackfillRuns(guildId).catch(() => []) : [];
  const saved = query.saved === "1";
  const error = typeof query.error === "string" ? query.error : null;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Storefront settings</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            {config.name} ·{" "}
            <Link href={`/servers/${config.guildId}`} className="text-[#ecd0ab] hover:underline">
              View the storefront →
            </Link>
          </p>
        </div>
        {saved ? <p className="rounded-lg border border-white/10 bg-[#1c1814] p-3 text-sm text-[#ecd0ab]">Settings saved.</p> : null}
        {error ? <p className="rounded-lg border border-white/10 bg-[#1c1814] p-3 text-sm text-[#e8a0a0]">{error}</p> : null}
        {!user ? (
          <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm">
            Sign in with Discord to manage this storefront.{" "}
            <Link href="/api/auth/discord" className="text-[#ecd0ab] hover:underline">
              Sign in with Discord →
            </Link>
          </p>
        ) : !canManage ? (
          <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm">
            Only the server owner or a staff role can manage this storefront. If you are the owner, make sure you signed in with the
            Discord account that owns the server.
          </p>
        ) : (
          <>
            <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm text-[#b3a694]">
              Billing: <span className="text-[#f3ecdf]">{billingLabel(config)}</span> Billing is set at the server level — members use
              the site free, and paid perks come later. Set up or change the subscription from{" "}
              <Link href={`/servers/join?step=4&guild=${config.guildId}`} className="text-[#ecd0ab] hover:underline">
                the join flow
              </Link>
              .
            </p>
            <form method="post" action={`/api/servers/${config.guildId}/settings`} className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#1c1814] p-4">
              <div>
                <label htmlFor="settings-banner" className={LABEL}>
                  Banner image URL
                </label>
                <input id="settings-banner" name="bannerUrl" type="url" defaultValue={config.branding.bannerUrl ?? ""} placeholder="https://…" className={FIELD} />
              </div>
              <div>
                <label htmlFor="settings-icon" className={LABEL}>
                  Icon image URL
                </label>
                <input id="settings-icon" name="iconUrl" type="url" defaultValue={config.branding.iconUrl ?? ""} placeholder="https://…" className={FIELD} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="settings-primary" className={LABEL}>
                    Primary color
                  </label>
                  <input id="settings-primary" name="primaryColor" defaultValue={config.branding.primaryColor ?? ""} placeholder="#d4a574" className={FIELD} />
                </div>
                <div>
                  <label htmlFor="settings-accent" className={LABEL}>
                    Accent color
                  </label>
                  <input id="settings-accent" name="accentColor" defaultValue={config.branding.accentColor ?? ""} placeholder="#ecd0ab" className={FIELD} />
                </div>
              </div>
              <div>
                <label htmlFor="settings-theme" className={LABEL}>
                  Theme
                </label>
                <select id="settings-theme" name="theme" defaultValue={config.branding.theme ?? ""} className={FIELD}>
                  <option value="">Default</option>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </div>
              <p className="text-xs text-[#b3a694]">Leave a field blank to clear it. Only https image URLs and #rrggbb colors are kept.</p>
              <button type="submit" className="rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                Save branding
              </button>
            </form>
            <section className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814] p-4">
              <h2 className="font-serif text-2xl">Monitored channels</h2>
              <p className="text-sm text-[#b3a694]">
                The bot only reads channels listed here. A server that never opts a channel in is never read.
              </p>
              {channels.filter((channel) => channel.enabled).length === 0 ? (
                <p className="text-sm text-[#b3a694]">No channels opted in yet.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {channels
                    .filter((channel) => channel.enabled)
                    .map((channel) => (
                      <li key={channel.channelId} className="flex items-center justify-between gap-2 text-sm">
                        <span className="font-mono text-xs">{channel.channelId}</span>
                        <span className="text-[#b3a694]">{channel.kind}</span>
                        <form method="post" action={`/api/servers/${config.guildId}/settings`}>
                          <input type="hidden" name="removeChannels" value={channel.channelId} />
                          <button type="submit" className="rounded-lg border border-white/15 px-2 py-1 text-xs hover:underline">
                            Remove
                          </button>
                        </form>
                      </li>
                    ))}
                </ul>
              )}
              <form method="post" action={`/api/servers/${config.guildId}/settings`} className="flex gap-2">
                <input name="addChannel" inputMode="numeric" pattern="[0-9]{17,20}" required placeholder="Channel id to add" aria-label="Channel id to add" className={FIELD} />
                <button type="submit" className="shrink-0 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                  Add channel
                </button>
              </form>
            </section>
            <section className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814] p-4">
              <h2 className="font-serif text-2xl">Import past posts</h2>
              <p className="text-sm text-[#b3a694]">
                Charsi listens to new posts from now on. Import recent posts from an opted-in channel and they become draft listings
                through the same pipeline — no-price posts become Best Offer drafts, and a post already imported is never drafted
                twice. Past posts import in small batches on the regular pull, so a big channel takes a while.
              </p>
              {channels.filter((channel) => channel.enabled).length === 0 ? (
                <p className="text-sm text-[#b3a694]">Opt a channel in above first.</p>
              ) : (
                <form method="post" action={`/api/servers/${config.guildId}/backfill`} className="flex flex-col gap-3">
                  <fieldset>
                    <legend className={LABEL}>Channels</legend>
                    <div className="flex flex-col gap-1.5">
                      {channels
                        .filter((channel) => channel.enabled)
                        .map((channel) => (
                          <label key={channel.channelId} className="flex cursor-pointer items-center gap-2 text-sm">
                            <input type="checkbox" name="channelIds" value={channel.channelId} className="accent-[#d4a574]" />
                            <span className="font-mono text-xs">{channel.channelId}</span>
                            <span className="text-[#b3a694]">{channel.kind}</span>
                          </label>
                        ))}
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend className={LABEL}>How far back</legend>
                    <div className="flex flex-col gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <input type="radio" name="windowDays" value="7" defaultChecked className="accent-[#d4a574]" />
                        Last 7 days
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <input type="radio" name="windowDays" value="30" className="accent-[#d4a574]" />
                        Last 30 days
                      </label>
                    </div>
                  </fieldset>
                  <button type="submit" className="rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                    Import past posts
                  </button>
                </form>
              )}
              {backfillRuns.length > 0 ? (
                <ul className="flex flex-col gap-1 text-sm text-[#b3a694]">
                  {backfillRuns.map((run) => (
                    <li key={run.id}>
                      <span className="font-mono text-xs">{run.channelId}</span> — last {run.windowDays} days: {backfillSummary(run)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
