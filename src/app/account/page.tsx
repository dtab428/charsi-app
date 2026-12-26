import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChannelName } from "@/components/channel-name";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { CurrencySelect } from "@/components/currency";
import { PayoutsSection } from "@/components/payouts-section";
import { ServerIcon } from "@/components/server-icon";
import { Button } from "@/components/ui/button";
import { BadgeCheck, Plus, Save, Unlink } from "lucide-react";
import { fetchGuildChannels } from "@/lib/discord-guild";
import { billingLabel, enlistDateLabel, getGuildConfig, listMonitoredChannels, resolveStorefrontIconUrl, type GuildConfig, type MonitoredChannel } from "@/lib/guild-config";
import { getBankLast4, getConnectAccount, refreshConnectAccount } from "@/lib/connect";
import { DatabaseUnavailableError } from "@/lib/db";
import { getAlertChannel, getAlertSettings, parseAlertChannel, setAlertChannel, setAlertsEnabled, upsertAlertSettings, validateAlertEmail, type AlertChannel } from "@/lib/favorites-store";
import { getAnnounceSellerName, setAnnounceSellerName } from "@/lib/user-preferences";
import { listSharedServers } from "@/lib/seller-loop";
import { getSellerUsername } from "@/lib/seller-username";
import { discordAccountAgeDays } from "@/lib/reputation";
import { getSellerBadge, grantSellerBadge, badgeEligibility, badgeEligibilityNote, sellerBadgeLine } from "@/lib/seller-badge";
import { feeFramingLine } from "@/lib/server-billing";
import { getNotificationPreferences, saveNotificationPreferences, type NotificationPreferences } from "@/lib/notifications";
import { connectAccount, getConnectedAccount, listConnectedAccounts, SOCIAL_PROVIDERS, unlinkAccount, verifyAccount, type SocialProvider } from "@/lib/social-accounts";
import { parseDigestCadence } from "@/lib/wishlist-digest";
import { currentUser } from "@/lib/session";
import { stripeStatus } from "@/lib/stripe";

export const metadata: Metadata = { title: "Account · Charsi" };

const ALERT_NOTICES: Record<string, string> = {
  saved: "Alerts saved. You’ll get one message when a card on your wishlist gets a new listing.",
  "saved-nochannel": "Alerts saved for email. The Discord channel choice needs the database update (migration 010) before it can be saved.",
  disabled: "Listing alerts turned off.",
  invalid: "Enter a valid email address.",
  error: "Alerts live in the database, which isn’t configured yet.",
};

const BADGE_NOTICES: Record<string, string> = {
  granted: "Seller badge granted — it shows on your listings and in Discord alerts.",
  already: "You already have the Seller badge.",
  "too-new": "Your Discord account needs to be at least 30 days old before the Seller badge is available.",
  "unknown-age": "Charsi could not read your Discord account age, so the Seller badge is not available yet.",
  attestation: "Confirm the attestation to get the Seller badge.",
  error: "The Seller badge needs the database update (migration 020) before it can be granted.",
};



const PAYOUT_NOTICES: Record<string, string> = {
  done: "Thanks — payout setup is complete on Stripe’s side. We just checked with Stripe, so the status below is current.",
  refresh: "You left payout setup part-way — use the button below to pick up where you left off.",
};

const ANNOUNCE_NOTICES: Record<string, string> = {
  saved: "Saved. Your name will be shown on sale announcements from now on.",
  "saved-off": "Saved. Sale announcements will name the card and price only, never you.",
  "needs-update": "That choice needs the database update (migration 017) before it can be saved.",
  error: "That didn’t save right now.",
};

const NOTIFICATIONS_NOTICES: Record<string, string> = {
  saved: "Notification settings saved.",
  error: "Notifications live in the database, which isn’t configured yet.",
};

const SOCIAL_NOTICES: Record<string, string> = {
  connected: "Connected — post the claim code on that account, then hit Verify.",
  verified: "Verified. Charsi now knows that account is yours.",
  "needs-review": "Charsi can't check that platform itself yet — your claim goes to Dan for review.",
  "code-not-found": "The claim code isn't in your profile description yet — add it, then try again.",
  "not-found": "Charsi couldn't find that account on the platform — check the handle.",
  "needs-key": "Reddit verification needs the Reddit app connected first — until then, Dan reviews your claim.",
  unlinked: "Account unlinked.",
  invalid: "That doesn't look like a handle for that platform.",
  taken: "That account is already connected to another Charsi user — if it is yours, talk to Dan.",
  error: "Connected accounts need the database update (migration 046) before they can be saved.",
};

