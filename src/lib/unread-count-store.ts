import { useSyncExternalStore } from "react";

// Single source of truth for the signed-in user's unread notification
// count (brand slice, Dec 25). The header bell fetches the count from
// /api/notifications and publishes it here; the document-title sync
// reads it from the same store, so the tab title and the bell badge
// can never disagree. Module-level store in the same shape as
// account-menu's session store (useSyncExternalStore).
let unread = 0;
const listeners = new Set<() => void>();

export function getUnreadCount(): number {
  return unread;
}

export function setUnreadCount(next: number): void {
  const value = Math.max(0, Math.floor(next));
  if (value === unread) return;
  unread = value;
  listeners.forEach((listener) => listener());
}

export function subscribeUnreadCount(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUnreadCount(): number {
  return useSyncExternalStore(subscribeUnreadCount, getUnreadCount, getUnreadCount);
}

/** Display form of the count, matching the bell badge: 99+ above 99. */
export function displayUnreadCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/**
 * Prefix a document title with the unread count, e.g.
 * "(3) Charsi - Discord Marketplace Platform". A title that already
 * carries a count prefix has it replaced, so repeated application is
 * idempotent and navigating to a new page title keeps the current
 * count. Zero unread returns the plain title, prefix stripped.
 */
export function formatTitleWithCount(baseTitle: string, count: number): string {
  const base = baseTitle.replace(/^\(\d+\+?\)\s*/, "");
  if (count <= 0) return base;
  return `(${displayUnreadCount(count)}) ${base}`;
}
