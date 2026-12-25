"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { NotificationRow, SavedSearch } from "@/lib/notifications";

/**
 * Notification center (slice 22, spec §25): the full feed plus saved
 * searches. One feed for everything — offers, bids, sales, orders,
 * ticket replies, wishlist and saved-search matches — so no event
 * notifies from a side channel the user can't see.
 */
export function NotificationCenter({
  initialNotifications,
  initialSearches,
}: {
  initialNotifications: NotificationRow[];
  initialSearches: SavedSearch[];
}) {
  const [items, setItems] = useState(initialNotifications);
  const [searches, setSearches] = useState(initialSearches);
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

  async function deleteSearch(id: string) {
    try {
      const response = await fetch(`/api/saved-searches/${id}`, { method: "DELETE" });
      if (response.ok) setSearches((current) => current.filter((search) => search.id !== id));
      else setNotice("That search couldn’t be deleted right now.");
    } catch {
      setNotice("That search couldn’t be deleted right now.");
    }
  }

  async function createSearch(formData: FormData) {
    setNotice(null);
    const payload = {
      name: String(formData.get("name") ?? ""),
      cardId: String(formData.get("cardId") ?? "") || undefined,
      query: String(formData.get("query") ?? ""),
      maxPriceCents: formData.get("maxPriceCents") ? Math.round(Number(formData.get("maxPriceCents")) * 100) : undefined,
      printSlug: String(formData.get("printSlug") ?? "") || undefined,
      gradeCompany: String(formData.get("gradeCompany") ?? "") || undefined,
      grade: String(formData.get("grade") ?? "") || undefined,
      condition: String(formData.get("condition") ?? "") || undefined,
      notifyNew: formData.get("notifyNew") === "on",
      notifySold: formData.get("notifySold") === "on",
    };
    try {
      const response = await fetch("/api/saved-searches", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const body = (await response.json()) as { search?: SavedSearch; error?: string };
      if (response.ok && body.search) {
        setSearches((current) => [body.search as SavedSearch, ...current]);
        setNotice("Saved search added.");
      } else {
        setNotice(body.error ?? "That search couldn’t be saved.");
      }
    } catch {
      setNotice("That search couldn’t be saved right now.");
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your notifications</h2>
          {unread > 0 ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => void markAllRead()}>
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
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h2 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Saved searches</h2>
        <p className="mb-3 text-sm text-[#b3a694]">
          Save a search and get notified when a new matching listing appears — instantly on Charsi, and on eBay too when the search names a card. Turn on “when one sells” to hear about matching sales as well. How fast: Charsi listings and Discord posts alert right away; eBay is checked every 15 minutes in small batches, so an eBay listing or sale can take a while to surface — eBay has no push feed, so instant eBay alerts aren’t possible.
        </p>
        {searches.length === 0 ? (
          <p className="mb-3 text-sm text-[#b3a694]">No saved searches yet.</p>
        ) : (
          <ul className="mb-3 flex flex-col divide-y divide-white/10">
            {searches.map((search) => (
              <li key={search.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-sm text-[#f3ecdf]">{search.name}</span>
                  <span className="block text-xs text-[#b3a694]">
                    {search.query || search.cardId}
                    {search.printSlug ? ` · ${search.printSlug}` : ""}
                    {search.gradeCompany && search.grade ? ` · ${search.gradeCompany} ${search.grade}` : ""}
                    {search.condition ? ` · ${search.condition}` : ""}
                    {search.maxPriceCents ? ` · up to $${(search.maxPriceCents / 100).toFixed(2)}` : ""}
                    {` · ${search.notifyNew ? "new listings" : ""}${search.notifyNew && search.notifySold ? " + " : ""}${search.notifySold ? "sales" : ""}`}
                  </span>
                </span>
                <Button type="button" size="sm" variant="ghost" onClick={() => void deleteSearch(search.id)}>
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-col items-start gap-3 border-t border-white/10 pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            void createSearch(new FormData(event.currentTarget));
            event.currentTarget.reset();
          }}
        >
          <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
            Name
            <input name="name" required maxLength={120} placeholder="Espeon Gold Star" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
          </label>
          <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
            Words to match
            <input name="query" maxLength={200} placeholder="espeon gold star" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
          </label>
          <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
            Card id, optional — needed for eBay matches (e.g. pop5-16)
            <input name="cardId" maxLength={80} placeholder="pop5-16" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
          </label>
          <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
            Max price in $, optional
            <input name="maxPriceCents" type="number" min="0" step="0.01" placeholder="2500" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
          </label>
          <p className="text-xs text-[#b3a694]">Watches are per card for now — packs and boxes later. Only new things from here on count; the past never pings.</p>
          <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
            Print, optional — e.g. reverse-holo; blank watches every print
            <input name="printSlug" maxLength={40} placeholder="reverse-holo" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
          </label>
          <div className="flex w-full max-w-sm flex-col gap-3 sm:flex-row">
            <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
              Grade company, optional
              <input name="gradeCompany" maxLength={20} placeholder="PSA" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
            </label>
            <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
              Grade, optional
              <input name="grade" maxLength={20} placeholder="9" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
            </label>
          </div>
          <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
            Condition, optional — raw copies only (e.g. Near Mint)
            <input name="condition" maxLength={40} placeholder="Near Mint" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
          </label>
          <label className="flex items-center gap-2 text-sm text-[#f3ecdf]">
            <input type="checkbox" name="notifyNew" defaultChecked /> Notify me on new listings
          </label>
          <label className="flex items-center gap-2 text-sm text-[#f3ecdf]">
            <input type="checkbox" name="notifySold" /> Notify me when one sells
          </label>
          <Button type="submit">Save search</Button>
        </form>
        {notice ? <p className="mt-2 text-sm text-[#ecd0ab]">{notice}</p> : null}
      </section>
    </div>
  );
}
