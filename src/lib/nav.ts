import {
  ArrowLeftRight,
  Boxes,
  Bug,
  ChartLine,
  CirclePlus,
  ClipboardList,
  Code,
  Heart,
  House,
  Info,
  Layers,
  LifeBuoy,
  Mail,
  Newspaper,
  Package,
  Server,
  ServerCog,
  Settings,
  ShieldAlert,
  Store,
  Tag,
  type LucideIcon,
} from "lucide-react";
import { FAKE_WATCH_NAME } from "./fake-watch";

/**
 * Site map + nav enumeration (spec §38.3).
 *
 * One list is the source of truth for every nav surface — the header,
 * the mobile hamburger menu, and the site-wide footer — so a page can
 * never exist without a clear path to it. `placement` decides which
 * surfaces a link appears on: `header` is the desktop pill row (kept
 * short on purpose) — the desktop dropdowns (PR #141) render the same
 * MENU_SECTIONS as the mobile menu, so a `menu` link is in the
 * dropdowns too; the footer shows every link placed in `footer`.
 * A footer-only link (Developers, IA slice 4) is findable from the
 * site map without adding header weight.
 *
 * Grouping (Dan, Dec 24): fifteen links in one flat list is hard on the
 * eyes, so every link belongs to one of three groups — Marketplace, Your
 * account, Support & info — and carries a small SVG icon as a visual cue.
 * The groups are the same on the mobile menu and the footer, and nothing
 * is removed or hidden: grouping organizes the list, it never drops a
 * link out of reach. The desktop pill row keeps its own short order
 * (PILL_ORDER in account-menu.tsx) and shows the same icons.
 *
 * Placement decisions (Dan, Dec 22):
 * - Seller Dashboard gets a HEADER link, visible to everyone — non-sellers
 *   just see its empty state.
 * - My Listings / Order History live in the header menu (mobile) and the
 *   Account sub-nav (all widths), not the desktop pill row, which is full.
 * - /listings IS the all-servers feed (every server's active listings, with
 *   a per-server filter) — the nav item surfaces it under that name rather
 *   than building a second feed.
 * - Server digests (§27 / slice 24) are built (Dec 24): /servers/digests
 *   lists each server's latest digest, and /servers/digests/[guildId]
 *   shows the digest, its archive, and content search.
 *
 * IA slice 4 (Dec 25) — nav + footer:
 * - Sealed products get their own Marketplace link: /sealed is a browse
 *   surface, not a filter inside Marketplace (P4).
 * - The claim queue (/claims) lives in Your account — sellers look for
 *   it near their own stuff — in the menu and the footer, and as a
 *   visible subsection on /account/connected (IA slice 3).
 * - Developers (/developers) is footer-only + a link from Seller
 *   Dashboard: most users never need an API key, so it stays out of
 *   the header and the menu (P4).
 * - Trades (/trades) moves from Marketplace to Your account: it is
 *   listing creation, not browsing (P10). Its URL does not change, so
 *   there is no stale URL to redirect — the link itself moved groups.
 * - Footer blurbs are one short line (≤60 chars); anything longer is
 *   a `tooltip` on the link — the footer is a map, not a brochure.
 */

export type NavPlacement = "header" | "menu" | "footer";

export type NavGroup = "Marketplace" | "Your account" | "Support & info";

export type NavLink = {
  href: string;
  label: string;
  /** Where the link appears. `menu` is the mobile hamburger menu (and the desktop dropdowns, which render the same sections). */
  placement: NavPlacement[];
  /** Which group the link sits under in the menu and footer. */
  group: NavGroup;
  /** Small SVG icon shown next to the label (lucide, aria-hidden). */
  icon: LucideIcon;
  /** One short line for the footer / site map (≤60 chars); omitted on the header. */
  blurb?: string;
  /** Longer detail the blurb was trimmed from — shown as a "?" tooltip on the footer link, never as visible text. */
  tooltip?: string;
};

