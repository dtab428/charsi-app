"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * IA restructure slices 1–2: the notification settings (§7 Listing
 * alerts, §8 Notifications, §9 Sales announcements) moved to
 * /account/notifications, and the Payouts section (§4) moved to
 * /account/payouts. A fragment is client-side only — the server never
 * sees it — so an old bookmark or in-app link like /account#payouts
 * has to be caught here and sent to the new page.
 */
const ANCHOR_TARGETS: Record<string, string> = {
  "#notifications": "/account/notifications#notification-channels",
  "#listing-alerts": "/account/notifications#new-listing-alerts",
  "#sales-announcements": "/account/notifications#sale-announcements",
  "#payouts": "/account/payouts",
};

export function AccountAnchorRedirect() {
  const router = useRouter();
  useEffect(() => {
    const target = ANCHOR_TARGETS[window.location.hash];
    if (target) router.replace(target);
  }, [router]);
  return null;
}
