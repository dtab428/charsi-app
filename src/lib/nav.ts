/**
 * Site map + nav enumeration (spec §38.3).
 *
 * One list is the source of truth for every nav surface — the header pills,
 * the mobile hamburger menu, and the site-wide footer — so a page can never
 * exist without a clear path to it. `header` is the desktop pill row
 * (kept short on purpose: the pills already wrap at narrow desktop widths);
 * the mobile menu shows the full list; the footer shows the full list
 * grouped by section.
 *
 * Placement decisions (Dan, Dec 22):
 * - Seller Dashboard gets a HEADER link, visible to everyone — non-sellers
 *   just see its empty state.
 * - My Listings / Order History live in the header menu (mobile) and the
 *   Account sub-nav (all widths), not the desktop pill row, which is full.
 * - /listings IS the all-servers feed (every server's active listings, with
 *   a per-server filter) — the nav item surfaces it under that name rather
 *   than building a second feed.
 * - Server digests (§27 / slice 24) are NOT built yet; /servers/digests is
 *   their nav home, listing each server with the digest marked coming.
 */

export type NavPlacement = "header" | "menu" | "footer";

export type NavLink = {
  href: string;
  label: string;
  /** Where the link appears. `menu` is the mobile hamburger menu. */
  placement: NavPlacement[];
  /** Short note for the footer / site map; omitted on the header. */
  blurb?: string;
};

export const NAV_LINKS: NavLink[] = [
  { href: "/", label: "Desk", placement: ["menu", "footer"], blurb: "Your home — search, price, and lay down a list." },
  { href: "/listings", label: "Marketplace", placement: ["header", "menu", "footer"], blurb: "All listings across every server." },
  { href: "/servers", label: "Servers", placement: ["menu", "footer"], blurb: "Every Discord server on Charsi — browse a server, see its listings." },
  { href: "/servers/digests", label: "Server digests", placement: ["menu", "footer"], blurb: "The week in each server, in one digest (coming with slice 24)." },
  { href: "/servers/join", label: "Add your server", placement: ["menu", "footer"], blurb: "Enlist your Discord server — free 30-day pilot, then $19/mo + 2% per sale (seller pays, ~5% total with Stripe)." },
  { href: "/trades", label: "Trades", placement: ["header", "menu", "footer"], blurb: "Import a trade post as a draft listing." },
  { href: "/collection", label: "My Collection", placement: ["header", "menu", "footer"] },
  { href: "/wishlist", label: "My Wishlist", placement: ["header", "menu", "footer"] },
  { href: "/account/listings", label: "My Listings", placement: ["menu", "footer"], blurb: "Your listings and offers." },
  { href: "/account/orders", label: "Order History", placement: ["menu", "footer"], blurb: "What you bought and sold." },
  { href: "/account/seller", label: "Seller Dashboard", placement: ["header", "menu", "footer"], blurb: "Revenue, coupons, referrals, giveaways — empty state until you sell." },
  { href: "/account", label: "Account", placement: ["header", "menu", "footer"], blurb: "Settings, alerts, payouts, and your servers." },
  { href: "/support/tickets", label: "Support", placement: ["menu", "footer"], blurb: "Your support tickets — open one from an order." },
  { href: "/about", label: "About", placement: ["header", "menu", "footer"], blurb: "What Charsi is — turning Discord into a marketplace." },
];

/** Desktop pill row: the links that fit the header without crowding it. */
export const HEADER_PILL_LINKS: NavLink[] = NAV_LINKS.filter((link) => link.placement.includes("header"));

/** Mobile hamburger menu: every link, nothing drops out of reach. */
export const MENU_LINKS: NavLink[] = NAV_LINKS;

/** Footer groups, in display order. */
export const FOOTER_SECTIONS: { heading: string; links: NavLink[] }[] = [
  {
    heading: "Marketplace",
    links: NAV_LINKS.filter((link) => ["/listings", "/servers", "/servers/digests", "/servers/join", "/trades"].includes(link.href)),
  },
  {
    heading: "Your account",
    links: NAV_LINKS.filter((link) => ["/account/listings", "/account/orders", "/account/seller", "/account", "/collection", "/wishlist"].includes(link.href)),
  },
  {
    heading: "Support & info",
    links: NAV_LINKS.filter((link) => ["/support/tickets", "/about", "/"].includes(link.href)),
  },
];
