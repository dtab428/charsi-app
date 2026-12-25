"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { exactDateTime, relativeTimeLabel } from "@/lib/format";
import type { MessageRow } from "@/lib/conversations-store";
import { sellerHref } from "@/lib/seller-profile";

/**
 * One DM thread (Dec 25, 2026). The item header up top (card name,
 * thumbnail, link to the listing), the messages, and the send box.
 * Polls every 15s and refreshes right after sending, so a reply
 * lands without a reload. Opening the thread marks it read for the
 * viewer (PATCH), which is what clears the header badge.
 */
export function MessageThread({
  conversationId,
  initialMessages,
  otherId,
  otherName,
  listingId,
  cardLabel,
  thumbnailUrl,
  viewerId,
}: {
  conversationId: string;
  initialMessages: MessageRow[];
  otherId: string;
  otherName: string;
  listingId: string;
  cardLabel: string;
  thumbnailUrl: string | null;
  viewerId: string;
}) {
  const [messages, setMessages] = useState<MessageRow[]>(initialMessages);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  // The newest other-side message this viewer has marked read. New
  // messages arriving while the thread is open re-mark it — the user
  // is looking at them, so they are read.
  const lastMarkedAtRef = useRef<string | null>(null);

  async function markRead(newestOtherAt: string | null) {
    if (!newestOtherAt) return;
    if (lastMarkedAtRef.current !== null && newestOtherAt <= lastMarkedAtRef.current) return;
    lastMarkedAtRef.current = newestOtherAt;
    try {
      await fetch(`/api/messages/${conversationId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
    } catch {
      lastMarkedAtRef.current = null;
    }
  }

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/messages/${conversationId}`, { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as { messages?: MessageRow[] };
      if (Array.isArray(payload.messages)) {
        setMessages(payload.messages);
        const newestOther = [...payload.messages].reverse().find((message) => message.senderId !== viewerId);
        if (newestOther) void markRead(newestOther.createdAt);
      }
    } catch {
      // A failed poll leaves the last messages in place.
    }
    // markRead is stable (refs + fetch only); the mount effect calls
    // load once and then on the interval.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, viewerId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    const interval = window.setInterval(() => void load(), 15_000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
    // Mount-only: the load runs once, then on the interval.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages.length]);

  async function send() {
    const body = draft.trim();
    if (!body || sending) return;
    if (body.length > 1000) {
      setError("Keep the message under 1,000 characters.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const response = await fetch(`/api/messages/${conversationId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: body }),
      });
      const payload = (await response.json().catch(() => null)) as { message?: MessageRow; error?: string } | null;
      if (!response.ok || !payload?.message) {
        setError(payload?.error ?? "That didn’t send right now.");
        return;
      }
      setDraft("");
      setMessages((current) => [...current, payload.message as MessageRow]);
      void load();
    } catch {
      setError("That didn’t send right now.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Link href={`/listings/${listingId}`} className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.02] p-3 hover:border-white/25">
        {thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbnailUrl} alt="" width={56} height={56} className="size-14 shrink-0 rounded-xl object-cover" />
        ) : (
          <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-xl bg-[#2e2620] text-lg font-medium text-[#f3ecdf]">
            {cardLabel.slice(0, 1).toUpperCase()}
          </span>
        )}
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-[#f3ecdf]">{cardLabel}</span>
          <span className="block text-xs text-[#b3a694]">View the listing</span>
        </span>
      </Link>
      <p className="text-sm text-[#b3a694]">
        Talking with{" "}
        <Link href={sellerHref(otherId)} className="text-[#ecd0ab] hover:underline">
          {otherName}
        </Link>
        . Messages here are private — only the two of you see them.
      </p>
      {messages.length === 0 ? (
        <p className="text-sm text-[#b3a694]">No messages yet — say hello below.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {messages.map((message) => {
            const mine = message.senderId === viewerId;
            return (
              <li key={message.id} className={`flex flex-col gap-1 ${mine ? "items-end" : "items-start"}`}>
                <span className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${mine ? "bg-[#d4a574] text-[#14110e]" : "bg-white/[0.06] text-[#f3ecdf]"}`}>
                  {message.body}
                </span>
                <span className="text-xs text-[#b3a694]">
                  {mine ? (
                    "You"
                  ) : (
                    <Link href={sellerHref(message.senderId)} className="hover:underline">
                      {message.senderName}
                    </Link>
                  )}
                  {" · "}
                  <time dateTime={message.createdAt} title={exactDateTime(message.createdAt)}>
                    {relativeTimeLabel(message.createdAt)}
                  </time>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div ref={bottomRef} />
      <div className="flex flex-col gap-2">
        <label htmlFor="thread-message" className="sr-only">
          Write a message
        </label>
        <textarea
          id="thread-message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          rows={3}
          maxLength={1000}
          placeholder="Write a message…"
          className="w-full rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-sm text-[#f3ecdf] placeholder:text-[#b3a694] focus:border-[#d4a574] focus:outline-none"
        />
        {error ? <p className="text-sm text-red-300">{error}</p> : null}
        <div className="flex items-center justify-between">
          <span className="text-xs text-[#b3a694]">{draft.length}/1,000</span>
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending || draft.trim().length === 0}
            className="inline-flex h-10 items-center rounded-xl bg-[#d4a574] px-4 text-sm font-semibold text-[#14110e] disabled:opacity-50"
          >
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
