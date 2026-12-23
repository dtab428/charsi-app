import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountMenu, SiteHeader } from "@/components/account-menu";
import { CancelListingButton } from "@/components/cancel-listing-button";
import { DatabaseSetupNotice } from "@/components/listings";
import { PayoutsSection } from "@/components/payouts-section";
import { Button } from "@/components/ui/button";
import { fetchGuildChannels } from "@/lib/discord-guild";
import { billingLabel, listMonitoredChannels, listServersOwnedBy } from "@/lib/guild-config";
import { getBankLast4, getConnectAccount } from "@/lib/connect";
import { DatabaseUnavailableError } from "@/lib/db";
import { getAlertChannel, getAlertSettings, parseAlertChannel, setAlertChannel, setAlertsEnabled, upsertAlertSettings, validateAlertEmail, type AlertChannel } from "@/lib/favorites-store";
import { getAnnounceSellerName, setAnnounceSellerName } from "@/lib/user-preferences";
import { money } from "@/lib/format";
import { listBuyerOffers, listListings } from "@/lib/marketplace-store";
import { listOrdersForUser } from "@/lib/order-store";
import { listSharedServers } from "@/lib/seller-loop";
import type { Order } from "@/lib/orders";
import { discordAccountAgeDays } from "@/lib/reputation";
import { getSellerBadge, grantSellerBadge, badgeEligibility, badgeEligibilityNote, sellerBadgeLine } from "@/lib/seller-badge";
import { feeFramingLine } from "@/lib/server-billing";
import { SEED_ORDERS, SEED_ORDERS_NOTE } from "@/lib/seed-orders";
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
  done: "Thanks — payout setup is complete on Stripe’s side. The status below can take a moment to update.",
  refresh: "You left payout setup part-way — use the button below to pick up where you left off.",
};

const ANNOUNCE_NOTICES: Record<string, string> = {
  saved: "Saved. Your name will be shown on sale announcements from now on.",
  "saved-off": "Saved. Sale announcements will name the card and price only, never you.",
  "needs-update": "That choice needs the database update (migration 017) before it can be saved.",
  error: "That didn’t save right now.",
};

