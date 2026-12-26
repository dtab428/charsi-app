import crypto from "node:crypto";
import { put } from "@vercel/blob";
import { recordApiUsage } from "@/lib/api-usage";
import { MAX_LISTING_PHOTOS } from "@/lib/marketplace";
import { MAX_LISTING_PHOTO_BYTES, photoExtension } from "@/lib/listing-photos";
import { guardWrite } from "@/lib/market-guard";

export const runtime = "nodejs";

/**
 * Upload listing photos to Vercel Blob. POST multipart with up to 6
 * `photos` (JPEG, PNG or WebP, 700 KB each). Answers { urls }.
 *
 * The forms shrink big phone photos on-device first (see
 * src/lib/photo-compress.ts), so the 700 KB cap here is a backstop for
 * direct API use, not the rejection users used to hit. A stored photo
 * IS the WebP derivative the Dec 22 image rule calls for; the blob URL
 * stays the full-res zoom source.
 *
 * Vercel Blob free tier (Hobby, verified Dec 2026): 1 GB storage, 10 GB
 * data transfer/month, 10,000 simple operations and 2,000 advanced
 * operations (each put counts) a month, with hard caps — over the cap,
 * Blob is blocked until the 30-day window resets. At 700 KB a photo,
 * 1 GB holds ~1,400 photos. Hobby is non-commercial use.
 *
 * Setup: create a Blob store in the Vercel dashboard and connect it to
 * charsi-app; Vercel injects BLOB_READ_WRITE_TOKEN. Until it is set,
 * this route answers 503 with setup instructions instead of failing.
 * Uploaded blobs are orphaned if the listing is never created — the
 * listing form uploads at submit time, so that window is seconds.
 * Limits live in src/lib/listing-photos.ts so the forms check the same
 * rules before uploading.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "listing-photos");
  if ("response" in checked) return checked.response;
  if (!process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
    return Response.json(
      { error: "Photo uploads need a Vercel Blob store. In Vercel, open charsi-app → Storage → create a Blob store and connect it, then redeploy.", unconfigured: true },
      { status: 503 },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Those photos didn’t come through." }, { status: 400 });
  }
  const files = form.getAll("photos").filter((entry): entry is File => entry instanceof File);
  if (files.length === 0 || files.length > MAX_LISTING_PHOTOS) {
    return Response.json({ error: `Add between 1 and ${MAX_LISTING_PHOTOS} photos.` }, { status: 400 });
  }
  const urls: string[] = [];
  for (const file of files) {
    if (file.size === 0 || file.size > MAX_LISTING_PHOTO_BYTES) {
      return Response.json({ error: "Each photo must be a JPEG, PNG, or WebP under 700 KB." }, { status: 400 });
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const ext = photoExtension(bytes);
    if (!ext) {
      return Response.json({ error: "Each photo must be a JPEG, PNG, or WebP." }, { status: 400 });
    }
    try {
      const blob = await put(`listings/${crypto.randomUUID()}.${ext}`, file, { access: "public", contentType: file.type || `image/${ext === "jpg" ? "jpeg" : ext}` });
      urls.push(blob.url);
      await recordApiUsage("vercel-blob", 1);
    } catch {
      return Response.json({ error: "Those photos didn’t upload. Try again." }, { status: 503 });
    }
  }
  return Response.json({ urls }, { status: 201 });
}
