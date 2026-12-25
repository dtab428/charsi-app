import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { createListing } from "./marketplace-store";
import type { PublicListing } from "./marketplace";
import { emitNotification } from "./notifications";
import {
  findVerifiedAccountForHandle,
  isAdminUserId,
  type SocialProvider,
} from "./social-accounts";

/**
 * Social finds + the claim queue (spec §36, Dan Dec 25 ~01:20am).
 *
 * A "find" is one post Charsi has seen offering a card for sale on a
 * social source (Reddit, Instagram, X, Facebook, eBay). Finds live in
 * `social_finds` (migration 046), deduped by (source, source_post_id):
 * the same post found twice is one row, forever.
 *
 * THE HARD RULE, tested below: a find becomes a listing ONLY through a
 * claim, and only in two cases —
 *   1. the claimer is the Charsi user whose VERIFIED connected account
 *      matches the find's author handle, or
 *   2. Dan (admin) approves a pending_review claim.
 * An unregistered seller never gets a listing created on their behalf,
 * by any path. An unclaimed find is never a listing, never attributed
 * to anyone, and never shows in the marketplace. A claim creates a
 * DRAFT under the claimer's Discord id (same `createListing` the
 * Discord import uses) — they review and publish it like any Discord
 * draft.
 *
 * Every DB function is best-effort for a missing migration 046: it
 * returns null / false / an empty list instead of throwing (the
 * notifications.ts pattern).
 */

export type SocialFindStatus =
  | "unclaimed"
  | "claimed"
  | "pending_review"
  | "dismissed"
  | "expired";

export type SocialFind = {
  id: string;
  source: SocialProvider | "discord";
  sourcePostId: string;
  sourceUrl: string;
  authorHandle: string;
  authorUserId: string | null;
  cardId: string | null;
  title: string;
  priceCents: number | null;
  status: SocialFindStatus;
  claimedBy: string | null;
  claimedAt: string | null;
  listingId: string | null;
  foundAt: string;
  /** The match the collector recorded (printSlug, kind, grade, photos, ...). */
  raw: Record<string, unknown>;
};

const FIND_COLS = [
  'id::text AS "id"',
  'source AS "source"',
  'source_post_id AS "sourcePostId"',
  'source_url AS "sourceUrl"',
  'author_handle AS "authorHandle"',
  'author_user_id AS "authorUserId"',
  'card_id AS "cardId"',
  'title AS "title"',
  'price_cents AS "priceCents"',
  'status AS "status"',
  'claimed_by AS "claimedBy"',
  `to_char(claimed_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "claimedAt"`,
  'listing_id::text AS "listingId"',
  `to_char(found_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "foundAt"`,
  "raw",
].join(", ");

type FindDbRow = {
  id: string;
  source: string;
  sourcePostId: string;
  sourceUrl: string;
  authorHandle: string;
  authorUserId: string | null;
  cardId: string | null;
  title: string;
  priceCents: number | null;
  status: string;
  claimedBy: string | null;
  claimedAt: string | null;
  listingId: string | null;
  foundAt: string;
  raw: Record<string, unknown> | null;
};

function rowToFind(row: FindDbRow): SocialFind {
  return {
    id: row.id,
    source: row.source as SocialFind["source"],
    sourcePostId: row.sourcePostId,
    sourceUrl: row.sourceUrl,
    authorHandle: row.authorHandle,
    authorUserId: row.authorUserId,
    cardId: row.cardId,
    title: row.title,
    priceCents: row.priceCents,
    status: row.status as SocialFindStatus,
    claimedBy: row.claimedBy,
    claimedAt: row.claimedAt,
    listingId: row.listingId,
    foundAt: row.foundAt,
    raw: row.raw ?? {},
  };
}

export type StoreFindInput = {
  source: SocialFind["source"];
  sourcePostId: string;
  sourceUrl: string;
  authorHandle: string;
  /** Set directly for Discord finds (the author IS a Discord id there). */
  authorUserId?: string | null;
  cardId?: string | null;
  title: string;
  priceCents?: number | null;
  /** The collector's match detail — printSlug, kind, grade, photos, ... */
  raw?: Record<string, unknown>;
};

/**
 * Store one find. ON CONFLICT DO NOTHING on (source, source_post_id):
 * a re-collected post is the same row. When the author matches a
 * VERIFIED connected account, the find is auto-matched to that user
 * (author_user_id) and they get a `claim_available` notification —
 * matching is attribution for the claim queue only, never a listing.
 */