export default async function AccountPage({ searchParams }: { searchParams?: Promise<{ alerts?: string; payouts?: string; announce?: string }> }) {
  const user = await currentUser();
  const { alerts, payouts, announce } = (await searchParams) ?? {};

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Account</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Your listings, your offers, and your order history.</p>
        </div>
        <BadgeNotice searchParams={searchParams} />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your account.</p>
            <AccountMenu />
          </div>
        ) : (
          <AccountBody userId={user.id} userName={user.name} alertsNotice={alerts ? (ALERT_NOTICES[alerts] ?? null) : null} payoutsNotice={payouts ? (PAYOUT_NOTICES[payouts] ?? null) : null} announceNotice={announce ? (ANNOUNCE_NOTICES[announce] ?? null) : null} />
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

async function AccountBody({ userId, userName, alertsNotice, payoutsNotice, announceNotice }: { userId: string; userName: string; alertsNotice: string | null; payoutsNotice: string | null; announceNotice: string | null }) {
  let listings = null as Awaited<ReturnType<typeof listListings>> | null;
  let offers = null as Awaited<ReturnType<typeof listBuyerOffers>> | null;
  let unconfigured = false;
  try {
    [listings, offers] = await Promise.all([listListings({ sellerId: userId, status: "all", limit: 50 }), listBuyerOffers(userId)]);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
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
  // Payouts (migration 009) and real orders: both read as "not set up"
  // when the tables aren't there yet, never an error page.
  let payoutsInitial = null as React.ComponentProps<typeof PayoutsSection>["initial"];
  let realOrders: Order[] = [];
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
  try {
    const connect = await getConnectAccount(userId);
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
    realOrders = await listOrdersForUser(userId);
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
  // Slice §35 (spec §35): the servers this user OWNS and enlisted —
  // the "Your server" section, with Owner badge, pilot/subscription
  // status, and which channels Charsi is reading. Ownership is the
  // owner_id Discord verified at enlistment. Channel names come from
  // the bot's guild read; when the bot cannot be reached the ids
  // still show, so the section never hides what Charsi reads.
  // Empty before migration 019.
  let ownedServers: Awaited<ReturnType<typeof listServersOwnedBy>> = [];
  const ownedChannels = new Map<string, { id: string; name: string }[]>();
  try {
    ownedServers = await listServersOwnedBy(userId);
    for (const server of ownedServers) {
      const monitored = await listMonitoredChannels(server.guildId).catch(() => []);
      const enabled = monitored.filter((channel) => channel.enabled);
      if (enabled.length === 0) {
        ownedChannels.set(server.guildId, []);
        continue;
      }
      const names = new Map((await fetchGuildChannels(server.guildId)).map((channel) => [channel.id, channel.name]));
      ownedChannels.set(
        server.guildId,
        enabled.map((channel) => ({ id: channel.channelId, name: names.get(channel.channelId) ?? channel.channelId })),
      );
    }
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }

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
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your servers</h3>
        {ownedServers.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {ownedServers.map((server) => {
              const channels = ownedChannels.get(server.guildId) ?? [];
              const iconUrl = server.branding.iconUrl;
              return (
                <li key={server.guildId} className="flex items-start gap-3 rounded-xl border border-white/10 p-3">
                  {iconUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={iconUrl} alt="" width={40} height={40} className="size-10 shrink-0 rounded-full" />
                  ) : (
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-sm font-medium">
                      {server.name.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-[#f3ecdf]">
                      <span>Your server</span>
                      <span className="truncate">{server.name}</span>
                      <span className="rounded-full bg-[#d4a574] px-2 py-0.5 text-xs font-medium text-[#1c1814]">Owner</span>
                    </p>
                    <p className="mt-0.5 text-sm text-[#b3a694]">{billingLabel(server)}</p>
                    <p className="mt-0.5 text-sm text-[#b3a694]">
                      {channels.length > 0
                        ? `Charsi is reading: ${channels.map((channel) => `#${channel.name}`).join(", ")}`
                        : "Charsi is reading nothing from this server yet — no channels opted in."}
                    </p>
                    <p className="mt-1 text-sm">
                      <Link href={`/servers/${server.guildId}`} className="text-[#ecd0ab] hover:underline">
                        View storefront
                      </Link>
                      {" · "}
                      <Link href={`/servers/${server.guildId}/settings`} className="text-[#ecd0ab] hover:underline">
                        Settings
                      </Link>
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-[#b3a694]">
            You haven&apos;t enlisted a server yet. Enlist one and it shows up here as your server — with its pilot/subscription status
            and the channels Charsi is reading.
          </p>
        )}
        <p className="mt-3 text-sm">
          <Link href="/servers/join" className="text-[#ecd0ab] hover:underline">
            Add a server →
          </Link>
        </p>
        {sharedServers.length > 0 ? (
          <>
            <h4 className="mt-4 mb-2 text-[10px] font-medium tracking-[0.16em] text-[#b3a694] uppercase">Servers you share with Charsi</h4>
            <ul className="flex flex-col gap-1">
              {sharedServers.map((server) => (
                <li key={server.guildId} className="text-sm text-[#f3ecdf]">
                  {server.name}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-[#b3a694]">
              Listings from your posts in these servers show up under My listings — signing in is the claim: they’re yours to review and publish.
            </p>
          </>
        ) : (
          <p className="mt-3 text-sm text-[#b3a694]">
            You don’t share a Charsi server yet. Once the Charsi bot is in a server you’re in, it shows up here — and listings from your posts there show up under My listings.
          </p>
        )}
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
            <Button type="submit">Verify me as a seller</Button>
          </form>
        )}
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
            <Button type="submit">Save alerts</Button>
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
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My listings</h3>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : listings && listings.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {listings.map((listing) => (
              <li key={listing.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  <Link href={`/listings/${listing.id}`} className="text-[#f3ecdf] hover:underline">
                    {listing.card?.name ?? listing.cardId} · {listing.printLabel}
                  </Link>{" "}
                  <span className="text-[#b3a694]">
                    {money(listing.priceCents / 100, "USD")} · {listing.status}
                    {listing.status === "draft" ? " — review to publish" : ""}
                  </span>
                </span>
                {listing.status === "active" || listing.status === "reserved" ? <CancelListingButton listingId={listing.id} /> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#b3a694]">No listings yet. List a copy from your collection.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">My offers</h3>
        {unconfigured ? (
          <p className="text-sm text-[#b3a694]">Offers live in the database, which isn’t configured yet.</p>
        ) : offers && offers.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {offers.map((offer) => (
              <li key={offer.id} className="text-sm">
                <Link href={`/listings/${offer.listingId}`} className="text-[#f3ecdf] hover:underline">
                  {money(offer.amountCents / 100, "USD")}
                </Link>{" "}
                <span className="text-[#b3a694]">· {offer.status}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#b3a694]">No offers yet.</p>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Order history</h3>
        {realOrders.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {realOrders.map((order) => (
              <li key={order.id}>
                <Link
                  href={`/account/orders/${order.id}`}
                  className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg px-2 py-1 text-sm hover:bg-white/5"
                >
                  <span className="text-[#f3ecdf]">
                    {order.cardName} · {order.printLabel}{" "}
                    <span className="text-[#b3a694]">
                      {order.role === "sold" ? "sold" : "bought"} · {order.date}
                    </span>
                  </span>
                  <span className="flex items-baseline gap-3">
                    <span className="text-xs text-[#b3a694]">{order.status}</span>
                    <span className="font-serif text-lg text-[#f3ecdf]">{money(order.priceCents / 100, "USD")}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mb-3 text-sm text-[#b3a694]">No real orders yet.</p>
        )}
        <p className="mb-3 text-xs text-[#b3a694]">{SEED_ORDERS_NOTE}</p>
        <ul className="flex flex-col gap-3">
          {SEED_ORDERS.map((order) => (
            <li key={order.id}>
              <Link
                href={`/account/orders/${order.id}`}
                className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg px-2 py-1 text-sm hover:bg-white/5"
              >
                <span className="text-[#f3ecdf]">
                  {order.cardName} · {order.printLabel}{" "}
                  <span className="text-[#b3a694]">
                    {order.role === "sold" ? "sold" : "bought"} · {order.date}
                  </span>
                </span>
                <span className="flex items-baseline gap-3">
                  <span className="text-xs text-[#b3a694]">{order.status}</span>
                  <span className="font-serif text-lg text-[#f3ecdf]">{money(order.priceCents / 100, "USD")}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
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