const SERVERS_NOTICES: Record<string, string> = {
  // Member-leave, verified in code (removeSharedServer): it deletes
  // ONLY the caller's own user_guilds row. The server stays enlisted,
  // its subscription keeps billing, the bot stays in the server and
  // keeps reading, its listings stay live, and other members are
  // untouched. The banner says exactly that — never more.
  left: "Left that server on Charsi — your membership is gone; the server, its subscription, the bot, and its listings are untouched.",
  removed: "Server removed — it is no longer scraped, its storefront is dark, and billing is cancelled.",
  "not-owner": "Only the stakeholder who enlisted a server can remove it. You can leave it instead.",
  error: "That didn’t work right now.",
};

export default async function AccountPage({ searchParams }: { searchParams?: Promise<{ alerts?: string; payouts?: string; announce?: string; servers?: string; notifications?: string; socials?: string }> }) {
  const user = await currentUser();
  const { alerts, payouts, announce, servers, notifications, socials } = (await searchParams) ?? {};

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Account</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Settings, notifications, payouts, and your servers. Your listings and orders live on their own pages, one tap away.</p>
        </div>
        <AccountTabs current="settings" />
        <BadgeNotice searchParams={searchParams} />
        {servers && SERVERS_NOTICES[servers] ? <p className="text-sm text-[#ecd0ab]">{SERVERS_NOTICES[servers]}</p> : null}
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your account.</p>
            <SignInButton />
          </div>
        ) : (
          <AccountBody userId={user.id} userName={user.name} alertsNotice={alerts ? (ALERT_NOTICES[alerts] ?? null) : null} payoutsNotice={payouts ? (PAYOUT_NOTICES[payouts] ?? null) : null} payoutsParam={payouts ?? null} announceNotice={announce ? (ANNOUNCE_NOTICES[announce] ?? null) : null} notificationsNotice={notifications ? (NOTIFICATIONS_NOTICES[notifications] ?? null) : null} socialsNotice={socials ? (SOCIAL_NOTICES[socials] ?? null) : null} />
        )}
      </main>
    </div>
  );
}

/** Save the alert email + channel from the account-page form, then reload with a one-line notice. */
async function saveAlertEmail(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account?alerts=error");
  const enabled = formData.get("enabled") === "on";
  const email = validateAlertEmail(formData.get("email"));
  const channel: AlertChannel | null = parseAlertChannel(formData.get("channel"));
  let outcome: "saved" | "saved-nochannel" | "disabled" | "invalid" | "error";
  try {
    if (!email) {
      // No (valid) email typed: the only thing left to do is turn off a saved address.
      if (!enabled && (await setAlertsEnabled(user.id, false))) outcome = "disabled";
      else outcome = "invalid";
    } else {
      await upsertAlertSettings(user.id, email, enabled);
      outcome = enabled ? "saved" : "disabled";
    }
    // Channel choice is separate (migration 010): a missing column never
    // blocks the email save — the user just stays on email.
    if (outcome === "saved" && channel) {
      if (!(await setAlertChannel(user.id, channel))) outcome = "saved-nochannel";
    }
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) outcome = "error";
    else throw error;
  }
  redirect(`/account?alerts=${outcome}`);
}

