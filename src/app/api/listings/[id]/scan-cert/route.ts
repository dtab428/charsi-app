import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { listCollection } from "@/lib/collection-store";
import { identifyCertFromPhotos } from "@/lib/discord-cert";

/**
 * POST /api/listings/[id]/scan-cert — the Discord draft review's cert
 * read (slice 8, spec §15.2). The seller opens a draft whose pictures
 * include a slab photo and asks for the cert to be read off it, so
 * they confirm instead of typing. Seller-only, draft-only.
 *
 * Reads the cert with the existing OCR path (src/lib/cert.ts +
 * tesseract) and, when the cert matches an entry in the seller's own
 * collection, identifies the card from that entry — no PSA key, no
 * live lookup. A failed read answers { certNumber: null } and never
 * blocks the draft: the seller types the cert by hand instead.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing || listing.sellerId !== checked.user.id) {
      return Response.json({ error: "That listing isn’t yours." }, { status: 404 });
    }
    if (listing.status !== "draft") {
      return Response.json({ error: "Only drafts can be scanned." }, { status: 409 });
    }
    if (listing.photos.length === 0) {
      return Response.json({ certNumber: null, note: "This draft has no photos to read." }, { headers: noStore });
    }
    const read = await identifyCertFromPhotos(listing.photos);
    if (!read) {
      return Response.json({ certNumber: null, note: "No cert number read off the photos — type it, or try a closer shot of the label." }, { headers: noStore });
    }
    let cardName: string | null = null;
    try {
      const entries = await listCollection(checked.user.id, "collections");
      const entry = entries.find((current) => current.certNumber === read.certNumber);
      if (entry) cardName = listing.card?.name ?? entry.cardId;
    } catch {
      // Identification from the collection is a bonus, not the read.
    }
    return Response.json({ certNumber: read.certNumber, company: read.company, cardName }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
