import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { MessageThread } from "@/components/message-thread";
import { getConversation, listConversationsForUser, listMessages } from "@/lib/conversations-store";
import { DatabaseUnavailableError } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { isAdminUserId } from "@/lib/social-accounts";
import { CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Message thread · Charsi" };

/** One DM thread: the item header, the messages, the send box. Participants + platform admin only. */
export default async function MessageThreadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Messages</h1>
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">Sign in with Discord to see this thread.</p>
            <Link href="/api/auth/discord" className={CTA_LINK_PRIMARY_CLASS}>
              Sign in with Discord
            </Link>
          </div>
        </main>
      </div>
    );
  }
  let conversation: Awaited<ReturnType<typeof getConversation>> = null;
  let unconfigured = false;
  try {
    conversation = await getConversation(id);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  if (unconfigured) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Messages</h1>
          <p className="text-sm text-[#b3a694]">Messages live in the database, which isn’t configured yet.</p>
        </main>
      </div>
    );
  }
  if (!conversation) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Messages</h1>
          <p className="text-sm text-[#b3a694]">No thread like that — it may not exist yet.</p>
          <p className="text-sm text-[#b3a694]">
            <Link href="/messages" className={CTA_LINK_CLASS}>
              Back to your messages
            </Link>
          </p>
        </main>
      </div>
    );
  }
  const isParticipant = conversation.buyerId === user.id || conversation.sellerId === user.id;
  if (!isParticipant && !isAdminUserId(user.id)) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Messages</h1>
          <p className="text-sm text-[#b3a694]">That thread isn’t yours.</p>
          <p className="text-sm text-[#b3a694]">
            <Link href="/messages" className={CTA_LINK_CLASS}>
              Back to your messages
            </Link>
          </p>
        </main>
      </div>
    );
  }
  const [messages, threads] = await Promise.all([listMessages(id), listConversationsForUser(user.id)]);
  const preview = threads.find((thread) => thread.id === id);
  const otherId = conversation.buyerId === user.id ? conversation.sellerId : conversation.buyerId;
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Messages</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            <Link href="/messages" className={CTA_LINK_CLASS}>
              Back to your messages
            </Link>
          </p>
        </div>
        <MessageThread
          conversationId={id}
          initialMessages={messages}
          otherId={otherId}
          otherName={preview?.otherName ?? otherId}
          listingId={conversation.listingId}
          cardLabel={preview?.cardLabel ?? conversation.listingId}
          thumbnailUrl={preview?.thumbnailUrl ?? null}
          viewerId={user.id}
        />
      </main>
    </div>
  );
}
