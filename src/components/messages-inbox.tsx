"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { exactDateTime, relativeTimeLabel } from "@/lib/format";
import type { ThreadPreview } from "@/lib/conversations-store";
import { sellerHref } from "@/lib/seller-profile";

/**
 * Messages inbox (Dec 25, 2026). Buyer + seller threads, newest
 * message first, unread marked — the other person, the item's
 * thumbnail + name, the last-message preview, and the date/time.
 * The header above the list shows the same "N unread" the header
 * badge counts, so the two can never disagree. Polls /api/messages
 * every 60s like the bell.
 */
export function MessagesInbox({ initialThreads, initialUnread }: { initialThreads: ThreadPreview[]; initialUnread: number }) {
  const [threads, setThreads] = useState<ThreadPreview[]>(initialThreads);
  const [unread, setUnread] = useState(initialUnread);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/messages", { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as { threads?: ThreadPreview[]; unreadThreads?: number };
      if (Array.isArray(payload.threads)) setThreads(payload.threads);
      if (typeof payload.unreadThreads === "number") setUnread(payload.unreadThreads);
    } catch {
      // A failed poll leaves the last list in place.
    }
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(interval);
  }, [load]);

  if (threads.length === 0) {
    return <p className="text-sm text-[#b3a694]">No messages yet — ask a seller a question from their listing and the thread shows up here.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-[#b3a694]">
        {unread > 0 ? `${unread} unread thread${unread === 1 ? "" : "s"}` : "All caught up — no unread threads."}
      </p>
      <ul className="flex flex-col gap-3">
        {threads.map((thread) => (
          <li
            key={thread.id}
            className={`flex items-center gap-3 rounded-2xl border p-3 ${
              thread.unread ? "border-[#d4a574]/60 bg-white/[0.04]" : "border-white/10 bg-white/[0.02]"
            }`}
          >
            <Link href={`/messages/${thread.id}`} aria-label={`Open thread about ${thread.cardLabel}`} className="shrink-0">
              {thread.thumbnailUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thread.thumbnailUrl} alt="" width={56} height={56} className="size-14 rounded-xl object-cover" />
              ) : (
                <span aria-hidden className="flex size-14 items-center justify-center rounded-xl bg-[#2e2620] text-lg font-medium text-[#f3ecdf]">
                  {thread.cardLabel.slice(0, 1).toUpperCase()}
                </span>
              )}
            </Link>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <Link href={sellerHref(thread.otherId)} className={`truncate text-sm hover:underline ${thread.unread ? "font-bold text-[#f3ecdf]" : "font-medium text-[#f3ecdf]"}`}>
                  {thread.otherName}
                </Link>
                {thread.lastMessageAt ? (
                  <time dateTime={thread.lastMessageAt} title={exactDateTime(thread.lastMessageAt)} className="shrink-0 text-xs text-[#b3a694]">
                    {relativeTimeLabel(thread.lastMessageAt)}
                  </time>
                ) : null}
              </span>
              <Link href={`/messages/${thread.id}`} className="block min-w-0">
                <span className="block truncate text-xs text-[#b3a694]">{thread.cardLabel}</span>
                <span className={`block truncate text-sm ${thread.unread ? "font-medium text-[#f3ecdf]" : "text-[#b3a694]"}`}>
                  {thread.lastMessageBody ?? "No messages yet."}
                </span>
              </Link>
            </span>
            {thread.unread ? <span aria-label="Unread" className="size-2 shrink-0 rounded-full bg-[#d4a574]" /> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
