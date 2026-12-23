import type { ListingOrigin, ListingStatus, PublicListing } from "./marketplace";

/**
 * Slice 19 — computer-vision counterfeit-detection SEAM ONLY
 * (spec §18.3 + §19.3).
 *
 * This module is the seam a future detector attaches to. It is NOT a
 * detector: nothing here calls a CV service, runs a model, scores an
 * image, or changes a listing's visible state. There is no detector
 * yet, so no listing is ever presented as verified or suspicious.
 *
 * Shape of the seam:
 * - `verification_status` / `verification_score` on listings
 *   (migration 026, nullable, unset by default) — the fields the
 *   future detector will write.
 * - `onListingCreated`, called once by `createListing` for every
 *   listing, on every creation path (manual web, Discord pull drafts,
 *   API, drops, imports) — the single event hook the detector
 *   attaches to.
 * - `CHARSI_CV_DETECTION_ENABLED` (default OFF) gates the whole
 *   seam. Flag OFF means no observable behavior change at all:
 *   the hook returns before it does anything.
 *
 * Choice recorded (spec brief): the hook records nothing today. With
 * no handler registered it is a no-op, and no invocation log is kept
 * — the registry below is the attach point, not a queue. The future
 * detector slice registers its handler (Tier 1 screening first, Tier
 * 2 vision scoring only for flagged/high-value listings) and decides
 * what "requested" means; this slice does not invent that bookkeeping.
 */

/** Env var that turns the seam on. Optional — unset means OFF. No CV provider env vars exist in this slice. */
export const CV_DETECTION_FLAG = "CHARSI_CV_DETECTION_ENABLED";

/**
 * True only when the flag is explicitly on ("true" or "1", case-insensitive).
 * Anything else — unset, empty, "false", "0", "yes" — is OFF.
 */
export function isCounterfeitDetectionEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env[CV_DETECTION_FLAG]?.trim().toLowerCase();
  return value === "true" || value === "1";
}

/**
 * What a future detector receives for a new listing: the listing's
 * identity and the routing facts it needs to decide whether to look
 * (card, status, source, origin). No photos, no prices, no seller
 * data — the detector fetches what it needs itself when it exists.
 */
export type ListingVerificationEvent = {
  listingId: string;
  cardId: string;
  status: ListingStatus;
  source: string;
  origin: ListingOrigin | null;
};

/** A detector's entry point. May be sync or async; may throw or reject — the hook swallows it so verification never fails a listing creation. */
export type ListingVerificationHandler = (event: ListingVerificationEvent) => void | Promise<void>;

/** Handlers registered by future detector slices. Empty today — nothing is attached. */
const handlers = new Set<ListingVerificationHandler>();

/**
 * Attach a detector handler. The future detector slice calls this at
 * import time; until then the set stays empty and the hook is a no-op.
 */
export function registerListingVerificationHandler(handler: ListingVerificationHandler): void {
  handlers.add(handler);
}

/** Remove one handler. Test seam; also lets a detector detach. */
export function unregisterListingVerificationHandler(handler: ListingVerificationHandler): void {
  handlers.delete(handler);
}

/** Remove every handler. Test seam. */
export function clearListingVerificationHandlers(): void {
  handlers.clear();
}

/**
 * The single listing-creation hook (spec §19.3).
 *
 * §25 seam: this is the ONE funnel for the future
 * `listing.verification_requested` event — when slice 22 builds the
 * notifications feed, emission is wired here (or in the handler this
 * calls) and nowhere else. No notifications table, feed, or bell is
 * built in this slice.
 *
 * Called exactly once per listing by `createListing`, after the row
 * exists. Never throws, never awaits: a slow or failing detector must
 * never delay or break listing creation, so handlers run
 * fire-and-forget and any throw or rejection is swallowed. With the
 * flag OFF (the shipped default) it returns before touching anything.
 */
export function onListingCreated(listing: PublicListing, env: Record<string, string | undefined> = process.env): void {
  if (!isCounterfeitDetectionEnabled(env)) return;
  if (handlers.size === 0) return;
  const event: ListingVerificationEvent = {
    listingId: listing.id,
    cardId: listing.cardId,
    status: listing.status,
    source: listing.source,
    origin: listing.origin ?? null,
  };
  for (const handler of handlers) {
    try {
      const result = handler(event);
      // A rejected async handler must not become an unhandled rejection.
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => undefined);
      }
    } catch {
      // Verification never fails a listing creation.
    }
  }
}
