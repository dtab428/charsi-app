import type { Metadata } from "next";
import Link from "next/link";
import { SignInButton, SignOutButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { CurrencySelect } from "@/components/currency";
import { AccountAnchorRedirect } from "@/components/account-anchor-redirect";
import { ListRow, ListRowAside, ListRowBody, ListRowMeta, ListRowMetaText, ListRowTile, ListRowTitle, ListRows } from "@/components/list-row";
import { Tooltip } from "@/components/tooltip";
import { DatabaseUnavailableError } from "@/lib/db";
import { isAdminUserId } from "@/lib/admin";
import { getAlertChannel, getAlertSettings } from "@/lib/favorites-store";
import { getAnnounceSellerName } from "@/lib/user-preferences";
import { getBankLast4, getConnectAccount } from "@/lib/connect";
import { getGuildConfig } from "@/lib/guild-config";
import { getNotificationPreferences } from "@/lib/notifications";
import { discordAccountAgeDays } from "@/lib/reputation";
import { accountAgeLabel } from "@/lib/reputation-pure";
import { getSellerBadge, sellerBadgeLine } from "@/lib/seller-badge";
import { listConnectedAccounts, SOCIAL_PROVIDERS } from "@/lib/social-accounts";
import { listSharedServers } from "@/lib/seller-loop";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Account · Charsi" };

/**
 * Account hub (IA restructure slice 3): /account stops being a
 * settings page and becomes a slim hub — identity card + one summary
 * row per area, each linking to the page that manages it. The ten
 * sections became four focused pages (Notifications in slice 1,
 * Payouts in slice 2, Connected accounts in this slice, Servers
 * already at /servers/my), the Seller badge moved to the Seller
 * Dashboard, and Support is a link row. Nothing on the hub has a
 * save button except the currency select. No info lost: every
 * section/control on the old page has a named home (see the
 * per-row comments below).
 */
export default async function AccountPage() {
  const user = await currentUser();

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <AccountAnchorRedirect />
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Account</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Who you&apos;re signed in as, and the state of payouts, servers, notifications, connected accounts, and your seller badge — each one tap from the page that manages it.</p>
        </div>
        <AccountTabs current="settings" />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your account.</p>
            <SignInButton />
          </div>
        ) : (
          <AccountBody userId={user.id} userName={user.name} />
        )}
      </main>
    </div>
  );
}

