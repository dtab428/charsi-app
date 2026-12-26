/**
 * CTA link treatment (Dec 25, 2026 — slice 12, Dan: "CTAs must be very
 * obvious"). A link or ghost button that is really a call to action gets
 * real button treatment: visible border or fill, padding, a >=44px tap
 * target, clear separation from surrounding text. One shared pair of
 * classes, so every converted CTA looks the same and the next audit is a
 * one-line change.
 *
 * Shape follows the 44px outlined pill already used ad hoc on the site
 * (sealed "Search eBay", digest "See this server's listings",
 * SealedWatchButton): inline-flex, min-h-11, rounded-full, gap-1.5.
 *
 * CTA_LINK_CLASS — outlined pill: the default for back-nav links
 * ("Back to tickets") and standalone secondary actions.
 * CTA_LINK_PRIMARY_CLASS — filled cream: the one primary action in an
 * empty state or signed-out notice ("Sign in with Discord",
 * "Enlist your first server").
 *
 * Ghost style stays ONLY where it genuinely reads as secondary and does
 * not blend into text — see the PR body for the deliberate leaves.
 */
export const CTA_LINK_CLASS =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-[#d4a574]/40 px-5 py-2 text-sm font-medium text-[#ecd0ab] transition-colors hover:bg-[#d4a574]/10";

export const CTA_LINK_PRIMARY_CLASS =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-[#d4a574] px-5 py-2 text-sm font-medium text-[#14110e] transition-colors hover:bg-[#ecd0ab]";
