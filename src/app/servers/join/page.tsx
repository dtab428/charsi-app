import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Plus } from "lucide-react";
import { SiteHeader } from "@/components/account-menu";
import { PaymentMethodPicker } from "@/components/payment-method-picker";
import { BillingModeBadge } from "@/components/billing-mode-badge";
import { JoinChannels } from "@/components/join-channels";
import { Tooltip } from "@/components/tooltip";
import { backfillSummary, listBackfillRuns, type BackfillRun } from "@/lib/discord-backfill";
import { fetchGuildChannels } from "@/lib/discord-guild";
import { guildRoleLabel, listUserGuilds, manageableGuilds, userGuildIconUrl, type UserGuild } from "@/lib/discord-user-guilds";
import {
  alreadyEnlistedLine,
  billingLabel,
  botInstallUrl,
  getGuildConfig,
  listEnlistedByIds,
  listMonitoredChannels,
  pilotDaysRemaining,
  SERVER_CATEGORIES,
  SERVER_SUBSCRIPTION_MONTHLY_CENTS,
  SERVER_PER_SALE_BPS,
  TEST_SERVER_GUILD_ID,
  type GuildConfig,
} from "@/lib/guild-config";
import { getServerBilling } from "@/lib/server-billing";
import { getSellerUsername } from "@/lib/seller-username";
import { listSavedPaymentMethods, type SavedPaymentMethod } from "@/lib/saved-payment-methods";
import { firstChargeDateLabel, saleBreakdownLine } from "@/lib/server-subscription";
import { currentUser } from "@/lib/session";
import { stripePublishableKey, stripeStatus } from "@/lib/stripe";
import { CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Add your server · Charsi" };

const FIELD = "w-full rounded-lg border border-white/10 bg-[#1c1814] px-2.5 py-2 text-sm text-[#f3ecdf]";
const LABEL = "mb-1 block text-xs font-medium tracking-wide text-[#b3a694] uppercase";
const CARD = "rounded-2xl border border-white/10 bg-[#1c1814] p-4";
const BADGE_OWNER = "rounded-full bg-[#d4a574] px-2 py-0.5 text-xs font-medium text-[#1c1814]";
const BADGE_MANAGER = "rounded-full border border-white/15 px-2 py-0.5 text-xs text-[#b3a694]";

const STEPS = ["Sign in", "Pick your server", "Bot + channels", "Pilot + subscription"] as const;

/**
 * Owner sign-up, end to end (slice §35, spec §35) — the destination
 * slice 25's landing-page "Add Charsi to your server" CTA points at.
 * The route already existed (slice 11, PR #29); this slice reworks
 * the thin manual-id form into the stepped flow:
 *   1. Sign in with Discord.
 *   2. Pick a server from the user's own guilds — the snapshot taken
 *      at sign-in, owner or Manage Server only, each row labelled
 *      Owner or Manager in plain sight. Anyone in the server can
 *      enlist it (stakeholder model, Dec 25): whoever enlists and
 *      pays becomes the stakeholder, and only the stakeholder can
 *      manage or remove it — the bot-add step still needs someone
 *      with Manage Server.
 *   3. Authorize the bot into that server, pick categories, and opt
 *      in the sell/trade channels (the DB row is the opt-in, §15.5 —
 *      a channel with no row is never read). Channels that look like
 *      selling/trading are pre-checked (Dan Dec 25) — the owner opts
 *      out by unchecking; chat channels start unchecked. A saved
 *      choice always wins over the name guess. The checklist notices
 *      the bot's arrival itself (it polls bot-status and re-checks
 *      when the tab regains focus) — no reload after authorizing.
 *      Then enlist.
 *   4. Start the free 30-day pilot and set up the $19/month Stripe
 *      subscription — full price math on the page, never "just 2%",
 *      never "paid by the server" (the server owner pays only the
 *      $19/mo). The trial still takes a card (Dan Dec 25): pick a
 *      saved card or add a new one before the trial starts — nothing
 *      is charged until the first charge date, and billing starts
 *      automatically then unless cancelled. In test mode the setup
 *      runs against Stripe test keys; in pre-launch production (no
 *      live keys yet) it registers the plan for after the pilot
 *      instead — no live payment until live keys exist. Either way
 *      the page looks the same: the mode shows only as a small badge
 *      (+ red border in test mode), never as an "unavailable" wall.
 *      Secondary detail lives in tooltips.
 *
 * Server-driven steps via ?step= / ?guild=: no client state, and the
 * header + account page link straight in ("Add your server").
 * The "/" routing is untouched (signed-out → landing, signed-in →
 * Desk) and the landing page's routing gate is untouched.
 */
export default async function JoinServerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const stepParam = typeof query.step === "string" ? query.step : "";
  const guildParam = typeof query.guild === "string" ? query.guild : "";
  const error = typeof query.error === "string" ? query.error : "";
  const user = await currentUser();
  const monthlyDollars = (SERVER_SUBSCRIPTION_MONTHLY_CENTS / 100).toFixed(0);
  const perSalePercent = (SERVER_PER_SALE_BPS / 100).toFixed(0);

  // Step 1 when signed out; otherwise the step from the URL (default 2).
  const step = !user ? 1 : stepParam === "3" && guildParam ? 3 : stepParam === "4" && guildParam ? 4 : stepParam === "done" && guildParam ? 5 : 2;

  // Step 2 data: the user's manageable guilds + which are enlisted.
  // One query finds the enlisted ones (listEnlistedByIds); the full
  // config is read only for those, for the billing label. The
  // stakeholder's handle resolves best-effort for the grayed-out
  // line — "you" when the viewer enlisted it themselves.
  let manageable: UserGuild[] = [];
  let snapshotCount = 0;
  const enlistedById = new Map<string, GuildConfig>();
  const enlistedLineById = new Map<string, string>();
  if (user && step === 2) {
    const snapshot = await listUserGuilds(user.id).catch(() => []);
    snapshotCount = snapshot.length;
    manageable = manageableGuilds(snapshot);
    const enlistedRows = await listEnlistedByIds(manageable.map((guild) => guild.id)).catch(() => []);
    for (const row of enlistedRows) {
      const config = await getGuildConfig(row.guildId).catch(() => null);
      if (config?.enabled) {
        enlistedById.set(row.guildId, config);
        const stakeholder =
          row.ownerId === null ? null : row.ownerId === user.id ? "you" : ((await getSellerUsername(row.ownerId).catch(() => null)) ?? "another member");
        enlistedLineById.set(row.guildId, alreadyEnlistedLine(stakeholder, row.addedAt));
      }
    }
    // The grandfathered test server has no DB row until it is
    // enlisted for real — listEnlistedByIds cannot see it, so check
    // it directly instead of offering it as enlistable.
    if (!enlistedById.has(TEST_SERVER_GUILD_ID) && manageable.some((guild) => guild.id === TEST_SERVER_GUILD_ID)) {
      const config = await getGuildConfig(TEST_SERVER_GUILD_ID).catch(() => null);
      if (config?.enabled) {
        enlistedById.set(TEST_SERVER_GUILD_ID, config);
        enlistedLineById.set(TEST_SERVER_GUILD_ID, alreadyEnlistedLine(null, config.addedAt));
      }
    }
  }

  // Step 3 data: the picked server (from the snapshot, or a manual id),
  // its text channels, and which are already opted in.
  let picked: UserGuild | null = null;
  let pickedName = "";
  let pickedEnlisted: GuildConfig | null = null;
  let pickedEnlistedLine = "";
  let guildChannels: { id: string; name: string }[] = [];
  let optedIn = new Set<string>();
  let decided = new Set<string>();
  if (user && (step === 3 || step === 4 || step === 5)) {
    const snapshot = await listUserGuilds(user.id).catch(() => []);
    picked = snapshot.find((guild) => guild.id === guildParam) ?? null;
    pickedEnlisted = await getGuildConfig(guildParam).catch(() => null);
    pickedName = picked?.name ?? pickedEnlisted?.name ?? "";
    if (pickedEnlisted?.enabled) {
      const ownerId = pickedEnlisted.ownerId;
      const stakeholder =
        ownerId === null ? null : ownerId === user.id ? "you" : ((await getSellerUsername(ownerId).catch(() => null)) ?? "another member");
      pickedEnlistedLine = alreadyEnlistedLine(stakeholder, pickedEnlisted.addedAt);
    }
    if (step === 3) {
      guildChannels = await fetchGuildChannels(guildParam);
      const monitored = await listMonitoredChannels(guildParam).catch(() => []);
      // `decided` = a row exists either way; a saved choice always
      // wins over the name-based default below.
      decided = new Set(monitored.map((channel) => channel.channelId));
      optedIn = new Set(monitored.filter((channel) => channel.enabled).map((channel) => channel.channelId));
    }
  }

  // Step 4/5 data: billing + subscription state.
  let billing: Awaited<ReturnType<typeof getServerBilling>> = null;
  if (step === 4 || step === 5) {
    billing = await getServerBilling(guildParam).catch(() => null);
  }
  // Step 5 data: the onboarding backfill runs, if the owner asked for one.
  let backfillRuns: BackfillRun[] = [];
  if (step === 5) {
    backfillRuns = await listBackfillRuns(guildParam).catch(() => []);
  }
  const stripe = stripeStatus();
  const hasSubscription = Boolean(billing?.stripeSubscriptionId);
  const registered = Boolean(billing?.subscriptionRequestedAt);
  const pilotDays = pickedEnlisted ? pilotDaysRemaining(pickedEnlisted) : null;
  // Step 4 data: the caller's saved cards + the publishable key the
  // card picker needs. The trial still takes a card, so the first
  // charge date (today + 30 days) is shown on the page.
  let savedCards: SavedPaymentMethod[] = [];
  if (user && step === 4) {
    savedCards = await listSavedPaymentMethods(user.id).catch(() => []);
  }
  const publishableKey = stripePublishableKey();
  const firstChargeDate = firstChargeDateLabel();
  // The billing card keeps its shape in every mode; test mode only
  // adds the red border (BillingModeBadge carries the label).
  const billingCardClass = stripe === "test" ? "rounded-2xl border border-red-400/60 bg-[#1c1814] p-4" : CARD;

  const nextFor = (targetStep: number) =>
    `/api/auth/discord?next=${encodeURIComponent(targetStep > 2 ? `/servers/join?step=${targetStep}&guild=${guildParam}` : "/servers/join")}`;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Add your server</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Turn your Discord server into a marketplace. Your members&apos; trade posts become listings, and your server gets a branded
            storefront on Charsi — free for 30 days, then ${monthlyDollars}/month + {perSalePercent}% per sale, plus Stripe&apos;s
            standard cut (~2.9% + 30¢). Members use the site free, and paid perks come later — roles and the Seller badge are never
            sold to individual users.
          </p>
        </div>

        <ol className="flex flex-wrap gap-2 text-xs" aria-label="Steps">
          {STEPS.map((label, index) => {
            const number = index + 1;
            const current = step === number || (step === 5 && number === 4);
            const done = step > number || step === 5;
            return (
              <li
                key={label}
                className={`rounded-full border px-2.5 py-1 ${current ? "border-[#d4a574] text-[#ecd0ab]" : done ? "border-white/15 text-[#f3ecdf]" : "border-white/10 text-[#b3a694]"}`}
              >
                {number}. {label}
              </li>
            );
          })}
        </ol>

        {error ? (
          <p className="rounded-2xl border border-red-400/40 bg-red-950/40 p-4 text-sm text-red-200" role="alert">
            {error}
          </p>
        ) : null}

        {step === 1 ? (
          <section className={CARD}>
            <h2 className="text-base font-medium">Step 1 — Sign in with Discord</h2>
            <p className="mt-2 text-sm text-[#b3a694]">
              Sign in with Discord — anyone in the server can enlist it. Whoever enlists and pays becomes the stakeholder: only they
              can manage or remove the server afterwards. The server picker in the next step lists that account&apos;s servers.
            </p>
            <Link href={nextFor(2)} className="mt-4 inline-flex min-h-11 items-center justify-center rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
              Sign in with Discord →
            </Link>
          </section>
        ) : step === 2 ? (
          <section className="flex flex-col gap-4">
            <div className={CARD}>
              <h2 className="text-base font-medium">Step 2 — Pick your server</h2>
              <p className="mt-2 text-sm text-[#b3a694]">
                Signing in as <span className="text-[#f3ecdf]">{user?.name}</span>. These are the servers you own or manage with this
                account — pick the one Charsi will operate with. Anyone in the server can enlist it; whoever enlists and pays becomes
                the stakeholder, and only the stakeholder can manage or remove it. A server that is already enlisted shows grayed out
                below and cannot be added again — see{" "}
                <Link href="/servers/my" className="text-[#ecd0ab] hover:underline">
                  My servers
                </Link>{" "}
                for the ones you enlisted.
              </p>
            </div>
            {snapshotCount === 0 ? (
              <div className={`${CARD} flex flex-col items-start gap-3`}>
                <p className="text-sm text-[#b3a694]">
                  Charsi doesn&apos;t have your server list yet — it is taken fresh at sign-in, and you last signed in before that was
                  added.
                </p>
                <Link href={nextFor(2)} className={CTA_LINK_PRIMARY_CLASS}>
                  Sign in with Discord again to refresh it →
                </Link>
              </div>
            ) : manageable.length === 0 ? (
              <p className={CARD}>
                <span className="text-sm text-[#b3a694]">
                  None of your servers list you as owner or manager. If you own a server, make sure you signed in with the Discord
                  account that owns it.
                </span>
              </p>
            ) : (
              <ul className="flex flex-col gap-3">
                {manageable.map((guild) => {
                  const iconUrl = userGuildIconUrl(guild);
                  const enlisted = enlistedById.get(guild.id);
                  const enlistedLine = enlistedLineById.get(guild.id);
                  return (
                    <li
                      key={guild.id}
                      className={`${CARD} flex items-center gap-3 ${enlisted ? "opacity-60" : ""}`}
                    >
                      {iconUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={iconUrl} alt="" width={40} height={40} className="size-10 rounded-full" />
                      ) : (
                        <span className="flex size-10 items-center justify-center rounded-full bg-white/10 text-sm font-medium">
                          {guild.name.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-[#f3ecdf]">
                          <span className="truncate">{guild.name || guild.id}</span>
                          <span className={guild.owner ? BADGE_OWNER : BADGE_MANAGER}>{guildRoleLabel(guild)}</span>
                        </p>
                        <p className="mt-0.5 text-xs text-[#b3a694]">
                          {enlisted ? (
                            <>
                              {enlistedLine ?? "Already enlisted"} — {billingLabel(enlisted)}
                            </>
                          ) : guild.owner ? (
                            "Your server — you can enlist it."
                          ) : (
                            "You manage this server — anyone in the server can enlist it. Whoever enlists and pays becomes the stakeholder: only they can manage or remove it."
                          )}
                        </p>
                      </div>
                      {enlisted ? (
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="rounded-lg border border-white/15 px-3 py-2 text-sm text-[#b3a694]">Already enlisted</span>
                          <Link href={`/servers/${guild.id}`} className="text-xs text-[#ecd0ab] hover:underline">
                            View storefront →
                          </Link>
                        </div>
                      ) : (
                        <Link
                          href={`/servers/join?step=3&guild=${guild.id}`}
                          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]"
                        >
                          Pick this server →
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <form method="get" action="/servers/join" className={`${CARD} flex flex-col gap-2`}>
              <label htmlFor="join-guild-manual" className={LABEL}>
                Or enter a server id by hand
              </label>
              <input type="hidden" name="step" value="3" />
              <div className="flex gap-2">
                <input
                  id="join-guild-manual"
                  name="guild"
                  inputMode="numeric"
                  pattern="[0-9]{17,20}"
                  required
                  placeholder="e.g. 1169678288780804176"
                  className={FIELD}
                />
                <button type="submit" className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10">
                  <ArrowRight className="size-4 shrink-0" aria-hidden />
                  Continue
                </button>
              </div>
              <p className="text-xs text-[#b3a694]">Right-click the server in Discord with Developer Mode on → Copy Server ID. Anyone in the server can enlist it; the bot-add step still needs someone with Manage Server.</p>
            </form>
          </section>
        ) : step === 3 ? (
          <section className="flex flex-col gap-4">
            <div className={CARD}>
              <h2 className="text-base font-medium">Step 3 — Authorize the bot, pick categories and channels</h2>
              <p className="mt-2 text-sm text-[#b3a694]">
                {picked ? (
                  <>
                    <span className="text-[#f3ecdf]">{picked.name || guildParam}</span>{" "}
                    <span className={picked.owner ? BADGE_OWNER : BADGE_MANAGER}>{guildRoleLabel(picked)}</span>{" "}
                    {picked.owner ? "— your server." : "— you manage this server. Anyone in the server can enlist it; whoever enlists and pays becomes the stakeholder."}
                  </>
                ) : (
                  <>
                    Server <span className="text-[#f3ecdf]">{guildParam}</span> — not in your sign-in snapshot, so ownership will be checked
                    with Discord at enlistment.
                  </>
                )}
              </p>
            </div>
            {pickedEnlisted?.enabled ? (
              <div className={CARD}>
                <h3 className="text-sm font-medium text-[#ecd0ab]">Already enlisted — this server can&apos;t be added again</h3>
                <p className="mt-2 text-sm text-[#b3a694]">
                  {pickedEnlistedLine ? `${pickedEnlistedLine}. ` : "This server is already enlisted on Charsi. "}
                  {billingLabel(pickedEnlisted)}
                </p>
                <p className="mt-2 text-sm text-[#b3a694]">
                  Only the stakeholder can change its settings or remove it — see{" "}
                  <Link href="/servers/my" className="text-[#ecd0ab] hover:underline">
                    My servers
                  </Link>{" "}
                  for the servers you enlisted, and the channels the bot reads.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link href={`/servers/${guildParam}`} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                    View storefront
                  </Link>
                  <Link href="/servers/my" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10">
                    My servers
                  </Link>
                  <Link href="/servers/join" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10">
                    Pick a different server
                  </Link>
                </div>
              </div>
            ) : (
              <>
            <div className={CARD}>
              <h3 className="text-sm font-medium text-[#ecd0ab]">Authorize the Charsi bot</h3>
              <p className="mt-1 text-sm text-[#b3a694]">
                The bot reads only the sell/trade channels you opt in below, and answers price and listing questions. It joins through
                Discord&apos;s own authorize screen — never an invite link — and only into this server.
              </p>
              <a
                href={botInstallUrl(guildParam)}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]"
              >
                Authorize the bot in this server →
              </a>
              <p className="mt-2 text-xs text-[#b3a694]">
                After authorizing, come back to this tab — the channel list appears on its own below once the bot is in the server.
                The bot has to be in the server before Charsi can list its channels.
              </p>
            </div>
            <form method="post" action="/api/servers" className={`flex flex-col gap-4 ${CARD}`}>
              <input type="hidden" name="guildId" value={guildParam} />
              <p className="text-sm text-[#b3a694]">
                Signing up as <span className="text-[#f3ecdf]">{user?.name}</span> — enlisting starts the free 30-day pilot.
              </p>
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
              <JoinChannels
                guildId={guildParam}
                initialChannels={guildChannels.map((channel) => ({ id: channel.id, name: channel.name }))}
                optedInIds={[...optedIn]}
                decidedIds={[...decided]}
              />
              <fieldset>
                <legend className={LABEL}>Also import recent posts — optional</legend>
                <p className="mb-2 text-xs text-[#b3a694]">
                  By default Charsi only listens to new posts from now on. You can also import recent posts from the channels you
                  checked above — same rules as live posts, as drafts for the author to review. Older posts are read newest first,
                  in small batches, so a big channel takes a while; the import status shows on the last step.
                </p>
                <div className="flex flex-col gap-1.5">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input type="radio" name="backfill" value="none" defaultChecked className="accent-[#d4a574]" />
                    Just new posts from now on
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input type="radio" name="backfill" value="7" className="accent-[#d4a574]" />
                    Also import the last 7 days
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input type="radio" name="backfill" value="30" className="accent-[#d4a574]" />
                    Also import the last 30 days
                  </label>
                </div>
              </fieldset>
              <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                <Plus className="size-4 shrink-0" aria-hidden />
                Enlist my server — start the free 30-day pilot
              </button>
            </form>
              </>
            )}
          </section>
        ) : step === 4 ? (
          <section className="flex flex-col gap-4">
            <div className={CARD}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-medium">Step 4 — Free 30-day pilot + $19/month subscription</h2>
                <BillingModeBadge stripe={stripe} />
              </div>
              <p className="mt-2 text-sm text-[#b3a694]">
                {pickedName ? (
                  <>
                    <span className="text-[#f3ecdf]">{pickedName}</span> —{" "}
                  </>
                ) : null}
                {pickedEnlisted ? billingLabel(pickedEnlisted) : "Not enlisted yet — go back to step 3 first."}
                {pilotDays !== null && pilotDays > 0 ? ` Your pilot has ${pilotDays} ${pilotDays === 1 ? "day" : "days"} left.` : ""}
              </p>
            </div>
            <div className={billingCardClass}>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-medium text-[#ecd0ab]">The full price math</h3>
                <Tooltip label="Who pays what">
                  Members use the site free, and paid perks come later — roles and the Seller badge are never sold to individual users.
                </Tooltip>
              </div>
              <ul className="mt-2 flex flex-col gap-1 text-sm text-[#f3ecdf]">
                <li>Free 30-day pilot — no charge while it runs.</li>
                <li>Then ${monthlyDollars}/month, per server.</li>
                <li>Plus {perSalePercent}% per sale through Charsi.</li>
                <li>Plus Stripe&apos;s standard cut, ~2.9% + 30¢ per sale.</li>
              </ul>
              <p className="mt-3 text-sm text-[#b3a694]">{saleBreakdownLine(10000)}</p>
            </div>
            {pickedEnlisted ? (
              hasSubscription ? (
                <div className={CARD}>
                  <p className="text-sm text-[#f3ecdf]">Subscription set up — the $19/month subscription is in place (30-day trial, then ${monthlyDollars}/month).</p>
                  <p className="mt-2 text-sm text-[#b3a694]">
                    Manage the card on file from{" "}
                    <Link href={`/servers/${guildParam}/settings`} className="text-[#ecd0ab] hover:underline">
                      the storefront settings
                    </Link>
                    {" — or "}
                    <Link href={`/servers/join?step=done&guild=${guildParam}`} className="text-[#ecd0ab] hover:underline">
                      finish →
                    </Link>
                  </p>
                </div>
              ) : registered ? (
                <div className={CARD}>
                  <p className="text-sm text-[#f3ecdf]">
                    Plan registered — the $19/month starts when your pilot ends. No live payment moves until live keys are connected.
                  </p>
                  <p className="mt-2 text-sm text-[#b3a694]">
                    <Link href={`/servers/join?step=done&guild=${guildParam}`} className={CTA_LINK_CLASS}>
                      Finish →
                    </Link>
                  </p>
                </div>
              ) : (
                <form method="post" action={`/api/servers/${guildParam}/subscription`} className={`flex flex-col gap-3 ${CARD}`}>
                  <p className="text-sm text-[#f3ecdf]">
                    The free 30-day pilot needs a card on file before it starts — pick a saved card or add a new one below.
                  </p>
                  <p className="text-sm text-[#b3a694]">
                    {stripe === "test"
                      ? `Nothing is charged until ${firstChargeDate}. Billing starts automatically then — $19/month — unless you cancel before.`
                      : "Set up the plan now so billing starts when the pilot ends — no live payment until live keys are connected."}
                  </p>
                  {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}
                  <PaymentMethodPicker publishableKey={publishableKey} initialCards={savedCards} mode="pick" />
                </form>
              )
            ) : (
              <div className={`${CARD} flex flex-col items-start gap-3`}>
                <p className="text-sm text-[#b3a694]">Enlist the server first —</p>
                <Link href={`/servers/join?step=3&guild=${guildParam}`} className={CTA_LINK_CLASS}>
                  back to step 3 →
                </Link>
              </div>
            )}
          </section>
        ) : (
          <section className="flex flex-col gap-4">
            <div className={CARD}>
              <h2 className="text-base font-medium">Your server is live</h2>
              <p className="mt-2 text-sm text-[#b3a694]">
                {pickedName ? (
                  <>
                    <span className="text-[#f3ecdf]">{pickedName}</span> —{" "}
                  </>
                ) : null}
                {pickedEnlisted ? billingLabel(pickedEnlisted) : ""} The storefront is live, the bot reads the channels you opted
                in, and{" "}
                {hasSubscription
                  ? "the subscription is set up."
                  : registered
                    ? "the plan is registered — billing starts when the pilot ends."
                    : "the subscription is not set up yet — set it up from step 4."}
              </p>
            </div>
            {backfillRuns.length > 0 ? (
              <div className={CARD}>
                <h3 className="text-sm font-medium text-[#ecd0ab]">Importing past posts</h3>
                <ul className="mt-2 flex flex-col gap-1 text-sm text-[#b3a694]">
                  {backfillRuns.map((run) => (
                    <li key={run.id}>
                      <span className="font-mono text-xs">{run.channelId}</span> — last {run.windowDays} days: {backfillSummary(run)}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-[#b3a694]">
                  Past posts import in small batches on the regular pull, so a big channel takes a while. Drafts land in each
                  author&apos;s Trades tab as they&apos;re made. You can also run an import any time from the{" "}
                  <Link href={`/servers/${guildParam}/settings`} className="text-[#ecd0ab] hover:underline">
                    storefront settings
                  </Link>
                  .
                </p>
              </div>
            ) : null}
            <div className={`flex flex-wrap gap-2 ${CARD}`}>
              <Link href={`/servers/${guildParam}`} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                View your storefront
              </Link>
              <Link href={`/servers/${guildParam}/settings`} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10">
                Storefront settings
              </Link>
              <Link href="/account" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10">
                Your account — servers
              </Link>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