async function AccountBody({ userId, userName }: { userId: string; userName: string }) {
  // Notification settings now live on /account/notifications (IA
  // restructure slice 1) — this page only reads them to render the
  // one-line summary row that links there. No forms, no saves here.
  let alertSettings = null as Awaited<ReturnType<typeof getAlertSettings>> | null;
  try {
    alertSettings = await getAlertSettings(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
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
  // 020 is applied — never an error page. The grant flow and the
  // eligibility explainer live on the Seller Dashboard now (IA slice
  // 3) — this page only reads the badge to render the one-line
  // status row that links there. Account age comes from the Discord
  // snowflake itself (reputation.ts), so no lookup is needed.
  let sellerBadge = null as Awaited<ReturnType<typeof getSellerBadge>> | null;
  let sellerAccountAgeDays: number | null = null;
  try {
    sellerBadge = await getSellerBadge(userId);
    sellerAccountAgeDays = discordAccountAgeDays(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Spec §36.2: connected social accounts. Empty until migration 046
  // is applied — never an error page. The link/verify/unlink forms
  // live on /account/connected now (IA slice 3) — this page only
  // reads them to render the one-line summary row that links there.
  let connectedAccounts: Awaited<ReturnType<typeof listConnectedAccounts>> = [];
  try {
    connectedAccounts = await listConnectedAccounts(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Payouts (migration 009) now live on /account/payouts (IA
  // restructure slice 2) — this page only reads the Connect state to
  // render the one-line summary row that links there. No forms, no
  // saves here. Reads as "not set up" when the table isn't there yet,
  // never an error page — exactly like the section used to render.
  // The refresh-on-landing re-read lives on the payouts page now:
  // Stripe sends the seller back there (?payouts=done / refresh),
  // not here.
  let payoutsState = null as { status: string; bankLast4: string | null } | null;
  try {
    const connect = await getConnectAccount(userId);
    if (connect) {
      const bankLast4 = connect.onboardingStatus === "ready" ? await getBankLast4(userId) : null;
      payoutsState = { status: connect.onboardingStatus, bankLast4 };
    }
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  // Slice 17 (§26 B4): the enlisted Discord servers this user shares
  // with Charsi. The full management UI — billing, channels the bot
  // reads, cancel, remove, leave — lives on /servers/my only (IA
  // slice 3 deleted the account-page copy); this page only reads
  // each server's stakeholder/member role to render the one-line
  // summary row that links there. Empty before migration 018.
  let sharedServers: Awaited<ReturnType<typeof listSharedServers>> = [];
  try {
    sharedServers = await listSharedServers(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }
  const serverRoleLabels: string[] = [];
  for (const server of sharedServers) {
    let isOwner: boolean | null = null;
    try {
      const config = await getGuildConfig(server.guildId);
      isOwner = config?.ownerId != null ? config.ownerId === userId : null;
    } catch (error) {
      if (!(error instanceof DatabaseUnavailableError)) throw error;
    }
    serverRoleLabels.push(isOwner === null ? server.name : `${server.name} (${isOwner ? "stakeholder" : "member"})`);
  }

  // One-line notification state for the summary row (IA slice 1):
  // alerts on/off + channel, DM/email channels, how many kinds are
  // muted, and whether the seller's name shows on announcements.
  // Anything unreadable just drops out of the line — the row still
  // links to the page that manages it.
  const notificationSummaryParts: string[] = [];
  if (notificationPrefs === null) {
    notificationSummaryParts.push("Settings unavailable right now");
  } else {
    notificationSummaryParts.push(notificationPrefs.discordDm ? "Discord DM on" : "Discord DM off");
    notificationSummaryParts.push(notificationPrefs.email ? "Email on" : "Email off");
    if (notificationPrefs.mutedTypes.length > 0) {
      notificationSummaryParts.push(`${notificationPrefs.mutedTypes.length} muted`);
    }
  }
  if (alertSettings) {
    const channelLabel = alertChannel === "discord" ? "Discord DM" : alertChannel === "both" ? "email + Discord DM" : "email";
    notificationSummaryParts.push(alertSettings.enabled ? `Wishlist alerts on (${channelLabel})` : "Wishlist alerts off");
  }
  notificationSummaryParts.push(announceSellerName ? "Name shown on announcements" : "Name hidden on announcements");
  const notificationSummary = notificationSummaryParts.join(" · ");

  // One-line payout state for the summary row (IA slice 2): the same
  // status the payouts section renders, in a few words. An unreadable or
  // missing row reads as "not set up", exactly like the section did —
  // the row still links to the page that manages it.
  const payoutSummary =
    payoutsState?.status === "ready"
      ? `Payouts ready${payoutsState.bankLast4 ? ` · bank ••${payoutsState.bankLast4}` : ""}`
      : payoutsState?.status === "pending"
        ? "Verification in progress"
        : payoutsState?.status === "incomplete"
          ? "Payout setup isn't finished yet"
          : "Not set up — Connect your bank to get paid";

  // One-line servers state for the summary row (IA slice 3): how many
  // servers, each with the viewer's role in it. The full cards —
  // billing, channels, cancel, remove, leave — live on /servers/my.
  const serversSummary =
    serverRoleLabels.length === 0
      ? "No servers yet — enlist one to sell from Discord"
      : `${serverRoleLabels.length} ${serverRoleLabels.length === 1 ? "server" : "servers"} · ${serverRoleLabels.join(", ")}`;

  // One-line connected-accounts state for the summary row (IA slice 3):
  // how many linked, each with its platform and handle. The
  // link/verify/unlink forms live on /account/connected.
  const connectedSummary =
    connectedAccounts.length === 0
      ? "No accounts linked yet — link Reddit, Instagram, X, Facebook, or eBay"
      : `${connectedAccounts.length} linked · ${connectedAccounts
          .map((account) => `${SOCIAL_PROVIDERS.find((p) => p.id === account.provider)?.label ?? account.provider} · ${account.displayHandle}`)
          .join(", ")}`;

  // One-line seller-badge state for the summary row (IA slice 3): the
  // same line the badge card shows, or the nudge to get one. The
  // grant flow and explainer live on the Seller Dashboard.
  const badgeSummary = sellerBadge ? sellerBadgeLine(sellerBadge) : "No Seller badge yet — verify on your seller dashboard";

  // Identity: Discord account age in plain words, from the snowflake.
  // Unknown age just drops the line — the name still shows.
  const accountAge = sellerAccountAgeDays === null ? null : accountAgeLabel(sellerAccountAgeDays);
  const accountAgeLine = accountAge === null ? null : `Discord account ${accountAge} old`;

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Signed in</h3>
        <p className="text-sm text-[#f3ecdf]">
          {userName} · Discord
        </p>
        {accountAgeLine ? <p className="mt-1 text-sm text-[#b3a694]">{accountAgeLine}</p> : null}
        <div className="mt-3">
          <SignOutButton />
        </div>
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <ListRows>
          <ListRow>
            <ListRowTile label="Bank" />
            <ListRowBody>
              <ListRowTitle>Payouts</ListRowTitle>
              <ListRowMeta>
                <ListRowMetaText>{payoutSummary}</ListRowMetaText>
              </ListRowMeta>
            </ListRowBody>
            <ListRowAside>
              <Link href="/account/payouts" className="text-[#ecd0ab] hover:underline">
                Manage →
              </Link>
            </ListRowAside>
          </ListRow>
          <ListRow>
            <ListRowTile label="Server" />
            <ListRowBody>
              {/* IA slice 5 (§4.4): the fee math lives in the "Plan pricing"
                  tooltip on this row, one tap away — the hub row itself
                  never carried the fee line, so this is the hub's copy
                  of the same wording the server surfaces carry. */}
              <ListRowTitle>
                Servers{" "}
                <Tooltip label="Plan pricing">$19/mo + 2% per sale (seller pays, ~5% total with Stripe).</Tooltip>
              </ListRowTitle>
              <ListRowMeta>
                <ListRowMetaText>{serversSummary}</ListRowMetaText>
              </ListRowMeta>
            </ListRowBody>
            <ListRowAside>
              <Link href="/servers/my" className="text-[#ecd0ab] hover:underline">
                Manage →
              </Link>
            </ListRowAside>
          </ListRow>
          <ListRow>
            <ListRowTile label="Alerts" />
            <ListRowBody>
              <ListRowTitle>Notifications</ListRowTitle>
              <ListRowMeta>
                <ListRowMetaText>{notificationSummary}</ListRowMetaText>
              </ListRowMeta>
            </ListRowBody>
            <ListRowAside>
              <Link href="/account/notifications" className="text-[#ecd0ab] hover:underline">
                Manage →
              </Link>
            </ListRowAside>
          </ListRow>
          <ListRow>
            <ListRowTile label="Social" />
            <ListRowBody>
              <ListRowTitle>Connected accounts</ListRowTitle>
              <ListRowMeta>
                <ListRowMetaText>{connectedSummary}</ListRowMetaText>
              </ListRowMeta>
            </ListRowBody>
            <ListRowAside>
              <Link href="/account/connected" className="text-[#ecd0ab] hover:underline">
                Manage →
              </Link>
            </ListRowAside>
          </ListRow>
          <ListRow>
            <ListRowTile label="Badge" />
            <ListRowBody>
              <ListRowTitle>Seller badge</ListRowTitle>
              <ListRowMeta>
                <ListRowMetaText>{badgeSummary}</ListRowMetaText>
              </ListRowMeta>
            </ListRowBody>
            <ListRowAside>
              <Link href="/account/seller#seller-badge" className="text-[#ecd0ab] hover:underline">
                View →
              </Link>
            </ListRowAside>
          </ListRow>
          {/* Display currency (Dan, Dec 25): the persistent home for the
              preference — the header switcher stays, but this is where it
              lives as a setting. IA slice 5 (§4.4): the "checkout always
              charges in USD" line lives in the tooltip on the row, not as
              a visible paragraph — same wording, one tap away. Saved in the
              browser (localStorage), so it follows this device, not the
              account — cross-device persistence is a known gap, not a bug
              to silently paper over. */}
          <ListRow>
            <ListRowTile label="Money" />
            <ListRowBody>
              <ListRowTitle>
                Display currency{" "}
                <Tooltip label="How display currency works">Checkout always charges in US dollars — this only changes how prices are shown.</Tooltip>
              </ListRowTitle>
              <div className="mt-2">
                <CurrencySelect label="Display currency" />
              </div>
            </ListRowBody>
          </ListRow>
          <ListRow>
            <ListRowTile label="Help" />
            <ListRowBody>
              <ListRowTitle>Support</ListRowTitle>
              <ListRowMeta>
                <ListRowMetaText>Open a ticket from any order, or see your tickets.</ListRowMetaText>
              </ListRowMeta>
            </ListRowBody>
            <ListRowAside>
              <Link href="/support/tickets" className="text-[#ecd0ab] hover:underline">
                View →
              </Link>
            </ListRowAside>
          </ListRow>
          {/* Admin (spec §37): the platform-operator panel — clients,
              servers, purchases, limits, cron health. Rendered
              server-side ONLY when the signed-in user is the admin
              (ADMIN_DISCORD_USER_ID); anyone else gets no row at all —
              no link, no trace. The /admin page itself 404s for
              non-admins, so this row is discoverability, not the gate. */}
          {isAdminUserId(userId) ? (
            <ListRow>
              <ListRowTile label="Admin" />
              <ListRowBody>
                <ListRowTitle>Admin</ListRowTitle>
                <ListRowMeta>
                  <ListRowMetaText>Platform operator view — clients, servers, purchases, limits, and cron health.</ListRowMetaText>
                </ListRowMeta>
              </ListRowBody>
              <ListRowAside>
                <Link href="/admin" className="text-[#ecd0ab] hover:underline">
                  Open →
                </Link>
              </ListRowAside>
            </ListRow>
          ) : null}
        </ListRows>
      </section>
    </div>
  );
}
