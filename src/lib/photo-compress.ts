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
 *
 * HEIC hole, found Dec 25, 2026 — why Dan STILL hit the rejection
 * after PR #95: iPhones shoot HEIC by default, and preparePhotoFile
 * returned any file whose type was not JPEG/PNG/WebP untouched, so an
 * HEIC never reached the compressor and the caller's validation
 * rejected it with the 700 KB message. The picker's accept list
 * excluded HEIC too, but iOS still delivers HEIC (Take Photo with a
 * High Efficiency camera, the Files app, shared albums), so the gate
 * has to be in the compressor, not the picker. HEIC is now a
 * compressible input: iOS Safari decodes it natively
 * (createImageBitmap / <img>), and the output is the same high-quality
 * WebP as for any other phone photo. A browser that cannot decode it
 * gets the unconvertible outcome, never a silent pass-through.
 *
 * Quality (Dec 25, 2026): raw card photos must show every detail —
 * scratches, centering, print lines — so the schedule is quality-first:
 * lossless WebP at a 2048px long edge first, then near-lossless
 * (0.95–0.88), and the long edge only shrinks when a photo still will
 * not fit the cap. The small/low-quality steps at the end are a last
 * resort so a normal phone photo is never rejected again.
 */

/** Largest side, in px, of the first compression attempt. 2048px keeps card detail (scratches, centering, print lines) readable. */
export const COMPRESSED_MAX_DIMENSION = 2048;

/** iPhone photo types: inputs only, converted on-device — never stored types. */
export const HEIC_PHOTO_TYPES = ["image/heic", "image/heif"] as const;

/** True for an HEIC/HEIF input, including a file whose picker left the type blank but whose name ends .heic/.heif. */
export function isHeicInput(file: { type: string; name: string }): boolean {
  const type = file.type.toLowerCase();
  if ((HEIC_PHOTO_TYPES as readonly string[]).includes(type)) return true;
  if (type === "" && /\.(heic|heif)$/i.test(file.name)) return true;
  return false;
}

/** Every file type the compressor knows how to shrink: the stored types plus HEIC/HEIF. */
export function isCompressiblePhotoInput(file: { type: string; name: string }): boolean {
  return (LISTING_PHOTO_TYPES as readonly string[]).includes(file.type.toLowerCase()) || isHeicInput(file);
}

export type CompressionAttempt = { maxDimension: number; quality: number };

/**
 * Long side / WebP-quality schedule, tried in order until one fits
 * under the cap. Quality 1.0 is lossless WebP (Chrome; Safari treats
 * it as its highest quality). The last steps exist so a normal phone
 * photo always fits — they are a guarantee, not a target.
 */
export const COMPRESSION_ATTEMPTS: readonly CompressionAttempt[] = [
  { maxDimension: 2048, quality: 1 },
  { maxDimension: 2048, quality: 0.95 },
  { maxDimension: 2048, quality: 0.92 },
  { maxDimension: 2048, quality: 0.88 },
  { maxDimension: 1600, quality: 0.92 },
  { maxDimension: 1600, quality: 0.85 },
  { maxDimension: 1200, quality: 0.85 },
  { maxDimension: 1200, quality: 0.7 },
  { maxDimension: 900, quality: 0.7 },
  { maxDimension: 900, quality: 0.55 },
  { maxDimension: 640, quality: 0.55 },
  { maxDimension: 640, quality: 0.4 },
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

/** The compressed file plus the attempt that produced it, so callers can report quality honestly. */
export type CompressedPhoto = { file: File; quality: number; maxDimension: number; mime: string };

/**
 * Shrink a photo to fit the listing cap. Returns the compressed file
 * plus its winning attempt, or null when the file cannot be decoded or
 * encoded at all. When no attempt fits, returns the smallest
 * derivative produced — the caller still rejects it with the usual
 * message, but the work is done.
 *
 * Never hangs: a decode or encode that does not settle in time counts
 * as a miss and the loop moves on (three encode misses in a row stop
 * the loop outright). A frozen canvas must never freeze the form.
 */
export async function tryCompressPhotoDetailed(file: File, env: PhotoCompressorEnv, timeouts: CompressTimeouts = {}): Promise<CompressedPhoto | null> {
  const { decodeMs, renderMs } = { ...DEFAULT_TIMEOUTS, ...timeouts };
  let decoded: DecodedPhoto | null = null;
  try {
    decoded = await withTimeout(env.decode(file), decodeMs, null);
  } catch {
    return null;
  }
  if (!decoded || decoded.width <= 0 || decoded.height <= 0) return null;
  let smallest: { blob: Blob; mime: string; attempt: CompressionAttempt } | null = null;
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
      if (!smallest || blob.size < smallest.blob.size) smallest = { blob, mime, attempt };
      if (blob.size <= MAX_LISTING_PHOTO_BYTES) {
        return { file: new File([blob], fileNameFor(file.name, mime), { type: mime }), quality: attempt.quality, maxDimension: attempt.maxDimension, mime };
      }
      // This mime encoded fine — a JPEG at the same size/quality would
      // only be bigger, so move to the next (smaller) attempt.
      break;
    }
    if (misses >= 3) break;
  }
  if (smallest) {
    return {
      file: new File([smallest.blob], fileNameFor(file.name, smallest.mime), { type: smallest.mime }),
      quality: smallest.attempt.quality,
      maxDimension: smallest.attempt.maxDimension,
      mime: smallest.mime,
    };
  }
  return null;
}