export const NAV_LINKS: NavLink[] = [
  // The Desk lives at "/" for everyone (Dec 25, Dan: no sign-in wall
  // at the door) — there is deliberately NO /desk route, so /desk
  // 404s. The blurb says so outright: no sign-in is needed to try it.
  { href: "/", label: "Desk", placement: ["menu", "footer"], group: "Support & info", icon: House, blurb: "Search, price, and lay down a list — no sign-in needed.", tooltip: "The Desk lives on your home page. Search, price, and lay down a list — no sign-in needed to try it." },
  { href: "/listings", label: "Marketplace", placement: ["header", "menu", "footer"], group: "Marketplace", icon: Store, blurb: "All listings across every server." },
  { href: "/sealed", label: "Sealed products", placement: ["menu", "footer"], group: "Marketplace", icon: Boxes, blurb: "Packs, boxes, and sealed product." },
  { href: "/servers", label: "Servers", placement: ["menu", "footer"], group: "Marketplace", icon: Server, blurb: "Every Discord server on Charsi.", tooltip: "Browse a server, see its listings." },
  { href: "/servers/digests", label: "Server digests", placement: ["menu", "footer"], group: "Marketplace", icon: Newspaper, blurb: "The week in each server, in one digest." },
  { href: "/fake-watch", label: FAKE_WATCH_NAME, placement: ["menu", "footer"], group: "Marketplace", icon: ShieldAlert, blurb: "Fake eBay listings Dan has flagged — what to look for." },
  { href: "/servers/my", label: "My servers", placement: ["menu", "footer"], group: "Marketplace", icon: ServerCog, blurb: "Your enlisted servers — subscription and channels.", tooltip: "Subscription, and the channels the bot reads. Enlist another server from there." },
  // The add flow stays its own nav entry (§38.3 site map: every page
  // has a decided placement). "My servers" is where enlisted servers
  // are seen and managed; this is only the way to enlist a new one.
  { href: "/servers/join", label: "Add your server", placement: ["menu", "footer"], group: "Marketplace", icon: CirclePlus, blurb: "Enlist your Discord server — free 30-day pilot.", tooltip: "Then $19/mo + 2% per sale (seller pays, ~5% total with Stripe)." },
  { href: "/collection", label: "My Collection", placement: ["header", "menu", "footer"], group: "Your account", icon: Layers },
  { href: "/messages", label: "Messages", placement: ["menu", "footer"], group: "Your account", icon: Mail, blurb: "Your conversations with buyers and sellers." },
  { href: "/wishlist", label: "My Wishlist", placement: ["header", "menu", "footer"], group: "Your account", icon: Heart },
  { href: "/account/listings", label: "My Listings", placement: ["menu", "footer"], group: "Your account", icon: Tag, blurb: "Your listings and offers." },
  { href: "/account/orders", label: "Order History", placement: ["menu", "footer"], group: "Your account", icon: Package, blurb: "What you bought and sold." },
  { href: "/account/seller", label: "Seller Dashboard", placement: ["header", "menu", "footer"], group: "Your account", icon: ChartLine, blurb: "Revenue, coupons, referrals, giveaways.", tooltip: "Empty state until you sell." },
  { href: "/account", label: "Account", placement: ["header", "menu", "footer"], group: "Your account", icon: Settings, blurb: "Settings, alerts, payouts, and your servers." },
  // Trades moved here from Marketplace (IA slice 4, P10): importing a
  // trade post as a draft listing is listing creation, not browsing —
  // sellers look for it near My Listings. The URL is unchanged.
  { href: "/trades", label: "Trades", placement: ["header", "menu", "footer"], group: "Your account", icon: ArrowLeftRight, blurb: "Import a trade post as a draft listing." },
  // Claim queue (IA slice 4, P4): unclaimed social finds waiting for
  // a seller to claim them. In Your account — sellers look for it near
  // their own stuff — and as a visible subsection on /account/connected.
  { href: "/claims", label: "Claim queue", placement: ["menu", "footer"], group: "Your account", icon: ClipboardList, blurb: "Unclaimed social finds waiting for a seller." },
  { href: "/support/tickets", label: "Support", placement: ["menu", "footer"], group: "Support & info", icon: LifeBuoy, blurb: "Your support tickets — open one from an order." },
  { href: "/support/tickets?bug=1", label: "Report a bug", placement: ["menu", "footer"], group: "Support & info", icon: Bug, blurb: "Something broken? Tell Dan — it lands as a ticket." },
  { href: "/about", label: "About", placement: ["header", "menu", "footer"], group: "Support & info", icon: Info, blurb: "What Charsi is — turning Discord into a marketplace." },
  // Developers (IA slice 4, P4): API keys, webhooks, the buy button.
  // Footer-only + a link from Seller Dashboard — most users never need
  // it, so it stays out of the header and the menu.
  { href: "/developers", label: "Developers", placement: ["footer"], group: "Support & info", icon: Code, blurb: "API keys, webhooks, and the buy button." },
];

