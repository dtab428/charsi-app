"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Check } from "lucide-react";
import type { NotificationRow } from "@/lib/notifications";

/**
 * Notification center (slice 22, spec §25): the full feed. One feed
 * for everything — offers, bids, sales, orders, ticket replies, and
 * wishlist matches — so no event notifies from a side channel the
 * user can't see. Saved searches are gone (Dec 25, ~02:53am): the
 * wishlist is the only watch, and its alert toggles live on each
 * wishlisted card.
 */
export function NotificationCenter({ initialNotifications }: { initialNotifications: NotificationRow[] }) {
  const [items, setItems] = useState(initialNotifications);
  const [notice, setNotice] = useState<string | null>(null);
  const unread = items.filter((item) => !item.isRead).length;
  // Visiting the center IS reading the list (Dan, Dec 25 ~00:15am):
  // stamp the visit once on mount, so the bell's "since last visit"
  // count resets just like opening the bell does. The PATCH is
  // idempotent, so a double-invoked effect in dev is harmless.
  const stampedRef = useRef(false);
  useEffect(() => {
    if (stampedRef.current) return;
    if (!initialNotifications.some((item) => !item.isRead)) return;
    stampedRef.current = true;
    void markAllRead();
    // markAllRead is a stable-enough component function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function markAllRead() {
    try {
      const response = await fetch("/api/notifications", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ allRead: true }) });
      if (response.ok) setItems((current) => current.map((item) => ({ ...item, isRead: true })));
      else setNotice("That didn’t save right now.");
    } catch {
      setNotice("That didn’t save right now.");
    }
  }

  async function markRead(id: string) {
    try {
      await fetch("/api/notifications", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
    } catch {
      // Navigation still happens.
    }
    setItems((current) => current.map((item) => (item.id === id ? { ...item, isRead: true } : item)));
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your notifications</h2>
          {unread > 0 ? (
            <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => void markAllRead()}>
              <Check className="size-4 shrink-0" aria-hidden />
              Mark all read ({unread} unread)
            </Button>
          ) : null}
        </div>
        {items.length === 0 ? (
          <p className="text-sm text-[#b3a694]">Nothing yet — offers, bids, sales, orders, ticket replies, and wishlist matches will land here.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/10">
            {items.map((item) => (
              <li key={item.id}>
                <Link href={item.link || "/notifications"} onClick={() => void markRead(item.id)} className="flex items-start gap-3 py-3">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.isRead ? "bg-white/20" : "bg-[#d4a574]"}`} aria-hidden />
                  {item.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.thumbnailUrl} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                  ) : null}
                  <span className="min-w-0">
                    <span className="block text-sm text-[#f3ecdf]">{item.title}</span>
                    {item.body ? <span className="block text-sm text-[#b3a694]">{item.body}</span> : null}
                    <span className="block text-xs text-[#b3a694]">{new Date(item.createdAt).toLocaleString()}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {notice ? <p className="mt-2 text-sm text-[#ecd0ab]">{notice}</p> : null}
      </section>
    </div>
  );
}