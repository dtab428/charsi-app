"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * IA restructure slices 1–3: the notification settings (§7 Listing
 * alerts, §8 Notifications, §9 Sales announcements) moved to
 * /account/notifications, the Payouts section (§4) moved to
 * /account/payouts, the Connected accounts section (§6) moved to
 * /account/connected, the Seller badge (§5) moved to the Seller
 * Dashboard, the servers section (§3) was deleted in favour of
 * /servers/my, and Support (§10) became a link row to
 * /support/tickets. A fragment is client-side only — the server never
 * sees it — so an old bookmark or in-app link like /account#payouts
 * has to be caught here and sent to the new home.
 */
const ANCHOR_TARGETS: Record<string, string> = {
  "#notifications": "/account/notifications#notification-channels",
  "#listing-alerts": "/account/notifications#new-listing-alerts",
  "#sales-announcements": "/account/notifications#sale-announcements",
  "#payouts": "/account/payouts",
  "#servers": "/servers/my",
  "#connected-accounts": "/account/connected",
  "#connected": "/account/connected",
  "#seller-badge": "/account/seller#seller-badge",
  "#badge": "/account/seller#seller-badge",
  "#support": "/support/tickets",
};

export function AccountAnchorRedirect() {
  const router = useRouter();
  useEffect(() => {
    const target = ANCHOR_TARGETS[window.location.hash];
    if (target) router.replace(target);
  }, [router]);
  return null;
}
