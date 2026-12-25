import crypto from "node:crypto";
import { put } from "@vercel/blob";
import { MAX_LISTING_PHOTO_BYTES, photoExtension } from "./listing-photos";

/**
 * Ticket evidence photos (migration 036): the item as received, in
 * the buyer's hands, for not-as-described / damaged tickets. URLs
 * only (Vercel Blob, same as listing photos) — no image bytes in
 * the DB. Same limits as listings (JPEG, PNG or WebP, 700 KB each),
 * at most 4 per ticket: evidence is a handful of close-ups, not a
 * gallery. Uploaded blobs are orphaned if the ticket is never
 * created — the form uploads at submit time, so that window is
 * seconds, same as listings.
 */

export const MAX_TICKET_PHOTOS = 4;

/** Upload validated photo files to Blob. Returns the URLs, or an error message when a file is bad. */
export async function uploadTicketPhotos(files: File[]): Promise<{ urls: string[] } | { error: string }> {
  if (files.length === 0 || files.length > MAX_TICKET_PHOTOS) {
    return { error: `Add between 1 and ${MAX_TICKET_PHOTOS} photos.` };
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
    return { error: "Photo uploads need a Vercel Blob store. In Vercel, open charsi-app → Storage → create a Blob store and connect it, then redeploy." };
  }
  const urls: string[] = [];
  for (const file of files) {
    if (file.size === 0 || file.size > MAX_LISTING_PHOTO_BYTES) {
      return { error: "Each photo must be a JPEG, PNG, or WebP under 700 KB." };
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const ext = photoExtension(bytes);
    if (!ext) {
      return { error: "Each photo must be a JPEG, PNG, or WebP." };
    }
    try {
      const blob = await put(`tickets/${crypto.randomUUID()}.${ext}`, file, { access: "public", contentType: file.type || `image/${ext === "jpg" ? "jpeg" : ext}` });
      urls.push(blob.url);
    } catch {
      return { error: "Those photos didn’t upload. Try again." };
    }
  }
  return { urls };
}

/** Pull the photo files out of a multipart form. Empty when the form carries none. */
export function ticketPhotoFiles(form: FormData): File[] {
  return form.getAll("photos").filter((entry): entry is File => entry instanceof File);
}
