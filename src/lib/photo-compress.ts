import { isListingPhotoFile, LISTING_PHOTO_TYPES, MAX_LISTING_PHOTO_BYTES } from "./listing-photos";

/**
 * Client-side photo compression for listing (and OCR) uploads.
 *
 * Diagnosis (Dec 25, 2026): a normal phone photo is 1–4 MB, and every
 * pick path rejected anything over 700 KB — client form, OCR route and
 * upload route alike — so Dan's uploads "kept getting errors". The
 * Vercel Blob store IS configured (BLOB_READ_WRITE_TOKEN is set in
 * Production + Preview), so uploads are not broken at the storage end;
 * the 700 KB rejection is the blocker.
 *
 * Fix: shrink the photo on the user's own device before it is picked
 * up by any validation — downscale to a WebP derivative (the Dec 22
 * image rule: one high-quality WebP per photo in Blob, source URL kept
 * as the zoom source). The 700 KB server cap stays as a backstop for
 * direct API use; a photo the browser cannot shrink to fit still gets
 * the old message. Compression never throws and never blocks the form:
 * on any failure the original file is returned and the caller's usual
 * validation runs — and a decode or encode that does not settle in
 * time counts as a miss, so a stuck canvas can never freeze the form.
 */

/** Largest side, in px, of the first compression attempt. 1600px keeps plenty of detail for a listing photo. */
export const COMPRESSED_MAX_DIMENSION = 1600;

export type CompressionAttempt = { maxDimension: number; quality: number };

/** Long side / JPEG-quality schedule, tried in order until one fits under the cap. */
export const COMPRESSION_ATTEMPTS: readonly CompressionAttempt[] = [
  { maxDimension: 1600, quality: 0.85 },
  { maxDimension: 1600, quality: 0.7 },
  { maxDimension: 1200, quality: 0.7 },
  { maxDimension: 1200, quality: 0.55 },
  { maxDimension: 900, quality: 0.55 },
  { maxDimension: 900, quality: 0.4 },
];

/** Scale (width, height) to fit inside maxDimension on the long side, preserving aspect. Never upscales. */
export function fitWithin(maxDimension: number, width: number, height: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A decoded image, ready to draw. `source` is an ImageBitmap (or an <img> on the fallback path). */
export type DecodedPhoto = { source: unknown; width: number; height: number };

/** The browser APIs compression needs, injectable so tests can fake the canvas. */
export type PhotoCompressorEnv = {
  /** Decode a file into a drawable image. Null when the file is not a decodable image. */
  decode: (file: File) => Promise<DecodedPhoto | null>;
  /** Draw the decoded image scaled into a fresh canvas and encode it. Null when the browser cannot encode that mime. */
  render: (decoded: DecodedPhoto, width: number, height: number, mime: string, quality: number) => Promise<Blob | null>;
};

function browserDecode(file: File): Promise<DecodedPhoto | null> {
  // createImageBitmap honours EXIF orientation when asked; the <img>
  // fallback covers browsers without it — and browsers where the
  // bitmap call never settles (seen in headless shells): the race
  // falls back after 8s instead of hanging the upload.
  if (typeof createImageBitmap !== "function") return decodeWithImageElement(file);
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        void decodeWithImageElement(file).then(resolve);
      }
    }, 8000);
    createImageBitmap(file, { imageOrientation: "from-image" })
      .then((bitmap) => {
        if (done) {
          bitmap.close();
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve({ source: bitmap, width: bitmap.width, height: bitmap.height });
      })
      .catch(() => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        void decodeWithImageElement(file).then(resolve);
      });
  });
}

function decodeWithImageElement(file: File): Promise<DecodedPhoto | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function browserRender(decoded: DecodedPhoto, width: number, height: number, mime: string, quality: number): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(decoded.source as CanvasImageSource, 0, 0, width, height);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality));
}

/** The real browser environment. Only called from the entry point, never at import time. */
export function browserPhotoCompressorEnv(): PhotoCompressorEnv {
  return { decode: browserDecode, render: browserRender };
}

function fileNameFor(base: string, mime: string): string {
  const stem = base.replace(/\.[^.]+$/, "").trim() || "photo";
  return `${stem}.${mime === "image/webp" ? "webp" : "jpg"}`;
}

/**
 * Shrink a photo to fit the listing cap. Returns the compressed file,
 * or null when the file cannot be decoded or encoded at all. When no
 * attempt fits, returns the smallest derivative produced — the caller
 * still rejects it with the usual message, but the work is done.
 *
 * Never hangs: a decode or encode that does not settle in time counts
 * as a miss and the loop moves on (three encode misses in a row stop
 * the loop outright). A frozen canvas must never freeze the form.
 */
export type CompressTimeouts = { decodeMs?: number; renderMs?: number };
const DEFAULT_TIMEOUTS: Required<CompressTimeouts> = { decodeMs: 15_000, renderMs: 10_000 };

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  // The rejection branch matters: without it a late rejection is an
  // unhandled rejection even after the race has settled.
  const settled = promise.then(
    (value) => (clearTimeout(timer), value),
    () => (clearTimeout(timer), fallback),
  );
  return Promise.race([settled, timeout]);
}

export async function tryCompressPhoto(file: File, env: PhotoCompressorEnv, timeouts: CompressTimeouts = {}): Promise<File | null> {
  const { decodeMs, renderMs } = { ...DEFAULT_TIMEOUTS, ...timeouts };
  let decoded: DecodedPhoto | null = null;
  try {
    decoded = await withTimeout(env.decode(file), decodeMs, null);
  } catch {
    return null;
  }
  if (!decoded || decoded.width <= 0 || decoded.height <= 0) return null;
  let smallest: { blob: Blob; mime: string } | null = null;
  let misses = 0;
  for (const attempt of COMPRESSION_ATTEMPTS) {
    const { width, height } = fitWithin(attempt.maxDimension, decoded.width, decoded.height);
    for (const mime of ["image/webp", "image/jpeg"]) {
      let blob: Blob | null = null;
      try {
        blob = await withTimeout(env.render(decoded, width, height, mime, attempt.quality), renderMs, null);
      } catch {
        blob = null;
      }
      if (!blob || blob.size === 0) {
        misses += 1;
        if (misses >= 3) break;
        continue;
      }
      misses = 0;
      if (!smallest || blob.size < smallest.blob.size) smallest = { blob, mime };
      if (blob.size <= MAX_LISTING_PHOTO_BYTES) {
        return new File([blob], fileNameFor(file.name, mime), { type: mime });
      }
      // This mime encoded fine — a JPEG at the same size/quality would
      // only be bigger, so move to the next (smaller) attempt.
      break;
    }
    if (misses >= 3) break;
  }
  if (smallest) return new File([smallest.blob], fileNameFor(file.name, smallest.mime), { type: smallest.mime });
  return null;
}

/**
 * The file a pick handler should keep: unchanged when it already fits
 * the listing rules, shrunk on-device when it is only too big, and the
 * original on any failure so the caller's validation shows its usual
 * message. Non-image files pass through untouched (the caller rejects
 * them, as before).
 */
export async function preparePhotoFile(file: File, env?: PhotoCompressorEnv): Promise<File> {
  if (isListingPhotoFile(file)) return file;
  if (!(LISTING_PHOTO_TYPES as readonly string[]).includes(file.type)) return file;
  try {
    const compressed = await tryCompressPhoto(file, env ?? browserPhotoCompressorEnv());
    return compressed ?? file;
  } catch {
    return file;
  }
}
