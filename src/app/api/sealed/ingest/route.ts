import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPriceCents } from "@/lib/marketplace";
import { storeCanonicalSales } from "@/lib/sales-ingest";
import type { CanonicalSale } from "@/lib/sales-adapters";
import { findSealedProduct, resolveSealedProductFromTitle, sealedPrintKey, SEALED_GRADE_SCOPE } from "@/lib/sealed";

export const runtime = "nodejs";

/**
 * Link-fed sealed sale ingest — POST { url, priceCents, soldAt, productId? }
 * to log one sealed sale into the same deduped sales store as the
 * collectors. The product comes from productId when given, otherwise
 * from the title (the caller passes title, or the URL's eBay item is
 * not fetched here — v1 takes the caller's word on the product and the
 * price, the way Dan pastes a sale in chat). The minimum is a link, a
 * price and a date; a sale without all three is refused rather than
 * stored half-blind.
 *
 * Dedupe is the same as the collectors: the item id is the URL's eBay
 * item id when the URL is an ebay.com/itm link, otherwise the full
 * URL — the same link logged twice stores once. Ungraded, so the cert
 * check is a pass-through and verified is false. Nothing here creates
 * a listing, touches Stripe, or notifies anyone directly — watchers
 * are pinged by the store hook, exactly like a collector row.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "sealed:ingest");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });

  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (!url || !/^https?:\/\//.test(url)) return Response.json({ error: "Paste the sale link." }, { status: 400 });
  const priceCents = asPriceCents(input.priceCents);
  if (priceCents == null || priceCents <= 0) return Response.json({ error: "Add the sale price." }, { status: 400 });
  const soldAt = typeof input.soldAt === "string" ? input.soldAt.trim() : "";
  const soldDate = soldAt ? new Date(soldAt) : null;
  if (!soldDate || Number.isNaN(soldDate.getTime())) return Response.json({ error: "Add the sale date." }, { status: 400 });

  const productId = typeof input.productId === "string" ? input.productId.trim() : "";
  const title = typeof input.title === "string" ? input.title : "";
  const product = productId ? findSealedProduct(productId) : title ? resolveSealedProductFromTitle(title) : null;
  if (!product) {
    return Response.json(
      {
        error: productId
          ? "That sealed product isn’t in the catalog."
          : "Couldn’t tell which sealed product that is — pass productId, or a title naming the set and the product (e.g. “Evolving Skies Booster Box”).",
      },
      { status: 400 },
    );
  }

  const itemMatch = url.match(/ebay\.com\/itm\/(\d+)/i);
  const itemId = itemMatch ? `ebay:${itemMatch[1]}` : url;
  const sale: CanonicalSale = {
    itemId,
    source: "ebay",
    saleType: "sold",
    hammerPriceCents: priceCents,
    buyerPremiumCents: null,
    allInPriceCents: priceCents,
    isGraded: false,
    grader: null,
    grade: null,
    conditionRaw: null,
    certNumber: null,
    certMissing: false,
    bidCount: null,
    soldAt: soldDate.toISOString(),
    sourceUrl: url,
    listingTitleRaw: title || product.name,
    flags: [],
    tier: null,
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
    verified: false,
    provenance: "manual",
  };
  try {
    const stored = await storeCanonicalSales(sealedPrintKey(product.id), SEALED_GRADE_SCOPE, product.id, [sale]);
    return Response.json(
      {
        product: { id: product.id, name: product.name },
        stored: stored.stored,
        dropped: stored.dropped,
        duplicate: stored.stored === 0,
        url: `/sealed/${product.id}`,
      },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
