import { extractCertNumber } from "./cert";
import { readImage } from "./ocr";

/**
 * Photo upload → identify (slice 8, spec §15.2): wire the existing
 * cert OCR (src/lib/cert.ts + tesseract in src/lib/ocr.ts) into the
 * Discord draft review. A draft whose pictures include a slab photo
 * gets its cert read and the card identified from it, so the author
 * confirms instead of typing. Never blocks the draft on a failed read
 * — every failure path returns null.
 *
 * This module is channel-agnostic (spec §22): it reads any https photo
 * URL, not just Discord CDN ones. The draft-review route calls it; the
 * pull cron deliberately does not (tesseract in a cron run is slow and
 * a draft must never wait on OCR).
 */

export type DraftCertRead = {
  certNumber: string;
  company: string;
  photoUrl: string;
};

const GRADERS = ["PSA", "BGS", "CGC", "SGC", "TAG"] as const;

const MAX_BYTES = 700_000;

function isImageBytes(bytes: Buffer): boolean {
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const png = bytes[0] === 0x89 && bytes.toString("ascii", 1, 4) === "PNG";
  const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  return jpeg || png || webp;
}

async function fetchPhotoBytes(url: string, fetcher: typeof fetch): Promise<Buffer | null> {
  let response: Response;
  try {
    response = await fetcher(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "image/*" } });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const bytes = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (bytes.length === 0 || bytes.length > MAX_BYTES || !isImageBytes(bytes)) return null;
  return bytes;
}

/**
 * Read a cert number off the first draft photo that yields one (max 2
 * photos, in order). Tries each grader; a photo that reads as nothing
 * is skipped, never an error. The OCR reader is injectable so tests
 * never run tesseract.
 *
 * Grader order follows the text: a grader named on the label ("BGS
 * 9.5 Cert …") is tried before the others, because a 10-digit cert
 * fits several graders' shapes and the label's own word is the tie
 * breaker. Unnamed graders fall back to PSA-first order.
 */
export async function identifyCertFromPhotos(
  photos: string[],
  opts: { fetcher?: typeof fetch; readText?: (image: Buffer) => Promise<string> } = {},
): Promise<DraftCertRead | null> {
  const fetcher = opts.fetcher ?? fetch;
  const readText = opts.readText ?? readImage;
  const candidates = photos.filter((url) => typeof url === "string" && url.startsWith("https://")).slice(0, 2);
  for (const photoUrl of candidates) {
    const bytes = await fetchPhotoBytes(photoUrl, fetcher);
    if (!bytes) continue;
    let text: string;
    try {
      text = await readText(bytes);
    } catch {
      continue;
    }
    if (!text) continue;
    const upper = text.toUpperCase();
    const ordered = [...GRADERS].sort((a, b) => {
      const aAt = upper.indexOf(a);
      const bAt = upper.indexOf(b);
      if (aAt === -1 && bAt === -1) return 0;
      if (aAt === -1) return 1;
      if (bAt === -1) return -1;
      return aAt - bAt;
    });
    for (const company of ordered) {
      const certNumber = extractCertNumber(text, company);
      if (certNumber) return { certNumber, company, photoUrl };
    }
  }
  return null;
}
