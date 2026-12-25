import crypto from "node:crypto";
import { BlobAccessError, BlobFileTooLargeError, BlobServiceNotAvailable, BlobServiceRateLimited, BlobStoreNotFoundError, BlobStoreSuspendedError, put } from "@vercel/blob";
import { MAX_LISTING_PHOTOS } from "@/lib/marketplace";
import { MAX_LISTING_PHOTO_BYTES, photoExtension } from "@/lib/listing-photos";
import { guardWrite } from "@/lib/market-guard";

export const runtime = "nodejs";

/**
 * What a failed Blob put() means, in the client's terms. The SDK
 * retries internally (VERCEL_BLOB_RETRIES, default 10) before it
 * throws, so a throw here is a persistent failure, not a blip — and
 * it used to be swallowed into one generic string, which is how a
 * storage failure reached Dan's phone as "Those photos didn't upload.
 * Try again." with no cause and no trace in the logs. There is no
 * dedicated quota code in this SDK version, so a cap hit is read off
 * the suspended-store error (Vercel suspends a Hobby store over its
 * cap) plus a message sniff as a backstop.
 */
type BlobPutFailure = { kind: "storage-unavailable" | "rate-limited" | "transient" | "storage-unconfigured" | "validation"; message: string };

function classifyBlobPutError(error: unknown): BlobPutFailure {
  if (error instanceof BlobStoreSuspendedError) {
    return {
      kind: "storage-unavailable",
      message: "Photo storage is full right now — the photo store hit its limit. Check Vercel → Storage to see usage, then try again.",
    };
  }
  if (error instanceof BlobServiceRateLimited) {
    return { kind: "rate-limited", message: "Too many uploads at once — give it a moment and try again." };
  }
  if (error instanceof BlobServiceNotAvailable) {
    return { kind: "transient", message: "The photo store didn't answer — try again in a moment." };
  }
  if (error instanceof BlobAccessError || error instanceof BlobStoreNotFoundError) {
    return { kind: "storage-unconfigured", message: "Photo uploads aren't set up right now — the photo store needs attention in Vercel." };
  }
  if (error instanceof BlobFileTooLargeError) {
    return { kind: "validation", message: "That photo is too big for the photo store." };
  }
  const text = error instanceof Error ? error.message : "";
  if (/suspend|quota|exceeded|usage limit|storage limit/i.test(text)) {
    return {
      kind: "storage-unavailable",
      message: "Photo storage is full right now — the photo store hit its limit. Check Vercel → Storage to see usage, then try again.",
    };
  }
  return { kind: "transient", message: "The photo store didn't answer — try again in a moment." };
}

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
      {
        error: "Photo uploads need a Vercel Blob store. In Vercel, open charsi-app → Storage → create a Blob store and connect it, then redeploy.",
        kind: "storage-unconfigured",
        unconfigured: true,
      },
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
    } catch (error) {
      // Logged server-side so a storage failure leaves a trace — the
      // Dec 25 failure was invisible in production logs because the
      // catch swallowed the error. The client gets the specific
      // reason plus a machine-readable kind, never a bare "try again".
      console.error("[listing-photos] Blob put failed", error);
      const failure = classifyBlobPutError(error);
      return Response.json({ error: failure.message, kind: failure.kind }, { status: 503 });
    }
  }
  return Response.json({ urls }, { status: 201 });
}
