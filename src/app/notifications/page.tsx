import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { NotificationCenter } from "@/components/notification-center";
import { DatabaseUnavailableError } from "@/lib/db";
import { listNotifications } from "@/lib/notifications";
import { currentUser } from "@/lib/session";
import { CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Notifications · Charsi" };

/**
 * Notification center page (slice 22, spec §25): the full feed —
 * offers, bids, sales, orders, ticket replies, and wishlist matches.
 * The bell in the header is the quick view; this is the whole
 * history. (Saved searches are gone — Dec 25, ~02:53am — the
 * wishlist is the only watch.)
 */
export default async function NotificationsPage() {
  const user = await currentUser();
  if (!user) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Notifications</h1>
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">Sign in with Discord to see your notifications.</p>
            <Link href="/api/auth/discord" className={CTA_LINK_PRIMARY_CLASS}>
              Sign in with Discord
            </Link>
          </div>
        </main>
      </div>
    );
  }
  let notifications: Awaited<ReturnType<typeof listNotifications>> = [];
  let unconfigured = false;
  try {
    notifications = await listNotifications(user.id, { limit: 100 });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Notifications</h1>
          {/* IA slice 4: one feed, two doors — the bell dropdown and this
              full feed show the same notifications. */}
          <p className="mt-2 text-sm text-[#b3a694]">One feed, two doors — the bell in the header and this page show the same notifications.</p>
          <p className="mt-2 text-sm text-[#b3a694]">
            Everything in one place — offers, bids, sales, orders, ticket replies, and matches for your wishlist. Change which
            channels these go out on from your{" "}
            <Link href="/account" className="text-[#ecd0ab] hover:underline">
              account settings
            </Link>
            .
          </p>
        </div>
        {unconfigured ? (
          <p className="text-sm text-[#b3a694]">Notifications live in the database, which isn’t configured yet.</p>
        ) : (
          <NotificationCenter initialNotifications={notifications} />
        )}
      </main>
    </div>
  );
}
