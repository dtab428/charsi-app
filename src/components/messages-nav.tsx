"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Mail } from "lucide-react";

/**
 * Header messages button (Dec 25, 2026 — messaging build). Signed-in
 * users only — the parent (AccountMenu) renders it next to the bell.
 * The number is THREADS with unread messages, polled from
 * /api/messages/unread every 60s like the bell. It is the same count
 * the inbox shows, so the badge and the inbox can never disagree —
 * the bell's per-user-global last_seen_at is NOT reused here, or
 * opening one thread would mark every other thread read.
 */
export function MessagesNav() {
  const [unread, setUnread] = useState(0);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/messages/unread", { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as { unreadThreads?: number };
      setUnread(typeof payload.unreadThreads === "number" ? payload.unreadThreads : 0);
    } catch {
      // A failed poll leaves the last count in place.
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    const interval = window.setInterval(() => void load(), 60_000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [load]);

  return (
    <Link
      href="/messages"
      aria-label={unread > 0 ? `Messages, ${unread} unread` : "Messages"}
      className="relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/15 text-[#f3ecdf] hover:bg-white/10"
    >
      <Mail size={18} aria-hidden />
      {unread > 0 ? (
        <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#d4a574] px-1 text-[10px] font-bold text-[#14110e]">
          {unread > 99 ? "99+" : unread}
        </span>
      ) : null}
    </Link>
  );
}