/** Desktop pill row: the links that fit the header without crowding it. */
export const HEADER_PILL_LINKS: NavLink[] = NAV_LINKS.filter((link) => link.placement.includes("header"));

/** Mobile hamburger menu: every link placed in `menu` — footer-only links (Developers) stay out. */
export const MENU_LINKS: NavLink[] = NAV_LINKS.filter((link) => link.placement.includes("menu"));

/** Group order, shared by the mobile menu and the footer. */
export const NAV_GROUPS: NavGroup[] = ["Marketplace", "Your account", "Support & info"];

/** Mobile menu sections: the menu links, grouped — same headings as the footer. */
export const MENU_SECTIONS: { heading: NavGroup; links: NavLink[] }[] = NAV_GROUPS.map((heading) => ({
  heading,
  links: MENU_LINKS.filter((link) => link.group === heading),
}));

/** Footer groups, in display order — same groups as the mobile menu, plus the footer-only links (Developers). */
export const FOOTER_SECTIONS: { heading: NavGroup; links: NavLink[] }[] = NAV_GROUPS.map((heading) => ({
  heading,
  links: NAV_LINKS.filter((link) => link.group === heading && link.placement.includes("footer")),
}));

/**
 * Header active state (Dan, Dec 26): the nav item — and its group, when
 * the page is nested — reads as active. One resolver is the source of
 * truth for every nav surface (desktop pills, mobile menu, and the
 * desktop dropdowns in PR #141, which render the same MENU_SECTIONS),
 * so the surfaces can never disagree about what is active.
 *
 * Matching: the link's own path matches exactly; a nested page matches
 * its nearest ancestor link by longest prefix — /account/notifications
 * is Account, /account/orders/123 is Order History, /servers/digests/x
 * is Server digests, /listings/123 is Marketplace. "/" (the Desk)
 * matches only itself, never as a prefix, or every page would be the
 * Desk. A page with no nav ancestor (/card/…, /sellers/…, /notifications)
 * resolves to null and nothing reads as active. `exact` is false when
 * the match is by prefix: the pill/row is the group's representative,
 * not the page itself, so it takes aria-current="true" rather than
 * "page". Query strings are not part of a pathname, so the
 * "/support/tickets?bug=1" link resolves to the same page as
 * "/support/tickets" and never wins over it.
 */
export type ActiveNav = {
  link: NavLink;
  group: NavGroup;
  /** False when the page is nested under the link rather than the link itself. */
  exact: boolean;
};

function navPath(href: string): string {
  const path = href.split(/[?#]/, 1)[0];
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function cleanPathname(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0];
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

export function resolveActiveNav(pathname: string): ActiveNav | null {
  const path = cleanPathname(pathname);
  // Dedupe by path first: "/support/tickets?bug=1" and "/support/tickets"
  // are the same page, and the plain link is the one that must win.
  const byPath = new Map<string, NavLink>();
  for (const link of NAV_LINKS) {
    const linkPath = navPath(link.href);
    if (!byPath.has(linkPath)) byPath.set(linkPath, link);
  }
  const exact = byPath.get(path);
  if (exact) return { link: exact, group: exact.group, exact: true };
  // Longest prefix wins, so /account/orders/123 is Order History rather
  // than Account, and /servers/digests/x is Server digests rather than
  // Servers. "/" never matches as a prefix.
  let best: NavLink | null = null;
  for (const [linkPath, link] of byPath) {
    if (linkPath === "/") continue;
    if (!path.startsWith(`${linkPath}/`)) continue;
    if (!best || linkPath.length > navPath(best.href).length) best = link;
  }
  if (!best) return null;
  return { link: best, group: best.group, exact: false };
}
