import { getCatalog } from "@/lib/catalog";
import { fetchEbayItem, parseEbayItem, parseEbayItemUrl } from "@/lib/ebay-import";
import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPriceCents } from "@/lib/marketplace";
import { createListing } from "@/lib/marketplace-store";

export const runtime = "nodejs";

/**
 * eBay import — POST { itemUrl } to preview what an eBay listing would
 * become, POST { itemUrl, confirm: true } to create it as a DRAFT
 * listing. Drafts are never auto-published: the seller reviews the draft
 * on its listing page, adds their own photos, and publishes it. Read-only
 * until confirm: no eBay account, no live posting, no auto-publish, no
 * scraping — the listing is read through eBay's Browse API.
 *
 * Confirm also accepts matchIndex (which card when the title names more
 * than one) and priceCents (when the listing states no price). Auctions
 * prefill the current bid; the seller sets the Charsi asking price.
 * Non-USD listings are refused in v1 — the listings table is USD-only.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "imports:ebay");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const itemUrl = typeof input.itemUrl === "string" ? input.itemUrl : "";
  const legacyItemId = parseEbayItemUrl(itemUrl);
  if (!legacyItemId) {
    return Response.json(
      { error: "That doesn’t look like an eBay listing URL. Paste a link like https://www.ebay.com/itm/800991024997." },
      { status: 400 },
    );
  }
  let item;
  try {
    item = await fetchEbayItem(legacyItemId);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "eBay didn’t return that listing." }, { status: 502 });
  }
  const parsed = parseEbayItem(getCatalog(), item);
  if (!input.confirm) {
    return Response.json(
      {
        preview: {
          item: {
            legacyItemId: item.legacyItemId,
            title: item.title,
            seller: item.seller,
            itemWebUrl: item.itemWebUrl,
            photos: parsed.photos,
            isAuction: parsed.isAuction,
            bidCount: parsed.bidCount,
            endsAt: parsed.endsAt,
          },
          matches: parsed.matches,
          priceCents: parsed.priceCents,
          currency: parsed.currency,
          note: parsed.note,
          wear: parsed.wear,
          certNumber: parsed.certNumber,
        },
      },
      { headers: noStore },
    );
  }
  if (parsed.currency !== "USD") {
    return Response.json({ error: `That listing is priced in ${parsed.currency} — Charsi lists in US dollars only.` }, { status: 422 });
  }
  const matchIndex = typeof input.matchIndex === "number" && Number.isInteger(input.matchIndex) ? input.matchIndex : 0;
  const match = parsed.matches[matchIndex];
  if (!match) {
    return Response.json({ error: parsed.note || "That listing doesn’t name a card clearly enough to draft." }, { status: 422 });
  }
  const priceCents = input.priceCents === undefined ? parsed.priceCents : asPriceCents(input.priceCents);
  if (priceCents === null) {
    return Response.json({ error: "No price on the listing — send a priceCents between $0.50 and $100,000 to draft it." }, { status: 422 });
  }
  try {
    const listing = await createListing({
      sellerId: checked.user.id,
      sellerName: checked.user.name,
      sellerAvatar: checked.user.avatar,
      cardId: match.cardId,
      printSlug: match.printSlug,
      kind: match.kind,
      company: match.company,
      grade: match.grade,
      wear: parsed.wear,
      quantity: 1,
      priceCents,
      notes: `Draft imported from eBay — review before publishing. ${item.itemWebUrl}`,
      photos: parsed.photos,
      certNumber: parsed.certNumber,
      status: "draft",
      source: "ebay",
      originRef: item.itemWebUrl,
      // User-initiated external import (§21): origin 'manual', and the
      // source is live right now — the external-status cron re-checks
      // it from here (§19.3).
      origin: "manual",
      externalStatus: "live",
    });
    return Response.json({ listing, url: `/listings/${listing.id}` }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
