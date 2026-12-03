import { certLookupUrl } from "./cert";

/**
 * Official slab photos, resolved from a cert number.
 *
 * Verified Dec 3, 2026 — what actually works from a server:
 * - PSA: the official public API,
 *   GET https://api.psacard.com/publicapi/cert/GetByCertNumber/{cert}
 *   with `Authorization: bearer <token>`, returns the cert record with an
 *   `ImageURL` (images.psacard.com). The token comes from a free PSA
 *   account at psacard.com/publicapi; set it as PSA_API_TOKEN. Without
 *   it, PSA resolves to the lookup link only.
 * - CGC: the cert lookup (cgccards.com/certlookup) sits behind a bot
 *   check (Cloudflare) — server fetches get 403. No public image-CDN
 *   pattern could be verified, so CGC resolves to the lookup link only.
 *   The images exist on CGC's own page for a human visitor.
 * - TAG: the record page (my.taggrading.com/card/{cert}) is a JS shell
 *   and its public detail API
 *   (api.taggrading.com/graded-cards/public/detail/{cert}) answers 403
 *   FORBIDDEN_ACCESS to non-browser clients. Lookup link only.
 * - BGS, SGC: no official per-cert image endpoint was verified; lookup
 *   link only.
 *
 * Everything here degrades to "no images" — a missing slab photo never
 * blocks adding a card or listing it. Resolved URLs are cached on the
 * collection entry (slabPhotos) so the lookup runs once per cert, not
 * on every page load.
 */

export type SlabSource = "psa-api" | "none";

export type SlabPhotoResult = {
  /** Official slab image URLs, front first when the grader gives both. */
  images: string[];
  /** The grader's own verification page for this cert. */
  lookupUrl: string | null;
  source: SlabSource;
  /** Why no images resolved: psa-token-missing | cgc-bot-blocked |
   *  tag-bot-blocked | no-official-image-endpoint | psa-unavailable |
   *  invalid | ok. */
  note: string;
};

function isHttpUrl(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\/[^/]+\/\S+$/.test(value);
}

/**
 * Read PSA's ImageURL out of a GetByCertNumber response. The documented
 * shape is { PSACert: { ..., ImageURL: "https://images.psacard.com/..." } }.
 * Anything else answers null instead of throwing.
 */
export function psaImageFromResponse(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const cert = (payload as { PSACert?: unknown }).PSACert;
  if (!cert || typeof cert !== "object") return null;
  const url = (cert as { ImageURL?: unknown }).ImageURL;
  return isHttpUrl(url) ? url : null;
}

export async function resolveSlabPhotos(company: string, certNumber: string): Promise<SlabPhotoResult> {
  const upper = company.trim().toUpperCase();
  const cert = certNumber.trim().toUpperCase();
  const lookupUrl = certLookupUrl(upper, cert);
  const none = (note: string): SlabPhotoResult => ({ images: [], lookupUrl, source: "none", note });
  if (!cert || !lookupUrl) return none("invalid");
  if (upper === "PSA") {
    const token = process.env.PSA_API_TOKEN?.trim();
    if (!token) return none("psa-token-missing");
    try {
      const response = await fetch(`https://api.psacard.com/publicapi/cert/GetByCertNumber/${encodeURIComponent(cert)}`, {
        headers: { authorization: `bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return none("psa-unavailable");
      const image = psaImageFromResponse((await response.json()) as unknown);
      return image ? { images: [image], lookupUrl, source: "psa-api", note: "ok" } : none("psa-unavailable");
    } catch {
      return none("psa-unavailable");
    }
  }
  if (upper === "CGC") return none("cgc-bot-blocked");
  if (upper === "TAG") return none("tag-bot-blocked");
  return none("no-official-image-endpoint");
}