/** Save notification channel toggles + muted event kinds (slice 22). */
async function saveNotificationPrefs(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account?notifications=error");
  const prefs: NotificationPreferences = {
    discordDm: formData.get("discordDm") === "on",
    email: formData.get("email") === "on",
    // Browser push and SMS are not deliverable yet (part 2 / no
    // sender) — the form disables those toggles, and the save refuses
    // them here too, so a crafted request can't opt into a dead channel.
    push: false,
    sms: false,
    mutedTypes: formData.getAll("muted").filter((value): value is string => typeof value === "string"),
    // Wishlist digest (Dec 25, ~03:34am): opt-in, off by default.
    // The last-sent timestamp is never carried by the form — the
    // save preserves whatever is stored (see
    // saveNotificationPreferences), so read it back here to keep
    // the prefs object complete.
    digestEnabled: formData.get("digestEnabled") === "on",
    digestCadence: parseDigestCadence(formData.get("digestCadence")),
    digestLastSentAt: (await getNotificationPreferences(user.id).catch(() => null))?.digestLastSentAt ?? null,
  };
  try {
    const saved = await saveNotificationPreferences(user.id, prefs);
    redirect(`/account?notifications=${saved ? "saved" : "error"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account?notifications=error");
    throw error;
  }
}

/** Connect a social account (spec §36.2): handle + claim code issued, verification is the next step. */
async function connectSocialAccount(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account?socials=error");
  const provider = String(formData.get("provider") ?? "");
  const handle = String(formData.get("handle") ?? "");
  if (!SOCIAL_PROVIDERS.some((p) => p.id === provider) || !handle) redirect("/account?socials=invalid");
  try {
    const result = await connectAccount(user.id, provider as SocialProvider, handle);
    if ("error" in result) {
      redirect(`/account?socials=${result.error.includes("another Charsi user") ? "taken" : result.error.includes("migration 046") ? "error" : "invalid"}`);
    }
    redirect("/account?socials=connected");
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account?socials=error");
    throw error;
  }
}

/** Verify a connected account: checks the claim code where a public read exists. */
async function verifySocialAccount(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account?socials=error");
  const provider = String(formData.get("provider") ?? "");
  const handle = String(formData.get("handle") ?? "");
  if (!SOCIAL_PROVIDERS.some((p) => p.id === provider) || !handle) redirect("/account?socials=invalid");
  try {
    const account = await getConnectedAccount(user.id, provider as SocialProvider, handle);
    if (!account) redirect("/account?socials=error");
    const result = await verifyAccount(user.id, account.id);
    if ("error" in result) redirect(`/account?socials=${result.reason ?? "error"}`);
    redirect("/account?socials=verified");
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account?socials=error");
    throw error;
  }
}

/** Unlink one of the caller's own connected accounts. */
async function unlinkSocialAccount(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account?socials=error");
  const provider = String(formData.get("provider") ?? "");
  const handle = String(formData.get("handle") ?? "");
  if (!SOCIAL_PROVIDERS.some((p) => p.id === provider) || !handle) redirect("/account?socials=invalid");
  try {
    const account = await getConnectedAccount(user.id, provider as SocialProvider, handle);
    if (!account) redirect("/account?socials=error");
    const removed = await unlinkAccount(user.id, account.id);
    redirect(`/account?socials=${removed ? "unlinked" : "error"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account?socials=error");
    throw error;
  }
}

/** Save the sales-announcement name consent (slice 10): off by default, the seller opts in. */
async function saveAnnouncementConsent(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account?announce=error");
  const consented = formData.get("announce_seller_name") === "on";
  try {
    const saved = await setAnnounceSellerName(user.id, consented);
    redirect(`/account?announce=${saved ? (consented ? "saved" : "saved-off") : "needs-update"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account?announce=error");
    throw error;
  }
}

/** The member-leave action used to live here as a one-tap submit —
// it fired on the first tap with no confirmation (live repro, Dan
// Dec 25 ~4:44pm). It now lives on My servers (/servers/my?leave=)
// behind a confirm screen that states exactly what it does, so this
// page carries no destructive submit at all. */

async function AccountBody({ userId, userName, alertsNotice, payoutsNotice, payoutsParam, announceNotice, notificationsNotice, socialsNotice }: { userId: string; userName: string; alertsNotice: string | null; payoutsNotice: string | null; payoutsParam: string | null; announceNotice: string | null; notificationsNotice: string | null; socialsNotice: string | null }) {
  const stripe = stripeStatus();
  let alertSettings = null as Awaited<ReturnType<typeof getAlertSettings>> | null;
  let alertsUnconfigured = false;
  try {
    alertSettings = await getAlertSettings(userId);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) alertsUnconfigured = true;
    else throw error;
  }
  // Channel choice reads as 'email' until migration 010 is applied.
  const alertChannel = await getAlertChannel(userId);
  // Slice 10: announcement consent reads as off until migration 017 is applied.
  let announceSellerName = false;
  try {
    announceSellerName = await getAnnounceSellerName(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Slice 22: notification channel toggles read as defaults until
  // migration 035 is applied — DM on, everything else off.
  let notificationPrefs = null as Awaited<ReturnType<typeof getNotificationPreferences>> | null;
  try {
    notificationPrefs = await getNotificationPreferences(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Slice 12: the Seller badge. Reads as "no badge" until migration
  // 020 is applied — never an error page. Account age comes from the
  // Discord snowflake itself (reputation.ts), so no lookup is needed.
  let sellerBadge = null as Awaited<ReturnType<typeof getSellerBadge>> | null;
  let sellerAccountAgeDays: number | null = null;
  try {
    sellerBadge = await getSellerBadge(userId);
    sellerAccountAgeDays = discordAccountAgeDays(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  const sellerBadgeEligibility = badgeEligibility({ accountAgeDays: sellerAccountAgeDays, attested: false, alreadyBadged: sellerBadge !== null });
  // Spec §36.2: connected social accounts. Empty until migration 046
  // is applied — never an error page.
  let connectedAccounts: Awaited<ReturnType<typeof listConnectedAccounts>> = [];
  try {
    connectedAccounts = await listConnectedAccounts(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Payouts (migration 009): reads as "not set up" when the table isn't
  // there yet, never an error page.
  //
  // The "didn't save" fix (Dan Dec 25, 2026): the section used to render
  // only from the cached connect_accounts row, which is updated by the
  // account.updated webhook or the manual Refresh button — so after
  // finishing Stripe's hosted onboarding and landing back on
  // /account?payouts=done, the page still said "Payout setup isn't
  // finished yet" and looked like nothing saved. On that landing (and
  // on ?payouts=refresh) the flags are now re-read from Stripe first,
  // so the section shows the true state immediately. refreshConnectAccount
  // never throws for a Stripe failure — it returns the cached row.
  let payoutsInitial = null as React.ComponentProps<typeof PayoutsSection>["initial"];
  try {
    const connect =
      payoutsParam === "done" || payoutsParam === "refresh"
        ? await refreshConnectAccount(userId).catch(() => getConnectAccount(userId))
        : await getConnectAccount(userId);
    if (connect) {
      const bankLast4 = connect.onboardingStatus === "ready" ? await getBankLast4(userId) : null;
      payoutsInitial = {
        status: connect.onboardingStatus,
        chargesEnabled: connect.chargesEnabled,
        payoutsEnabled: connect.payoutsEnabled,
        detailsSubmitted: connect.detailsSubmitted,
        bankLast4,
      };
    }
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Slice 17 (§26 B4): the enlisted Discord servers this user shares
  // with Charsi, refreshed at every sign-in. A member in several
  // servers sees all of them. Empty before migration 018.
  let sharedServers: Awaited<ReturnType<typeof listSharedServers>> = [];
  try {
    sharedServers = await listSharedServers(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Per-server detail for the "Your server" display (§35): billing state,
  // owner, and which channels Charsi reads. Each read is best-effort — a
  // server with no config row yet still lists by name.
  const serverDetails: { guildId: string; name: string; config: GuildConfig | null; channels: MonitoredChannel[] }[] = [];
  for (const server of sharedServers) {
    let config: GuildConfig | null = null;
    let channels: MonitoredChannel[] = [];
    try {
      config = await getGuildConfig(server.guildId);
    } catch (error) {
      if (!(error instanceof DatabaseUnavailableError)) throw error;
    }
    try {
      channels = await listMonitoredChannels(server.guildId);
    } catch (error) {
      if (!(error instanceof DatabaseUnavailableError)) throw error;
    }
    serverDetails.push({ guildId: server.guildId, name: server.name, config, channels });
  }
  // Channel names for EVERY row, not just owned servers (§35 fix,
  // My servers flow): a member's row used to show bare channel ids
  // (#1584680973507891260 (both)) while owners saw names. Same
  // best-effort read — when the bot cannot be reached the ids still
  // show, so the section never hides what Charsi reads.
  const channelNamesByGuild = new Map<string, Map<string, string>>();
  for (const server of serverDetails) {
    const names = new Map((await fetchGuildChannels(server.guildId).catch(() => [])).map((channel) => [channel.id, channel.name]));
    channelNamesByGuild.set(server.guildId, names);
  }

  // Who the stakeholder is, per row (My servers flow): the member
  // rows must name the person who enlisted the server, not just say
  // "Member". "you" never appears here — the viewer is not the
  // stakeholder on these rows by construction (isOwner is false).
  const stakeholderHandles = new Map<string, string>();
  for (const server of serverDetails) {
    const ownerId = server.config?.ownerId ?? null;
    if (ownerId && ownerId !== userId) {
      stakeholderHandles.set(server.guildId, (await getSellerUsername(ownerId).catch(() => null)) ?? "another member");
    }
  }

  // The server's real Discord avatar next to each row (same fallback as
  // the storefronts: Discord avatar, custom branding icon, letter tile).
  const serverIcons = new Map<string, string | null>();
  await Promise.all(
    serverDetails.map(async (server) => {
      serverIcons.set(server.guildId, await resolveStorefrontIconUrl({ guildId: server.guildId, branding: server.config?.branding ?? null }).catch(() => null));
    }),
  );

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Signed in</h3>
        <p className="text-sm text-[#f3ecdf]">
          {userName} · Discord
        </p>
        <p className="mt-2 text-sm text-[#b3a694]">
          Stripe:{" "}
          {stripe === "test"
            ? "connected in test mode — checkouts open a test page and no real money moves."
            : stripe === "live"
              ? "connected in live mode — checkouts take real payments."
              : stripe === "mismatched"
                ? "the Stripe key doesn’t match this environment. Production needs a live key (sk_live_…); everywhere else needs a test key (sk_test_…)."
                : "not connected. Set STRIPE_SECRET_KEY in Vercel to try checkout."}
        </p>
        <p className="mt-2 text-sm text-[#b3a694]">
          Selling?{" "}
          <Link href="/account/seller" className="text-[#ecd0ab] hover:underline">
            Open your seller dashboard
          </Link>{" "}
          — revenue, coupons, your referral link, and giveaways.
        </p>
      </section>

      {/* Display currency (Dan, Dec 25): the persistent home for the
          preference — the header switcher stays, but this is where it
          lives as a setting. It only changes how prices are shown:
          listing pages show USD first with the equivalent in
          parentheses, and checkout always charges in USD. Saved in the
          browser (localStorage), so it follows this device, not the
          account — cross-device persistence is a known gap, not a bug
          to silently paper over. */}
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Display currency</h3>
        <p className="text-sm text-[#b3a694]">Checkout always charges in US dollars — this only changes how prices are shown. Listing prices show the equivalent in your currency in parentheses next to the USD price.</p>
        <div className="mt-3">
          <CurrencySelect label="Display currency" />
        </div>
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your Discord servers</h3>
        <p className="mb-3 text-sm text-[#b3a694]">
          <Link href="/servers/my" className="text-[#ecd0ab] hover:underline">
            Manage all your servers →
          </Link>{" "}
          — subscription, channels the bot reads, and unsubscribe.
        </p>
        {serverDetails.length > 0 ? (
          <ul className="flex flex-col gap-4">
            {serverDetails.map((server) => {
              const isOwner = server.config?.ownerId != null && server.config.ownerId === userId;
              const enabledChannels = server.channels.filter((channel) => channel.enabled);
              // Channel names for every row (owned or member) — the
              // name map is read for all shared servers above; an
              // unreadable channel still shows its id, never nothing.
              // The id itself lives in a tooltip on the name (Dec 25,
              // Dan), never as visible text — and the raw kind suffix
              // ("(both)") is gone: the kind's meaning is in the
              // tooltip too.
              const names = channelNamesByGuild.get(server.guildId);
              return (
                <li key={server.guildId} className="rounded-xl border border-white/10 p-3">
                  <div className="flex items-center gap-2">
                    <ServerIcon name={server.name} iconUrl={serverIcons.get(server.guildId) ?? null} className="h-10 w-10 rounded-xl text-xl" />
                    <p className="text-sm text-[#f3ecdf]">
                      <span className="font-medium">{isOwner ? `Your server: ${server.name}` : server.name}</span>{" "}
                      <span className="ml-1 rounded-full border border-white/15 px-2 py-0.5 text-xs text-[#ecd0ab]">{isOwner ? "Stakeholder" : "Member"}</span>
                    </p>
                  </div>
                  {isOwner ? (
                    <p className="mt-1 text-sm text-[#b3a694]">
                      You&apos;re the stakeholder — you enlisted this server and pay for it. You manage its billing and settings, and
                      only you can remove it.
                    </p>
                  ) : server.config?.ownerId ? (
                    <p className="mt-1 text-sm text-[#b3a694]">
                      Enlisted by {stakeholderHandles.get(server.guildId) ?? "another member"} on{" "}
                      {enlistDateLabel(server.config.addedAt)}. You&apos;re a member — only the stakeholder can manage billing or
                      remove this server.
                    </p>
                  ) : (
                    <p className="mt-1 text-sm text-[#b3a694]">
                      No stakeholder is recorded for this server (enlisted before stakeholder tracking). You&apos;re a member — manage
                      it from My servers.
                    </p>
                  )}
                  <p className="mt-1 text-sm text-[#b3a694]">{server.config ? billingLabel(server.config) : "Not enlisted yet — sign-up did not finish."}</p>
                  <p className="mt-1 text-sm text-[#b3a694]">
                    {enabledChannels.length > 0 ? (
                      <>
                        Charsi is reading:{" "}
                        {enabledChannels.map((channel, index) => (
                          <span key={channel.channelId}>
                            {index > 0 ? ", " : null}
                            <ChannelName name={names?.get(channel.channelId) ?? channel.channelId} channelId={channel.channelId} kind={channel.kind} />
                          </span>
                        ))}
                      </>
                    ) : (
                      "Charsi is not reading any channels here yet."
                    )}
                  </p>
                  <p className="mt-2 flex flex-wrap gap-3 text-sm">
                    <Link href={`/servers/${server.guildId}`} className="text-[#ecd0ab] hover:underline">
                      View storefront →
                    </Link>
                    {isOwner ? (
                      <>
                        <Link href={`/servers/${server.guildId}/settings`} className="text-[#ecd0ab] hover:underline">
                          Server settings
                        </Link>
                        <Link href={`/servers/${server.guildId}/settings?cancel=confirm`} className="text-[#ecd0ab] hover:underline">
                          Cancel plan
                        </Link>
                      </>
                    ) : null}
                  </p>
                  {isOwner ? (
                    <div className="mt-2">
                      <Link href={`/servers/my?unsubscribe=${server.guildId}`} className="text-sm text-[#ecd0ab] hover:underline">
                        Remove server / unsubscribe →
                      </Link>
                      <p className="mt-1 text-xs text-[#b3a694]">
                        Removing unsubscribes the server: the storefront goes dark, billing ends, the bot leaves the server, and all of
                        the server&apos;s content is removed. The confirm screen states exactly what happens first. To keep access until
                        the end of the paid period, cancel the plan instead.
                      </p>
                    </div>
                  ) : (
                    <p className="mt-2 text-sm">
                      <Link href={`/servers/my?leave=${server.guildId}`} className="text-[#ecd0ab] hover:underline">
                        Leave this server on Charsi →
                      </Link>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[#b3a694]">
            You don’t share a Charsi server yet. Once the Charsi bot is in a server you’re in, it shows up here — and listings from your posts there show up under My listings.
          </p>
        )}
        <p className="mt-3 text-sm">
          <Link href="/servers/join" className="text-[#ecd0ab] hover:underline">
            Add a server →
          </Link>
        </p>
      </section>

      <PayoutsSection initial={payoutsInitial} notice={payoutsNotice} />

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Seller badge</h3>
        {sellerBadge ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-[#f3ecdf]">{sellerBadgeLine(sellerBadge)}</p>
            <p className="text-sm text-[#b3a694]">The badge shows on your listings and in Discord alerts. It is a trust signal, not a guarantee — and it is free; roles and the Seller badge are never sold to individual users.</p>
          </div>
        ) : (
          <form action={verifySellerBadge} className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">
              {badgeEligibilityNote(sellerBadgeEligibility)} The badge shows on your listings and in Discord alerts. It is free — roles and the Seller badge are never sold to individual users — and it is a trust signal, not a guarantee.
            </p>
            <p className="text-sm text-[#b3a694]">{feeFramingLine()}</p>
            <label className="flex items-center gap-2 text-sm text-[#f3ecdf]">
              <input type="checkbox" name="attested" />I confirm the cards I list are mine to sell, and I agree to Charsi’s seller terms.
            </label>
            <Button type="submit"><BadgeCheck className="size-4 shrink-0" aria-hidden />Verify me as a seller</Button>
          </form>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Connected accounts</h3>
        <p className="text-sm text-[#b3a694]">
          Link the accounts you sell under — Reddit, Instagram, X, Facebook, eBay. When Charsi spots one of your posts on those places, it
          can become a draft listing under your account. Posts from sellers who aren&apos;t on Charsi never become listings — they sit in the{" "}
          <Link href="/claims" className="text-[#ecd0ab] underline">claim queue</Link> until the seller claims them.
        </p>
        {socialsNotice ? <p className="mt-2 text-sm text-[#ecd0ab]">{socialsNotice}</p> : null}
        {connectedAccounts.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-3">
            {connectedAccounts.map((account) => (
              <li key={account.id} className="flex flex-col gap-2 rounded-xl border border-white/10 p-3">
                <p className="text-sm text-[#f3ecdf]">
                  {SOCIAL_PROVIDERS.find((p) => p.id === account.provider)?.label ?? account.provider} · {account.displayHandle}{" "}
                  <span className="text-[#b3a694]">— {account.status === "verified" ? "verified" : account.status === "failed" ? "check failed" : "pending verification"}</span>
                </p>
                {account.status !== "verified" ? (
                  <>
                    <p className="text-sm text-[#b3a694]">
                      Post this code where that account can be checked ({SOCIAL_PROVIDERS.find((p) => p.id === account.provider)?.verifyNote}), then hit Verify.
                    </p>
                    <p className="text-sm font-mono text-[#ecd0ab]">{account.claimCode}</p>
                    <div className="flex flex-wrap gap-2">
                      <form action={verifySocialAccount}>
                        <input type="hidden" name="provider" value={account.provider} />
                        <input type="hidden" name="handle" value={account.handle} />
                        <Button type="submit"><BadgeCheck className="size-4 shrink-0" aria-hidden />Verify</Button>
                      </form>
                      <form action={unlinkSocialAccount}>
                        <input type="hidden" name="provider" value={account.provider} />
                        <input type="hidden" name="handle" value={account.handle} />
                        <Button type="submit" variant="secondary"><Unlink className="size-4 shrink-0" aria-hidden />Unlink</Button>
                      </form>
                    </div>
                  </>
                ) : (
                  <form action={unlinkSocialAccount}>
                    <input type="hidden" name="provider" value={account.provider} />
                    <input type="hidden" name="handle" value={account.handle} />
                    <Button type="submit" variant="secondary"><Unlink className="size-4 shrink-0" aria-hidden />Unlink</Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[#b3a694]">No accounts connected yet.</p>
        )}
        <form action={connectSocialAccount} className="mt-3 flex flex-col items-start gap-3">
          <div className="flex w-full max-w-sm flex-col gap-2 sm:flex-row">
            <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
              Platform
              <select name="provider" defaultValue="reddit" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]">
                {SOCIAL_PROVIDERS.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
              Handle
              <input
                type="text"
                name="handle"
                required
                placeholder="your handle"
                className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]"
              />
            </label>
          </div>
          <Button type="submit"><Plus className="size-4 shrink-0" aria-hidden />Connect account</Button>
          <p className="text-xs text-[#b3a694]">No passwords, no OAuth tokens — Charsi never asks for your login. Verification is a code you post publicly on that account.</p>
        </form>
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Listing alerts</h3>
        {alertsUnconfigured ? (
          <p className="text-sm text-[#b3a694]">Alerts live in the database, which isn’t configured yet.</p>
        ) : (
          <form action={saveAlertEmail} className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">
              Get one message when a card on your wishlist gets a new listing. Discord sign-in doesn’t share your email, so type the address to use — it stays the fallback when a Discord DM can’t be delivered.
            </p>
            <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
              Email for alerts
              <input
                type="email"
                name="email"
                required={!alertSettings?.email}
                defaultValue={alertSettings?.email ?? ""}
                placeholder="you@example.com"
                className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]"
              />
            </label>
            <fieldset className="flex flex-col gap-2 text-sm text-[#f3ecdf]">
              <legend className="text-[#f3ecdf]">Where to send alerts</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="channel" value="email" defaultChecked={alertChannel === "email"} />
                Email
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="channel" value="discord" defaultChecked={alertChannel === "discord"} />
                Discord DM from the Charsi bot
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="channel" value="both" defaultChecked={alertChannel === "both"} />
                Both email and Discord DM
              </label>
              <p className="text-xs text-[#b3a694]">Discord DMs need you to share a server with the Charsi bot (LowPopping). If a DM can’t be delivered, the email goes out instead.</p>
            </fieldset>
            <label className="flex items-center gap-2 text-sm text-[#f3ecdf]">
              <input type="checkbox" name="enabled" defaultChecked={alertSettings?.enabled ?? true} />
              Send me alerts about new listings
            </label>
            {alertsNotice ? <p className="text-sm text-[#ecd0ab]">{alertsNotice}</p> : null}
            <Button type="submit"><Save className="size-4 shrink-0" aria-hidden />Save alerts</Button>
          </form>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Notifications</h3>
        {notificationPrefs === null ? (
          <p className="text-sm text-[#b3a694]">Notifications live in the database, which isn’t configured yet.</p>
        ) : (
          <form action={saveNotificationPrefs} className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">
              Offers, bids, sales, orders, and ticket replies land in your notification feed (the bell in the header) and go out on the channels
              below. Discord DMs are on by default; email is opt-in. The bell’s number is everything new since your last visit — opening the
              bell or this page marks them seen. How fast: Charsi listings and Discord posts alert right away; eBay is checked every 15 minutes,
              so eBay listings and sales can take a while to surface — eBay has no push feed, so instant eBay alerts aren’t possible. See the
              full feed on the{" "}
              <Link href="/notifications" className="text-[#ecd0ab] hover:underline">
                notifications page
              </Link>
              .
            </p>
            <fieldset className="flex flex-col gap-2 text-sm text-[#f3ecdf]">
              <legend className="text-[#f3ecdf]">Where to send them</legend>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="discordDm" defaultChecked={notificationPrefs.discordDm} /> Discord DM from the Charsi bot
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="email" defaultChecked={notificationPrefs.email} /> Email — to the address saved under Listing alerts above
              </label>
              <label className="flex items-center gap-2 text-[#b3a694]">
                <input type="checkbox" name="push" disabled /> Browser notifications — coming soon
              </label>
              <label className="flex items-center gap-2 text-[#b3a694]">
                <input type="checkbox" name="sms" disabled /> Text message — coming soon, needs a sender
              </label>
            </fieldset>
            <fieldset className="flex flex-col gap-2 text-sm text-[#f3ecdf]">
              <legend className="text-[#f3ecdf]">Quiet these (everything else still notifies)</legend>
              {(
                [
                  ["offer_received", "Offers on my listings"],
                  ["offer_accepted", "My offer was accepted"],
                  ["offer_declined", "My offer was declined"],
                  ["outbid", "I was outbid"],
                  ["bid_received", "Bids on my auctions"],
                  ["favorite_listing", "New listings for my wishlist"],
                  ["favorite_sale", "Sales of cards on my wishlist"],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex items-center gap-2">
                  <input type="checkbox" name="muted" value={value} defaultChecked={notificationPrefs.mutedTypes.includes(value)} /> Mute {label}
                </label>
              ))}
              <p className="text-xs text-[#b3a694]">Sales, order updates, and ticket replies can’t be muted — they’re the money-critical ones.</p>
            </fieldset>
            <fieldset className="flex flex-col gap-2 text-sm text-[#f3ecdf]">
              <legend className="text-[#f3ecdf]">Wishlist check-in (optional)</legend>
              <p className="text-xs text-[#b3a694]">
                An occasional DM from the bot, just checking in on your wishlist — at most once a week, never more. Your instant alerts for new
                listings and sales don’t change.
              </p>
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" name="digestEnabled" defaultChecked={notificationPrefs.digestEnabled} className="h-5 w-5 shrink-0 accent-[#d4a574]" /> Send me the occasional
                wishlist check-in by Discord DM
              </label>
              <span className="flex items-center gap-4 pl-7">
                <label className="flex items-center gap-2">
                  <input type="radio" name="digestCadence" value="weekly" defaultChecked={notificationPrefs.digestCadence === "weekly"} /> Weekly
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="digestCadence" value="monthly" defaultChecked={notificationPrefs.digestCadence === "monthly"} /> Monthly
                </label>
              </span>
            </fieldset>
            {notificationsNotice ? <p className="text-sm text-[#ecd0ab]">{notificationsNotice}</p> : null}
            <Button type="submit"><Save className="size-4 shrink-0" aria-hidden />Save notifications</Button>
          </form>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Sales announcements</h3>
        <form action={saveAnnouncementConsent} className="flex flex-col items-start gap-3">
          <p className="text-sm text-[#b3a694]">
            When one of your cards sells on Charsi, the bot posts it to the announcements channel — card and price. Your name is only shown if you opt in here.
          </p>
          <label className="flex items-center gap-2 text-sm text-[#f3ecdf]">
            <input type="checkbox" name="announce_seller_name" defaultChecked={announceSellerName} />
            Show my name on sale announcements
          </label>
          {announceNotice ? <p className="text-sm text-[#ecd0ab]">{announceNotice}</p> : null}
          <Button type="submit">Save announcements</Button>
        </form>
      </section>

            <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Support</h3>
        <p className="text-sm text-[#b3a694]">
          Something wrong with an order? Open a ticket from the order itself — the “Get help with this order” link on any order — or{" "}
          <Link href="/support/tickets" className="text-[#ecd0ab] hover:underline">
            see your support tickets
          </Link>
          .
        </p>
      </section>
    </div>
  );
}

/** Slice 12: grant the Seller badge — Discord account 30+ days old + a one-click attestation. The grant itself goes through the single funnel grantSellerBadge (seller-badge.ts). */
async function verifySellerBadge(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account?badge=error");
  const attested = formData.get("attested") === "on";
  try {
    const result = await grantSellerBadge(user.id, { attested });
    if (result.granted) redirect("/account?badge=granted");
    if (result.badge) redirect("/account?badge=already");
    if (!result.eligibility.eligible) {
      const reason = result.eligibility.reasons[0];
      redirect(`/account?badge=${reason === "account-too-new" ? "too-new" : reason === "unknown-account-age" ? "unknown-age" : "attestation"}`);
    }
    // Eligible but no badge came back: the badge table is not there
    // yet (migration 020 not applied).
    redirect("/account?badge=error");
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account?badge=error");
    throw error;
  }
}

/** Slice 12: the Seller-badge grant notice, read from ?badge=... . A separate
 * async component so the page signature (shared with slice 10's announce
 * param) stays untouched. */
async function BadgeNotice({ searchParams }: { searchParams?: Promise<{ badge?: string; alerts?: string; payouts?: string; announce?: string }> }) {
  const { badge } = (await searchParams) ?? {};
  const notice = badge ? (BADGE_NOTICES[badge] ?? null) : null;
  return notice ? <p className="text-sm text-[#ecd0ab]">{notice}</p> : null;
}
