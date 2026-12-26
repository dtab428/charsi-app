"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { exactDateTime, relativeTimeLabel } from "@/lib/format";
import type { NotificationRow } from "@/lib/notifications";
import { setUnreadCount } from "@/lib/unread-count-store";

/**
 * Header bell (slice 22, spec §25). Signed-in users only — the parent
 * (AccountMenu) renders it next to the sign-in state. The number is
 * "new since your last visit" (Dan, Dec 25 ~00:15am): notifications
 * created after last_seen_at. Opening the bell marks the list seen
 * and resets the count; the panel lists the latest notifications and
 * the center page holds the full feed.
 *
 * Positioning (Dec 25): the button is the CSS anchor
 * (`notification-bell-anchor`) and the panel hangs below it via
 * `notification-bell-panel` in globals.css — anchor positioning with
 * a max() clamp, so the panel can never run off the viewport edge on
 * a 390px phone (the old `absolute right-0` panel did: the bell sits
 * mid-header, so a 358px panel ran off the left edge). The fallback
 * for browsers without anchor support is viewport-right-anchored and
 * never clips either; see globals.css for the support picture.
 */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/notifications?limit=8", { cache: "no-store" });
      if (!response.ok) return;
      const payload = (await response.json()) as { notifications?: NotificationRow[]; unreadCount?: number };
      setItems(Array.isArray(payload.notifications) ? payload.notifications : []);
      setUnread(typeof payload.unreadCount === "number" ? payload.unreadCount : 0);
      setLoaded(true);
    } catch {
      // A failed poll leaves the last count in place; the bell just
      // doesn't update this round.
    }
  }, []);

  useEffect(() => {
    // Fetch after commit, not synchronously in the effect: load()
    // sets state once the fetch resolves, and the lint rule treats a
    // direct call here as a render-time setState.
    const timer = window.setTimeout(() => void load(), 0);
    const interval = window.setInterval(() => void load(), 60_000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [load]);

  // Publish the count to the shared unread-count store (brand slice,
  // Dec 25) so the tab title always matches this badge — one mirror
  // point, so no future change to unread can leave the two disagreeing.
  useEffect(() => {
    setUnreadCount(unread);
  }, [unread]);

  useEffect(() => {
    if (!open) return;
    // Opening the bell IS the visit: load the list, then mark it
    // seen, which stamps last_seen_at and resets the count to zero.
    // A notification that lands while the panel is open still shows
    // as new on the next poll, until it is clicked or the bell is
    // opened again. Deferred past commit like the mount load above.
    const timer = window.setTimeout(() => {
      void load().then(() => void markAllRead());
    }, 0);
    const onClick = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open, load]);

  async function markAllRead() {
    try {
      const response = await fetch("/api/notifications", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ allRead: true }) });
      if (response.ok) {
        setUnread(0);
        setItems((current) => current.map((item) => ({ ...item, isRead: true })));
      }
    } catch {
      // Leave the list as-is; the center page can retry.
    }
  }

  async function markRead(id: string) {
    try {
      await fetch("/api/notifications", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
    } catch {
      // Navigation still happens; the row stays unread until next load.
    }
    setUnread((count) => Math.max(0, count - 1));
    setItems((current) => current.map((item) => (item.id === id ? { ...item, isRead: true } : item)));
  }

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="notification-bell-anchor relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/15 text-[#f3ecdf] hover:bg-white/10"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
        {unread > 0 ? (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#d4a574] px-1 text-[10px] font-bold text-[#14110e]">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="notification-bell-panel z-40 rounded-2xl border border-white/10 bg-[#1c1814] shadow-xl shadow-black/40">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
            <span className="text-sm font-medium text-[#f3ecdf]">Notifications</span>
            <span className="flex items-center gap-3">
              {unread > 0 ? (
                <button type="button" onClick={() => void markAllRead()} className="text-xs text-[#ecd0ab] hover:underline">
                  Mark all read
                </button>
              ) : null}
              <Link href="/notifications" onClick={() => setOpen(false)} className="text-xs text-[#ecd0ab] hover:underline">
                See all
              </Link>
            </span>
          </div>
          {!loaded ? (
            <p className="px-4 py-6 text-sm text-[#b3a694]">Loading…</p>
          ) : items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-[#b3a694]">Nothing yet — offers, bids, sales, and wishlist matches will land here.</p>
          ) : (
            <ul className="max-h-96 overflow-y-auto py-1">
              {items.map((item) => (
                <li key={item.id}>
                  <Link
                    href={item.link || "/notifications"}
                    onClick={() => void markRead(item.id)}
                    className="flex items-start gap-2 px-4 py-2.5 hover:bg-white/5"
                  >
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.isRead ? "bg-white/20" : "bg-[#d4a574]"}`} aria-hidden />
                    {item.thumbnailUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.thumbnailUrl} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover" />
                    ) : null}
                    <span className="min-w-0">
                      <span className="block text-sm text-[#f3ecdf]">{item.title}</span>
                      {item.body ? <span className="block text-xs text-[#b3a694]">{item.body}</span> : null}
                      <time dateTime={item.createdAt} title={exactDateTime(item.createdAt)} className="block text-[11px] text-[#b3a694]/70">
                        {relativeTimeLabel(item.createdAt)}
                      </time>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