export async function storeSocialFind(
  input: StoreFindInput,
  deps: {
    findVerified?: typeof findVerifiedAccountForHandle;
    notify?: typeof emitNotification;
  } = {},
): Promise<{ find: SocialFind | null; isNew: boolean }> {
  const findVerified = deps.findVerified ?? findVerifiedAccountForHandle;
  const notify = deps.notify ?? emitNotification;
  try {
    const row = await dbOne<FindDbRow>(
      `INSERT INTO social_finds (source, source_post_id, source_url, author_handle, author_user_id, card_id, title, price_cents, raw)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (source, source_post_id) DO NOTHING
       RETURNING ${FIND_COLS}`,
      [
        input.source,
        input.sourcePostId,
        input.sourceUrl,
        input.authorHandle,
        input.authorUserId ?? null,
        input.cardId ?? null,
        input.title.slice(0, 300),
        input.priceCents ?? null,
        JSON.stringify(input.raw ?? {}),
      ],
    );
    if (!row) return { find: null, isNew: false };
    const find = rowToFind(row);
    // Auto-match: only a VERIFIED connection counts. An unverified
    // handle never attributes, and an unregistered seller never
    // matches anyone. Link-fed finds with no author handle skip this.
    if (!find.authorUserId && input.source !== "discord" && input.authorHandle) {
      const matched = await findVerified(input.source as SocialProvider, input.authorHandle).catch(() => null);
      if (matched) {
        const updated = await dbOne<FindDbRow>(
          `UPDATE social_finds SET author_user_id = $1 WHERE id = $2 RETURNING ${FIND_COLS}`,
          [matched.userId, find.id],
        ).catch(() => null);
        if (updated) {
          find.authorUserId = matched.userId;
          await notify({
            userId: matched.userId,
            type: "claim_available",
            title: `Your ${input.source} post is on Charsi — claim it`,
            body: `Charsi found your post "${find.title.slice(0, 120)}" — claim it and it becomes a draft listing under your account.`,
            link: "/claims",
            refType: "social_find",
            refId: find.id,
          }).catch(() => undefined);
        }
      }
    }
    return { find, isNew: true };
  } catch (error) {
    if (isDbNotSetupError(error)) return { find: null, isNew: false };
    throw error;
  }
}

