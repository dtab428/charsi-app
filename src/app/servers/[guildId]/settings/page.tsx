import type { Metadata } from "next";
import Link from "next/link";
import { Check, Download, Plus, Save, Trash2, X } from "lucide-react";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { ChannelName } from "@/components/channel-name";
import { PaymentMethodPicker } from "@/components/payment-method-picker";
import { BillingModeBadge } from "@/components/billing-mode-badge";
import { Tooltip } from "@/components/tooltip";
import { backfillSummary, listBackfillRuns, type BackfillRun } from "@/lib/discord-backfill";
import { fetchGuildChannels, fetchGuildMember } from "@/lib/discord-guild";
import { billingStateLabel } from "@/lib/billing-state-label";
import { canManageServer, getGuildConfig, listMonitoredChannels } from "@/lib/guild-config";
import { listSavedPaymentMethods, type SavedPaymentMethod } from "@/lib/saved-payment-methods";
import { firstChargeDateLabel } from "@/lib/server-subscription";
import { currentUser } from "@/lib/session";
import { stripePublishableKey, stripeStatus } from "@/lib/stripe";
import { CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Storefront settings · Charsi" };

const FIELD = "w-full rounded-lg border border-white/10 bg-[#1c1814] px-2.5 py-2 text-sm text-[#f3ecdf]";
const LABEL = "mb-1 block text-xs font-medium tracking-wide text-[#b3a694] uppercase";

/**
 * Storefront settings (slice 11): the stakeholder who enlisted the
 * server manages branding and monitored channels — staff roles do not
 * manage (Dec 25 final model: only the stakeholder). Custom domain is
 * a paid-tier feature — later, not here. Plan & billing lives here too
 * (migration 039): the stakeholder can cancel the $19/month plan at
 * the end of its paid period, with a confirm step that says plainly
 * what happens next. The Cancel plan action is unmissable — a
 * full-width danger button, not a small link (Dan Dec 25, ~03:50am).
 * Saved cards live here too (migration 043): add, remove, set
 * default. Removing the server (unenlist, from My servers) is the
 * separate, immediate path — it ends the plan at once and removes all
 * of the server's content.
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
  const stripe = stripeStatus();
  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config || !config.enabled || !config.storefrontEnabled) notFound();
  const member = user ? await fetchGuildMember(guildId, user.id).catch(() => null) : null;
  const canManage = user ? canManageServer(user.id, config, member?.roles ?? null) : false;
  const channels = canManage ? await listMonitoredChannels(guildId).catch(() => []) : [];
  // Channel names for the monitored list and the backfill checklist
  // (My servers flow): raw ids are unreadable. Best-effort — an
  // unreadable channel still shows its id.
  const channelNames = new Map<string, string>();
  if (canManage) {
    for (const channel of await fetchGuildChannels(guildId).catch(() => [])) channelNames.set(channel.id, channel.name);
  }
  const backfillRuns: BackfillRun[] = canManage ? await listBackfillRuns(guildId).catch(() => []) : [];
  // Saved cards for the Plan & billing section (migration 043).
  let savedCards: SavedPaymentMethod[] = [];
  if (canManage && user) {
    savedCards = await listSavedPaymentMethods(user.id).catch(() => []);
  }
  const publishableKey = stripePublishableKey();
  const firstChargeDate = firstChargeDateLabel();
  const saved = query.saved === "1";
  const subscriptionDone = query.subscription === "done";
  const error = typeof query.error === "string" ? query.error : null;
  const cancelled = query.cancelled === "1";
  const confirmCancel = query.cancel === "confirm";
  // The date a cancel takes effect: the stored cancel_at once
  // canceling, else the current period end Stripe reported, else the
  // honest fallback — the end of the current paid period, no date.
  const cancelEndRaw = config.cancelAt ?? config.currentPeriodEnd;
  const cancelEndDate = cancelEndRaw ? new Date(cancelEndRaw) : null;
  const cancelEndLabel =
    cancelEndDate && !Number.isNaN(cancelEndDate.getTime())
      ? cancelEndDate.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
      : "the end of the current paid period";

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
        {subscriptionDone ? (
          <p className="rounded-lg border border-white/10 bg-[#1c1814] p-3 text-sm text-[#ecd0ab]">
            Subscription set up — the $19/month subscription is in place (30-day trial, then $19/month).
          </p>
        ) : null}
        {cancelled ? (
          <p className="rounded-lg border border-white/10 bg-[#1c1814] p-3 text-sm text-[#ecd0ab]">
            Plan cancelled — your storefront stays live until {cancelEndLabel}. The $19/month stops after that.
          </p>
        ) : null}
        {error ? <p className="rounded-lg border border-white/10 bg-[#1c1814] p-3 text-sm text-[#e8a0a0]">{error}</p> : null}
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-white/10 bg-[#1c1814] p-4">
            <p className="text-sm">Sign in with Discord to manage this storefront.</p>
            <Link href="/api/auth/discord" className={CTA_LINK_PRIMARY_CLASS}>
              Sign in with Discord →
            </Link>
          </div>
        ) : !canManage ? (
          <p className="rounded-2xl border border-white/10 bg-[#1c1814] p-4 text-sm">
            Only the stakeholder who enlisted this server can manage it. If you enlisted it, make sure you signed in with the Discord
            account that did.
          </p>
        ) : (
          <>
            <section
              className={
                stripe === "test"
                  ? "flex flex-col gap-3 rounded-2xl border border-red-400/60 bg-[#1c1814] p-4"
                  : "flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814] p-4"
              }
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-serif text-2xl">Plan &amp; billing</h2>
                <BillingModeBadge stripe={stripe} />
              </div>
              {/* IA slice 5 (§4.4): the fee math lives in the "Plan pricing"
                  tooltip on the billing line, not as a visible paragraph —
                  same wording, one tap away. The "members use the site
                  free" line that used to sit under it rides in the same
                  tooltip, so it isn't lost either. */}
              <p className="text-sm text-[#b3a694]">
                <span className="text-[#f3ecdf]">{billingStateLabel(config)}</span>{" "}
                <Tooltip label="Plan pricing">
                  $19/month + 2% per sale (seller pays, ~5% total with Stripe). Members use the site free, and paid perks come later —
                  roles and the Seller badge are never sold to individual users.
                </Tooltip>
              </p>
              <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
                <h3 className="text-sm font-medium text-[#ecd0ab]">Payment method</h3>
                <p className="text-sm text-[#b3a694]">
                  The card on file for this plan — it is charged $19/month from the end of the trial, and it is the card the
                  subscription renews on. Charsi never sees the number, only the last 4 digits.
                </p>
                {config.billingStatus === "pilot" ? (
                  <p className="text-sm text-[#b3a694]">No plan to charge yet — the card is picked in the subscription setup below.</p>
                ) : (
                  <PaymentMethodPicker publishableKey={publishableKey} initialCards={savedCards} mode="manage" />
                )}
              </div>
              {config.billingStatus === "active" || config.billingStatus === "past_due" ? (
                confirmCancel ? (
                  <div className="rounded-xl border border-white/10 p-3">
                    <p className="text-sm font-medium text-[#f3ecdf]">Cancel this plan?</p>
                    <p className="mt-1 text-sm text-[#b3a694]">
                      Your storefront stays live until {cancelEndLabel}. After that the storefront goes inactive, the $19/month stops,
                      and the server&apos;s content is removed — its listings leave the marketplace and its digests are deleted. Nothing
                      is charged for cancelling. You can re-enlist anytime from the join flow, as a fresh server.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <form method="post" action={`/api/servers/${config.guildId}/subscription/cancel`}>
                        <button type="submit" className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                          <X className="size-4 shrink-0" aria-hidden />
                          Yes, cancel my plan
                        </button>
                      </form>
                      <Link href={`/servers/${config.guildId}/settings`} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-sm text-[#f3ecdf]">
                        <Check className="size-4 shrink-0" aria-hidden />
                        Keep my plan
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1 border-t border-white/10 pt-3">
                    <Link
                      href={`/servers/${config.guildId}/settings?cancel=confirm`}
                      className="rounded-lg border border-red-400/70 px-3 py-2.5 text-center text-sm font-medium text-red-300 hover:bg-red-400/10"
                    >
                      Cancel plan
                    </Link>
                    <p className="text-center text-xs text-[#b3a694]">Your storefront stays live until the end of the current paid period.</p>
                  </div>
                )
              ) : null}
              {config.billingStatus === "canceling" ? (
                <p className="text-sm text-[#b3a694]">
                  Your plan ends on {cancelEndLabel}. The $19/month stops after that — no further charge. When it ends, the
                  server&apos;s content is removed — its listings leave the marketplace and its digests are deleted. You can re-enlist
                  anytime from the join flow, as a fresh server.
                </p>
              ) : null}
              {config.billingStatus === "pilot" ? (
                <form method="post" action={`/api/servers/${config.guildId}/subscription`} className="flex flex-col gap-3 border-t border-white/10 pt-3">
                  <input type="hidden" name="returnTo" value={`/servers/${config.guildId}/settings`} />
                  <h3 className="text-sm font-medium text-[#ecd0ab]">Set up the $19/month subscription</h3>
                  <p className="text-sm text-[#f3ecdf]">
                    The free 30-day pilot needs a card on file before it starts — pick a saved card or add a new one below.
                  </p>
                  <p className="text-sm text-[#b3a694]">
                    {stripe === "test"
                      ? `Nothing is charged until ${firstChargeDate}. Billing starts automatically then — $19/month — unless you cancel before.`
                      : "Set up the plan now so billing starts when the pilot ends — no live payment until live keys are connected."}
                  </p>
                  <PaymentMethodPicker publishableKey={publishableKey} initialCards={savedCards} mode="pick" submitLabel="Set up the $19/month subscription" />
                </form>
              ) : null}
              {config.billingStatus === "cancelled" ? (
                <p className="text-sm text-[#b3a694]">
                  This plan is cancelled, and the server&apos;s content was removed when it ended. Re-enlist anytime from{" "}
                  <Link href={`/servers/join?step=3&guild=${config.guildId}`} className="text-[#ecd0ab] hover:underline">
                    the join flow
                  </Link>
                  .
                </p>
              ) : null}
              {config.billingStatus !== "pilot" ? (
                <p className="text-sm">
                  <Link href="/account/orders" className={CTA_LINK_CLASS}>
                    View plan payments →
                  </Link>
                </p>
              ) : null}
            </section>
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
              <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                <Save className="size-4 shrink-0" aria-hidden />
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
                        <ChannelName name={channelNames.get(channel.channelId) ?? channel.channelId} channelId={channel.channelId} kind={channel.kind} />
                        <form method="post" action={`/api/servers/${config.guildId}/settings`}>
                          <input type="hidden" name="removeChannels" value={channel.channelId} />
                          <button type="submit" className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 text-xs hover:underline">
                            <Trash2 className="size-3.5 shrink-0" aria-hidden />
                            Remove
                          </button>
                        </form>
                      </li>
                    ))}
                </ul>
              )}
              <form method="post" action={`/api/servers/${config.guildId}/settings`} className="flex gap-2">
                <input name="addChannel" inputMode="numeric" pattern="[0-9]{17,20}" required placeholder="Channel id to add" aria-label="Channel id to add" className={FIELD} />
                <button type="submit" className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                  <Plus className="size-4 shrink-0" aria-hidden />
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
                            <ChannelName name={channelNames.get(channel.channelId) ?? channel.channelId} channelId={channel.channelId} kind={channel.kind} />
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
                  <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                    <Download className="size-4 shrink-0" aria-hidden />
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
