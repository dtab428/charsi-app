"use client";

import { useEffect } from "react";
import { formatTitleWithCount, useUnreadCount } from "@/lib/unread-count-store";

/**
 * Keeps the tab title in sync with the unread notification count:
 * "(3) Charsi - ..." while there are unread notifications, plain
 * title otherwise (brand slice, Dec 25). Reads the same store the
 * header bell publishes to, so title and badge can never disagree.
 * A MutationObserver on <head> re-applies the prefix whenever Next
 * swaps in a new page title on navigation (text change or a replaced
 * <title> element) — the count survives a route change either way.
 * Deliberately no usePathname: the observer is the whole mechanism,
 * so this renders safely anywhere, including static markup.
 * Signed-out users never publish a count, so their title stays plain.
 */
export function DocumentTitleSync() {
  const unread = useUnreadCount();

  useEffect(() => {
    const apply = () => {
      const next = formatTitleWithCount(document.title, unread);
      if (document.title !== next) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [unread]);

  return null;
}
