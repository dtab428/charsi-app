"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * IA restructure slice 1: the notification settings that used to live
 * on /account (§7 Listing alerts, §8 Notifications, §9 Sales
 * announcements) moved to /account/notifications. A fragment is
 * client-side only — the server never sees it — so an old bookmark or
 * in-app link like /account#notifications has to be caught here and
 * sent to the matching subsection on the new page.
 */
const ANCHOR_TARGETS: Record<string, string> = {
  "#notifications": "/account/notifications#notification-channels",
  "#listing-alerts": "/account/notifications#new-listing-alerts",
  "#sales-announcements": "/account/notifications#sale-announcements",
};

export function AccountAnchorRedirect() {
  const router = useRouter();
  useEffect(() => {
    const target = ANCHOR_TARGETS[window.location.hash];
    if (target) router.replace(target);
  }, [router]);
  return null;
}
