import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { MessagesInbox } from "@/components/messages-inbox";
import { listConversationsForUser } from "@/lib/conversations-store";
import { DatabaseUnavailableError } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Messages · Charsi" };

/**
 * Messages inbox (Dec 25, 2026 — messaging build): every thread the
 * user is in, buyer or seller, newest message first. The bell is the
 * quick view for notifications; this is the whole conversation list.
 */
export default async function MessagesPage() {
  const user = await currentUser();
  if (!user) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Messages</h1>
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">Sign in with Discord to see your messages.</p>
            <Link href="/api/auth/discord" className={CTA_LINK_PRIMARY_CLASS}>
              Sign in with Discord
            </Link>
          </div>
        </main>
      </div>
    );
  }
  let threads: Awaited<ReturnType<typeof listConversationsForUser>> = [];
  let unconfigured = false;
  try {
    threads = await listConversationsForUser(user.id);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  const unread = threads.filter((thread) => thread.unread).length;
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Messages</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Your conversations with buyers and sellers — ask a question from a listing and the thread lives here, with the
            seller&apos;s reply.
          </p>
        </div>
        {unconfigured ? (
          <p className="text-sm text-[#b3a694]">Messages live in the database, which isn’t configured yet.</p>
        ) : (
          <MessagesInbox initialThreads={threads} initialUnread={unread} />
        )}
      </main>
    </div>
  );
}
