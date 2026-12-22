/**
 * Timestamp-photo verification badge (slice 9, spec §15.3) — v1.
 *
 * Discord trading proves possession with a timestamp photo: the card (or
 * slab) photographed next to a handwritten note with the seller's name and
 * the date. Charsi makes it official in two steps, both in v1:
 *
 *  1. A Discord-sourced draft cannot be published without at least one
 *     attached photo, and the author attests on publish that one of the
 *     photos is a timestamp photo of this card (a checkbox — their
 *     attestation, not Charsi's claim). The attested photo is stored as
 *     `listings.timestamp_photo_url`.
 *  2. A published listing with an attested photo carries a "Timestamp
 *     photo included" badge — on the web listing page and in Discord
 *     embeds. The badge says what it is (photo included, possession at
 *     photo time) and is NEVER a guarantee or a "verified".
 *
 * Honesty rule (spec §15.3 abuse note): a timestamp photo proves
 * possession at photo time, not that the seller still has the card or
 * will ship it. Every user-facing string here reflects that. Charsi
 * checkout is the buyer protection, not the badge.
 *
 * No automated verification in v1: no OCR date check, no photo/card
 * matching, no "Timestamp verified" promotion. `timestamp_verified`
 * stays FALSE always; the badge reads from the photo-attached +
 * author-attested state, NOT from that column. The follow-up spike
 * (automated check) uses the `timestamp_verified` + `timestamp_checked_at`
 * seam this slice leaves behind.
 *
 * Pure functions only — no DB, no Discord — so the tests run without
 * either. The store calls checkDiscordDraftPublish() inside
 * updateListing() and throws PublishBlockedError, which the PATCH route
 * turns into a 400 with the plain message.
 */

/** The badge label, used on the web listing page and in Discord embeds. */
export const TIMESTAMP_BADGE_LABEL = "Timestamp photo included";

/**
 * The honest note shown with the badge on the web listing page. Says
 * what the photo proves (possession at photo time) and what it does not
 * (still has it, will ship, any guarantee). Charsi checkout is named as
 * the protection, not the badge.
 */
export const TIMESTAMP_BADGE_NOTE =
  "The seller included a photo of this card with a handwritten note and date. It shows they had the card when the photo was taken — not a guarantee they still have it or will ship. Paying through Charsi checkout is what protects your purchase.";

/** The short version of the note, for the Discord DM footer when a badge is shown. */
export const TIMESTAMP_BADGE_NOTE_SHORT =
  "“Timestamp photo included” means the seller shared a photo of the card with a handwritten note and date — it shows they had the card then, not a guarantee they will ship.";

/** The attestation checkbox copy on the publish step (the author's words, not Charsi's claim). */
export const TIMESTAMP_ATTEST_LABEL = "This photo is a timestamp photo of this card";

/** The explanation under the attestation checkbox. */
export const TIMESTAMP_ATTEST_NOTE =
  "Your statement, not Charsi's check: you photographed this card next to a handwritten note with your name and the date. It shows you had the card when the photo was taken — it doesn't guarantee you'll still have it or will ship it. Buyers are protected by paying through Charsi checkout.";

/** Plain publish-gate failure: a Discord draft needs a photo attached. */
export const TIMESTAMP_PHOTO_REQUIRED_MESSAGE = "Add at least one photo of the card before publishing — a Discord draft can't be published without a photo.";

/** Plain publish-gate failure: the author has not attested the timestamp photo. */
export const TIMESTAMP_ATTEST_REQUIRED_MESSAGE =
  "Confirm the timestamp photo before publishing — tick the box saying the photo is a timestamp photo of this card.";

/** Plain publish-gate failure: the picked timestamp photo is not on the listing. */
export const TIMESTAMP_PHOTO_PICK_MESSAGE = "Pick one of the listing's photos as the timestamp photo.";

/** Thrown by the publish gate so the route can answer 400 with the plain message. */
export class PublishBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublishBlockedError";
  }
}

export type TimestampPhotoState = {
  /** The attested timestamp photo (listings.timestamp_photo_url). Null/absent before migration 016, or when nothing was attested. */
  timestampPhotoUrl?: string | null;
  /** v1: always false. The badge never reads this column. */
  timestampVerified?: boolean;
  /** The listing's photos, when known — the attested photo must still be one of them. */
  photos?: readonly string[] | null;
};

/**
 * The badge predicate: the listing has an attested timestamp photo, and
 * that photo is still on the listing when the photos are known. A
 * missing column (pre-migration 016) reads as unattested — no badge,
 * never an error. `timestampVerified` is deliberately NOT consulted:
 * v1's badge is "photo included + author attested", not a verification.
 */
export function hasTimestampPhoto(listing: TimestampPhotoState): boolean {
  const url = listing.timestampPhotoUrl;
  if (typeof url !== "string" || url.trim() === "") return false;
  if (listing.photos !== undefined && listing.photos !== null && !listing.photos.includes(url)) return false;
  return true;
}

export type DiscordDraftPublishInput = {
  /** The listing's source — the gate only applies to source 'discord'. */
  source: string;
  /** The listing's current status. */
  status: string;
  /** The listing's current photos. */
  photos: readonly string[] | null | undefined;
};

export type DiscordDraftPublishPatch = {
  /** The status being requested (only 'active' publishes). */
  status?: string;
  /** Replacement photos, when the publish also changes them. */
  photos?: string[];
  /** The author's attestation checkbox. */
  attestTimestamp?: boolean;
  /** Which photo is the timestamp photo; defaults to the first photo. */
  timestampPhotoUrl?: string | null;
};

export type DiscordDraftPublishResult = { ok: true; timestampPhotoUrl: string | null } | { ok: false; error: string };

/**
 * Pure publish gate for a draft going active. Non-Discord drafts and
 * non-publish transitions pass straight through — their existing rules
 * (draft → active needs an own photo) are untouched. A Discord draft
 * needs at least one attached photo — the Discord post's own attachments
 * count, because the attachment IS the timestamp photo — plus the
 * author's attestation checkbox and a timestamp photo that is one of the
 * listing's photos.
 */
export function checkDiscordDraftPublish(
  current: DiscordDraftPublishInput,
  patch: DiscordDraftPublishPatch,
): DiscordDraftPublishResult {
  if (patch.status !== "active" || current.status !== "draft" || current.source !== "discord") {
    return { ok: true, timestampPhotoUrl: null };
  }
  const photos = patch.photos ?? current.photos ?? [];
  if (photos.length === 0) return { ok: false, error: TIMESTAMP_PHOTO_REQUIRED_MESSAGE };
  if (patch.attestTimestamp !== true) return { ok: false, error: TIMESTAMP_ATTEST_REQUIRED_MESSAGE };
  const timestampPhotoUrl = patch.timestampPhotoUrl ?? photos[0] ?? null;
  if (!timestampPhotoUrl || !photos.includes(timestampPhotoUrl)) {
    return { ok: false, error: TIMESTAMP_PHOTO_PICK_MESSAGE };
  }
  return { ok: true, timestampPhotoUrl };
}
