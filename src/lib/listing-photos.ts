import { MAX_LISTING_PHOTOS } from "./marketplace";

/**
 * Seller listing photos, shared by the create-listing form, the draft
 * review, the live-listing photo section, and the upload route.
 *
 * Limits: JPEG, PNG or WebP, 700 KB each, at most 6 per listing. The
 * 700 KB cap is a server-side backstop now, not the user-facing
 * rejection it used to be — the forms shrink big phone photos
 * on-device first (src/lib/photo-compress.ts), so a normal photo
 * never reaches this check too big. The route still re-checks every
 * file and sniffs its bytes; the client-side checks here are only for
 * instant feedback, so a bad pick never makes a wasted upload round
 * trip.
 */
export const MAX_LISTING_PHOTO_BYTES = 700_000;

export const LISTING_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/**
 * File-picker accept list for photo inputs: the stored types plus
 * HEIC/HEIF, which iPhones produce by default. An HEIC picked here is
 * converted on-device (see src/lib/photo-compress.ts) — it is never a
 * stored type, so isListingPhotoFile still rejects a raw HEIC.
 */
export const LISTING_PHOTO_INPUT_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif";

/** Shown when a photo could not be converted on this device — e.g. an HEIC on a browser that cannot decode it. */
export const UNCONVERTIBLE_PHOTO_ERROR =
  "That photo couldn't be converted on this device. On iPhone, pick it from your photo library, or set Camera to Most Compatible and retake it.";

/** Sniff the image type off the first bytes — the file's own type label can't be trusted. */
export function photoExtension(bytes: Uint8Array): "jpg" | "png" | "webp" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "webp";
  return null;
}

/** One picked file: non-empty, within the size limit, and a JPEG, PNG or WebP. */
export function isListingPhotoFile(file: { size: number; type: string }): boolean {
  return file.size > 0 && file.size <= MAX_LISTING_PHOTO_BYTES && (LISTING_PHOTO_TYPES as readonly string[]).includes(file.type);
}

/** The message the form shows when a picked set has a bad file — null when every file is fine. */
export function photoListError(files: readonly { size: number; type: string }[]): string | null {
  if (files.some((file) => !isListingPhotoFile(file))) return "Each photo must be a JPEG, PNG, or WebP under 700 KB.";
  return null;
}

/** How many more photos fit alongside the ones already on the listing (uploads plus inherited slab photos). */
export function remainingPhotoSlots(photoCount: number): number {
  return Math.max(0, MAX_LISTING_PHOTOS - photoCount);
}

/**
 * Move one photo within the list — the drag handle and the ‹ › buttons
 * share this, so both reorder the same way. The moved photo keeps its
 * identity: callers hold per-photo state (upload progress, a failure
 * line, a retry) against the photo object or its id, never its index,
 * so the state follows the photo when it moves. Out-of-range indexes
 * are no-ops, the input is never mutated, and the length never
 * changes — reordering can never drop a photo or break the 6-photo
 * cap.
 */
export function movePhoto<T>(photos: readonly T[], from: number, to: number): T[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= photos.length || to < 0 || to >= photos.length || from === to) {
    return [...photos];
  }
  const next = [...photos];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}