export async function tryCompressPhoto(file: File, env: PhotoCompressorEnv, timeouts: CompressTimeouts = {}): Promise<File | null> {
  const compressed = await tryCompressPhotoDetailed(file, env, timeouts);
  return compressed?.file ?? null;
}

export type PhotoPrepareOutcome = "already-fit" | "compressed" | "not-image" | "unconvertible";

/** What preparePhotoFileDetailed did, so the caller can show honest feedback instead of a generic rejection. */
export type PhotoPrepareDetail = {
  outcome: PhotoPrepareOutcome;
  originalSize: number;
  outputSize: number;
  outputType: string;
  /** True when the source was an iPhone HEIC/HEIF that was converted. */
  convertedFromHeic: boolean;
  /** Winning attempt, when compressed. */
  quality?: number;
  maxDimension?: number;
};

export type PreparedPhoto = { file: File; detail: PhotoPrepareDetail };

/**
 * The file a pick handler should keep, with the detail behind it:
 * unchanged when it already fits the listing rules, shrunk on-device
 * when it is only too big (HEIC included), and the original on any
 * failure so the caller's validation shows its usual message.
 * Non-image files pass through untouched with outcome "not-image"
 * (the caller rejects them, as before); a photo no browser here can
 * decode comes back with outcome "unconvertible" so the caller can
 * say why instead of blaming the 700 KB cap.
 */
export async function preparePhotoFileDetailed(file: File, env?: PhotoCompressorEnv, timeouts?: CompressTimeouts): Promise<PreparedPhoto> {
  const convertedFromHeic = isHeicInput(file);
  if (isListingPhotoFile(file)) {
    return { file, detail: { outcome: "already-fit", originalSize: file.size, outputSize: file.size, outputType: file.type, convertedFromHeic: false } };
  }
  if (!isCompressiblePhotoInput(file)) {
    return { file, detail: { outcome: "not-image", originalSize: file.size, outputSize: file.size, outputType: file.type, convertedFromHeic } };
  }
  try {
    const compressed = await tryCompressPhotoDetailed(file, env ?? browserPhotoCompressorEnv(), timeouts);
    if (!compressed) {
      return { file, detail: { outcome: "unconvertible", originalSize: file.size, outputSize: file.size, outputType: file.type, convertedFromHeic } };
    }
    return {
      file: compressed.file,
      detail: {
        outcome: "compressed",
        originalSize: file.size,
        outputSize: compressed.file.size,
        outputType: compressed.mime,
        convertedFromHeic,
        quality: compressed.quality,
        maxDimension: compressed.maxDimension,
      },
    };
  } catch {
    return { file, detail: { outcome: "unconvertible", originalSize: file.size, outputSize: file.size, outputType: file.type, convertedFromHeic } };
  }
}

/**
 * The file a pick handler should keep: unchanged when it already fits
 * the listing rules, shrunk on-device when it is only too big, and the
 * original on any failure so the caller's validation shows its usual
 * message. Non-image files pass through untouched (the caller rejects
 * them, as before).
 */
export async function preparePhotoFile(file: File, env?: PhotoCompressorEnv): Promise<File> {
  return (await preparePhotoFileDetailed(file, env)).file;
}

/** "420 KB" / "1.8 MB" — the sizes shown in the upload feedback line. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1_000))} KB`;
}

/**
 * Honest one-line feedback for a photo that was shrunk, e.g.
 * "iPhone photo converted to WebP · high quality · 1.8 MB → 420 KB".
 * Null when nothing was done to the file. The quality label follows
 * the winning attempt — a last-resort shrink is never called high
 * quality.
 */
export function formatPhotoFeedback(detail: PhotoPrepareDetail): string | null {
  if (detail.outcome !== "compressed") return null;
  const quality = detail.quality ?? 0;
  const qualityLabel = quality >= 0.88 ? "high quality" : quality >= 0.7 ? "good quality" : "compressed to fit";
  const format = detail.outputType === "image/webp" ? "WebP" : "JPEG";
  const from = detail.convertedFromHeic ? "iPhone photo converted to" : "Photo converted to";
  return `${from} ${format} · ${qualityLabel} · ${formatBytes(detail.originalSize)} → ${formatBytes(detail.outputSize)}`;
}
