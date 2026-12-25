import Link from "next/link";

/**
 * Account sub-nav (spec §38.2): the split account areas, one tap away from
 * each other — Settings (this page), My Listings, Order History — plus the
 * Seller Dashboard and Support, which live outside /account. Rendered at
 * the top of every /account/* page so no area is more than one tap away.
 */
export type AccountTabId = "settings" | "listings" | "drafts" | "orders";

const TABS: { id: AccountTabId | "seller" | "support"; href: string; label: string }[] = [
  { id: "settings", href: "/account", label: "Settings" },
  { id: "listings", href: "/account/listings", label: "My Listings" },
  { id: "drafts", href: "/account/drafts", label: "Drafts" },
  { id: "orders", href: "/account/orders", label: "Order History" },
  { id: "seller", href: "/account/seller", label: "Seller Dashboard" },
  { id: "support", href: "/support/tickets", label: "Support" },
];

export function AccountTabs({ current }: { current: AccountTabId }) {
  return (
    <nav aria-label="Account sections" className="flex flex-wrap gap-2">
      {TABS.map((tab) => {
        const active = tab.id === current;
        return (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={
              active
                ? "inline-flex h-9 items-center rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground"
                : "inline-flex h-9 items-center rounded-full border border-white/15 px-4 text-sm hover:bg-white/10"
            }
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