/** Finds for one author handle on one source, newest first. */
export async function listFindsForHandle(
  source: SocialFind["source"],
  handle: string,
  limit = 50,
): Promise<SocialFind[]> {
  try {
    const rows = await dbQuery<FindDbRow>(
      `SELECT ${FIND_COLS} FROM social_finds
        WHERE source = $1 AND lower(author_handle) = lower($2)
        ORDER BY found_at DESC LIMIT $3`,
      [source, handle, limit],
    );
    return rows.map(rowToFind);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Unclaimed finds, newest first — the public claim queue. */
export async function listUnclaimedFinds(limit = 50): Promise<SocialFind[]> {
  try {
    const rows = await dbQuery<FindDbRow>(
      `SELECT ${FIND_COLS} FROM social_finds WHERE status = 'unclaimed' ORDER BY found_at DESC LIMIT $1`,
      [limit],
    );
    return rows.map(rowToFind);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Finds one user claimed or is waiting on, newest first. */
export async function listClaimsForUser(userId: string, limit = 50): Promise<SocialFind[]> {
  try {
    const rows = await dbQuery<FindDbRow>(
      `SELECT ${FIND_COLS} FROM social_finds
        WHERE claimed_by = $1 AND status IN ('claimed', 'pending_review')
        ORDER BY found_at DESC LIMIT $2`,
      [userId, limit],
    );
    return rows.map(rowToFind);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** The admin review queue: claims waiting on Dan. */
export async function listPendingReviewFinds(limit = 50): Promise<SocialFind[]> {
  try {
    const rows = await dbQuery<FindDbRow>(
      `SELECT ${FIND_COLS} FROM social_finds WHERE status = 'pending_review' ORDER BY found_at DESC LIMIT $1`,
      [limit],
    );
    return rows.map(rowToFind);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

export async function getSocialFind(id: string): Promise<SocialFind | null> {
  try {
    const row = await dbOne<FindDbRow>(`SELECT ${FIND_COLS} FROM social_finds WHERE id = $1`, [id]);
    return row ? rowToFind(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Pure: what may happen to this find for this user. `verifiedMatch` is
 * true only when the user owns the VERIFIED connected account matching
 * the find's author handle (or, for Discord finds, IS the author).
 * Draft = the claim creates a listing at once; review = the claim waits
 * on Dan and creates nothing yet. Everything else is refused.
 */
export function decideClaim(
  find: Pick<SocialFind, "status">,
  verifiedMatch: boolean,
): { ok: true; mode: "draft" | "review" } | { ok: false; error: string } {
  if (find.status === "claimed") return { ok: false, error: "That find was already claimed." };
  if (find.status === "pending_review") return { ok: false, error: "That claim is already waiting on Dan." };
  if (find.status !== "unclaimed") return { ok: false, error: "That find can't be claimed." };
  return { ok: true, mode: verifiedMatch ? "draft" : "review" };
}

/** Pure: may this admin review this claim? Only Dan, only pending_review. */
export function decideReview(
  find: Pick<SocialFind, "status" | "claimedBy">,
  isAdmin: boolean,
): { ok: true } | { ok: false; error: string } {
  if (!isAdmin) return { ok: false, error: "Only Dan reviews claims." };
  if (find.status !== "pending_review" || !find.claimedBy) {
    return { ok: false, error: "That claim isn't waiting on review." };
  }
  return { ok: true };
}

type DraftDeps = {
  createListingFn?: typeof createListing;
  notify?: typeof emitNotification;
};

/**
 * Build the draft a claim creates, from the find + the collector's
 * recorded match. Priceless finds draft as Best Offer (price null),
 * unmatched finds draft with no card — the claimer picks it on review,
 * exactly like an unmatched Discord draft.
 */
export function draftInputForClaim(
  find: SocialFind,
  claimer: { id: string; name: string; avatar: string | null },
) {
  const raw = find.raw ?? {};
  const str = (key: string): string | null => (typeof raw[key] === "string" ? (raw[key] as string) : null);
  const photos = Array.isArray(raw.photos) ? (raw.photos as unknown[]).filter((p): p is string => typeof p === "string").slice(0, 6) : [];
  return {
    sellerId: claimer.id,
    sellerName: claimer.name,
    sellerAvatar: claimer.avatar,
    cardId: find.cardId,
    printSlug: str("printSlug") ?? "",
    kind: (str("kind") === "graded" ? "graded" : "raw") as "graded" | "raw",
    company: str("company"),
    grade: str("grade"),
    wear: str("wear"),
    quantity: typeof raw.quantity === "number" && raw.quantity > 0 ? Math.floor(raw.quantity) : 1,
    priceCents: find.priceCents,
    notes: `Claimed from ${find.source} — review before publishing. ${find.sourceUrl}`.slice(0, 500),
    photos,
    certNumber: str("certNumber"),
    status: "draft" as const,
    source: find.source,
    originRef: find.sourceUrl,
    origin: "auto" as const,
    lotItems: (Array.isArray(raw.lotItems) ? raw.lotItems : null) as never,
  };
}

async function createClaimDraft(
  find: SocialFind,
  claimer: { id: string; name: string; avatar: string | null },
  deps: DraftDeps,
): Promise<PublicListing> {
  const createListingFn = deps.createListingFn ?? createListing;
  return createListingFn(draftInputForClaim(find, claimer));
}

/**
 * Claim a find. Verified match → the draft is created at once and the
 * find is `claimed`. Unverified (the handle is connected but not
 * verified, or not connected at all) → the find becomes
 * `pending_review` with the claimer recorded, and Dan approves it.
 * Anything else — a claimed find, a dismissed find, a claim by a
 * stranger with no connection to the handle — is refused.
 */
export async function claimFind(
  userId: string,
  claimer: { id: string; name: string; avatar: string | null },
  findId: string,
  deps: DraftDeps & { findVerified?: typeof findVerifiedAccountForHandle } = {},
): Promise<
  | { ok: true; find: SocialFind; listingId: string | null; pendingReview: boolean }
  | { ok: false; error: string }
> {
  const find = await getSocialFind(findId);
  if (!find) return { ok: false, error: "That find doesn't exist." };
  const findVerified = deps.findVerified ?? findVerifiedAccountForHandle;
  const verified =
    find.source === "discord"
      ? find.authorUserId === userId
      : await findVerified(find.source as SocialProvider, find.authorHandle)
          .then((account) => account?.userId === userId)
          .catch(() => false);
  const decision = decideClaim(find, verified);
  if (!decision.ok) return decision;
  if (decision.mode === "review") {
    // No verified match: the claim waits on Dan, it never creates a
    // listing on its own. This is the rule that keeps an unregistered
    // seller's post from becoming someone else's listing.
    try {
      const updated = await dbOne<FindDbRow>(
        `UPDATE social_finds SET status = 'pending_review', claimed_by = $1
          WHERE id = $2 AND status = 'unclaimed' RETURNING ${FIND_COLS}`,
        [userId, findId],
      );
      if (!updated) return { ok: false, error: "That find can't be claimed." };
      return { ok: true, find: rowToFind(updated), listingId: null, pendingReview: true };
    } catch (error) {
      if (isDbNotSetupError(error)) return { ok: false, error: "Claims need the database update (migration 046) first." };
      throw error;
    }
  }
  const listing = await createClaimDraft(find, claimer, deps);
  try {
    const updated = await dbOne<FindDbRow>(
      `UPDATE social_finds SET status = 'claimed', claimed_by = $1, claimed_at = now(), listing_id = $2
        WHERE id = $3 AND status = 'unclaimed' RETURNING ${FIND_COLS}`,
      [userId, listing.id, findId],
    );
    if (!updated) return { ok: false, error: "That find was claimed just now by someone else." };
    await (deps.notify ?? emitNotification)({
      userId,
      type: "claim_confirmed",
      title: "Your claim created a draft listing",
      body: `Your ${find.source} post is now a draft under your account — review it and publish when it looks right.`,
      link: `/listings/${listing.id}`,
      refType: "social_find",
      refId: find.id,
    }).catch(() => undefined);
    return { ok: true, find: rowToFind(updated), listingId: listing.id, pendingReview: false };
  } catch (error) {
    if (isDbNotSetupError(error)) return { ok: false, error: "Claims need the database update (migration 046) first." };
    throw error;
  }
}

/**
 * Admin review of a pending_review claim. Approve → the draft is
 * created under the ORIGINAL claimer (not Dan) and the find is
 * `claimed`. Deny → the find goes back to `unclaimed`, claimer
 * cleared. Only Dan (ADMIN_DISCORD_USER_ID) may call this.
 */
export async function reviewClaim(
  adminId: string,
  findId: string,
  approve: boolean,
  deps: DraftDeps = {},
): Promise<{ ok: true; find: SocialFind; listingId: string | null } | { ok: false; error: string }> {
  if (!isAdminUserId(adminId)) return { ok: false, error: "Only Dan reviews claims." };
  const find = await getSocialFind(findId);
  if (!find) return { ok: false, error: "That find doesn't exist." };
  const decision = decideReview(find, isAdminUserId(adminId));
  if (!decision.ok) return decision;
  // decideReview already proved claimedBy is set; narrow it for the rest.
  if (!find.claimedBy) return { ok: false, error: "That claim isn't waiting on review." };
  try {
    if (!approve) {
      const updated = await dbOne<FindDbRow>(
        `UPDATE social_finds SET status = 'unclaimed', claimed_by = NULL
          WHERE id = $1 AND status = 'pending_review' RETURNING ${FIND_COLS}`,
        [findId],
      );
      if (!updated) return { ok: false, error: "That claim isn't waiting on review." };
      return { ok: true, find: rowToFind(updated), listingId: null };
    }
    // Approve drafts under the ORIGINAL claimer (find.claimedBy), never
    // under Dan — the identity comes from the users table, not the caller.
    const claimerRow = await dbOne<{ id: string; name: string | null; avatar_url: string | null }>(
      `SELECT id, name, avatar_url FROM users WHERE id = $1`,
      [find.claimedBy],
    ).catch(() => null);
    const claimer = {
      id: find.claimedBy,
      name: claimerRow?.name ?? "Seller",
      avatar: claimerRow?.avatar_url ?? null,
    };
    const listing = await createClaimDraft(find, claimer, deps);
    const updated = await dbOne<FindDbRow>(
      `UPDATE social_finds SET status = 'claimed', claimed_at = now(), listing_id = $1
        WHERE id = $2 AND status = 'pending_review' RETURNING ${FIND_COLS}`,
      [listing.id, findId],
    );
    if (!updated) return { ok: false, error: "That claim isn't waiting on review." };
    await (deps.notify ?? emitNotification)({
      userId: find.claimedBy,
      type: "claim_confirmed",
      title: "Dan approved your claim — draft created",
      body: `Your ${find.source} post is now a draft under your account — review it and publish when it looks right.`,
      link: `/listings/${listing.id}`,
      refType: "social_find",
      refId: find.id,
    }).catch(() => undefined);
    return { ok: true, find: rowToFind(updated), listingId: listing.id };
  } catch (error) {
    if (isDbNotSetupError(error)) return { ok: false, error: "Claims need the database update (migration 046) first." };
    throw error;
  }
}

/** Dismiss a find (spam, wrong card, not a sale). Admin, or the verified owner it matched. */
export async function dismissFind(
  userId: string,
  findId: string,
  deps: { findVerified?: typeof findVerifiedAccountForHandle } = {},
): Promise<boolean> {
  const find = await getSocialFind(findId);
  if (!find || find.status === "claimed") return false;
  const findVerified = deps.findVerified ?? findVerifiedAccountForHandle;
  const allowed =
    isAdminUserId(userId) ||
    (find.source !== "discord" &&
      (await findVerified(find.source as SocialProvider, find.authorHandle)
        .then((account) => account?.userId === userId)
        .catch(() => false)));
  if (!allowed) return false;
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE social_finds SET status = 'dismissed' WHERE id = $1 RETURNING id`,
      [findId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}
