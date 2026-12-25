import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { NotificationCenter } from "@/components/notification-center";
import { DatabaseUnavailableError } from "@/lib/db";
import { listNotifications, listSavedSearches } from "@/lib/notifications";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Notifications · Charsi" };

/**
 * Notification center page (slice 22, spec §25): the full feed —
 * offers, bids, sales, orders, ticket replies, wishlist and
 * saved-search matches — plus saved-search management. The bell in
 * the header is the quick view; this is the whole history.
 */
export default async function NotificationsPage() {
  const user = await currentUser();
  if (!user) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Notifications</h1>
          <p className="text-sm text-[#b3a694]">
            <Link href="/api/auth/discord" className="text-[#ecd0ab] hover:underline">
              Sign in with Discord
            </Link>{" "}
            to see your notifications.
          </p>
        </main>
      </div>
    );
  }
  let notifications: Awaited<ReturnType<typeof listNotifications>> = [];
  let searches: Awaited<ReturnType<typeof listSavedSearches>> = [];
  let unconfigured = false;
  try {
    [notifications, searches] = await Promise.all([listNotifications(user.id, { limit: 100 }), listSavedSearches(user.id)]);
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
          <p className="mt-2 text-sm text-[#b3a694]">
            Everything in one place — offers, bids, sales, orders, ticket replies, and matches for your wishlist and saved searches. Change which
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
          <NotificationCenter initialNotifications={notifications} initialSearches={searches} />
        )}
      </main>
    </div>
  );
}
