import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/tooltip";
import { Save } from "lucide-react";
import { DatabaseUnavailableError } from "@/lib/db";
import { getAlertChannel, getAlertSettings, parseAlertChannel, setAlertChannel, setAlertsEnabled, upsertAlertSettings, validateAlertEmail, type AlertChannel } from "@/lib/favorites-store";
import { getAnnounceSellerName, setAnnounceSellerName } from "@/lib/user-preferences";
import { getNotificationPreferences, saveNotificationPreferences, type NotificationPreferences } from "@/lib/notifications";
import { parseDigestCadence } from "@/lib/wishlist-digest";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Notifications · Charsi" };

const ALERT_NOTICES: Record<string, string> = {
  saved: "Alerts saved. You’ll get one message when a card on your wishlist gets a new listing.",
  "saved-nochannel": "Alerts saved for email. The Discord channel choice needs the database update (migration 010) before it can be saved.",
  disabled: "Listing alerts turned off.",
  invalid: "Enter a valid email address.",
  error: "Alerts live in the database, which isn’t configured yet.",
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

/**
 * Notifications settings, moved out of /account (IA restructure slice 1):
 * the three notification-adjacent sections that used to live on the
 * account page — Listing alerts (§7), Notifications (§8), Sales
 * announcements (§9) — now live here as one page, "Everything Charsi
 * tells you." Same stores, same forms, same save actions, same copy;
 * only the route changed. /account keeps a one-line summary row that
 * links here.
 */
export default async function NotificationsSettingsPage({ searchParams }: { searchParams?: Promise<{ alerts?: string; announce?: string; notifications?: string }> }) {
  const user = await currentUser();
  const { alerts, announce, notifications } = (await searchParams) ?? {};

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">
            Notifications{" "}
            {/* IA slice 5 (§4.4): the "how notifications work" intro that
                used to sit here as a paragraph lives in this tooltip —
                same wording, one tap away. The eBay-speed sentence is
                repeated in the eBay note under Notification channels,
                where it answers the question in context. */}
            <Tooltip label="How notifications work">
              Offers, bids, sales, orders, and ticket replies land in your notification feed (the bell in the header) and go out on the
              channels below. Discord DMs are on by default; email is opt-in. The bell&apos;s number is everything new since your last
              visit — opening the bell or this page marks them seen. How fast: Charsi listings and Discord posts alert right away; eBay is
              checked every 15 minutes, so eBay listings and sales can take a while to surface — eBay has no push feed, so instant eBay
              alerts aren&apos;t possible. See the full feed on the{" "}
              <Link href="/notifications" className="text-[#ecd0ab] hover:underline">
                notifications page
              </Link>
              .
            </Tooltip>
          </h1>
          <p className="mt-2 text-sm text-[#b3a694]">Everything Charsi tells you — new-listing alerts, notification channels, and sale announcements.</p>
        </div>
        <AccountTabs current="settings" />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your notification settings.</p>
            <SignInButton />
          </div>
        ) : (
          <NotificationsSettingsBody
            userId={user.id}
            alertsNotice={alerts ? (ALERT_NOTICES[alerts] ?? null) : null}
            announceNotice={announce ? (ANNOUNCE_NOTICES[announce] ?? null) : null}
            notificationsNotice={notifications ? (NOTIFICATIONS_NOTICES[notifications] ?? null) : null}
          />
        )}
      </main>
    </div>
  );
}

/** Save the alert email + channel from the notifications-page form, then reload with a one-line notice. */
async function saveAlertEmail(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/notifications?alerts=error");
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
  redirect(`/account/notifications?alerts=${outcome}`);
}

/** Save notification channel toggles + muted event kinds (slice 22). */
async function saveNotificationPrefs(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/notifications?notifications=error");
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
    redirect(`/account/notifications?notifications=${saved ? "saved" : "error"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account/notifications?notifications=error");
    throw error;
  }
}

/** Save the sales-announcement name consent (slice 10): off by default, the seller opts in. */
async function saveAnnouncementConsent(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/notifications?announce=error");
  const consented = formData.get("announce_seller_name") === "on";
  try {
    const saved = await setAnnounceSellerName(user.id, consented);
    redirect(`/account/notifications?announce=${saved ? (consented ? "saved" : "saved-off") : "needs-update"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account/notifications?announce=error");
    throw error;
  }
}

async function NotificationsSettingsBody({ userId, alertsNotice, announceNotice, notificationsNotice }: { userId: string; alertsNotice: string | null; announceNotice: string | null; notificationsNotice: string | null }) {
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

  return (
    <div className="flex flex-col gap-6">
      <section id="new-listing-alerts" className="scroll-mt-6 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">New-listing alerts</h3>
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

      <section id="notification-channels" className="scroll-mt-6 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Notification channels</h3>
        {notificationPrefs === null ? (
          <p className="text-sm text-[#b3a694]">Notifications live in the database, which isn’t configured yet.</p>
        ) : (
          <form action={saveNotificationPrefs} className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">
              Offers, bids, sales, orders, and ticket replies land in your notification feed (the bell in the header) and go out on the
              channels below.
            </p>
            <p className="text-xs text-[#b3a694]">
              eBay alerts can take a while to surface.{" "}
              <Tooltip label="Why eBay alerts are slow">
                Charsi listings and Discord posts alert right away; eBay is checked every 15 minutes, so eBay listings and sales can take
                a while to surface — eBay has no push feed, so instant eBay alerts aren&apos;t possible.
              </Tooltip>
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
              <legend className="text-[#f3ecdf]">
                Quiet these (everything else still notifies){" "}
                {/* IA slice 5 (§4.4): the "can't be muted" line lives in
                    this tooltip on the mute-toggles heading — same
                    wording, one tap away. */}
                <Tooltip label="What can't be muted">Sales, order updates, and ticket replies can&apos;t be muted — they&apos;re the money-critical ones.</Tooltip>
              </legend>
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

      <section id="sale-announcements" className="scroll-mt-6 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Sale announcements</h3>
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
    </div>
  );
}
