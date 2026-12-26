import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPriceCents } from "@/lib/marketplace";
import { logSaleSeenFromUrl } from "@/lib/sale-url-parser";

export const runtime = "nodejs";

/**
 * Link-fed card-sale ingest — POST { url, priceCents?, soldAt?,
 * title?, cardId?, printSlug?, grader?, grade?, certNumber? } to log
 * one seen sale into price_sales through the single funnel
 * (storeCanonicalSales, provenance 'collector'). The twin of
 * /api/sealed/ingest for cards.
 *
 * The URL alone is enough when the sale page publishes its price
 * and date (Goldin / Fanatics lot pages do). eBay sold pages and
 * Heritage lot pages usually don't give them up to a server fetch
 * (eBay bot-walls; Heritage needs sign-in for realized prices), so
 * for those the caller pastes the price and sale date with the link
 * — the URL still supplies the source + item id the dedupe keys on.
 * A link that isn't a recognizable completed sale is refused with a
 * reason, never stored as a guess; a link logged twice stores once.
 * Nothing here creates a listing — watchers are pinged by the store
 * hook, exactly like a collector row.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "sales:log");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });

  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (!url || !/^https?:\/\//.test(url)) return Response.json({ error: "Paste the sale link." }, { status: 400 });
  const priceCents = asPriceCents(input.priceCents);
  const soldAt = typeof input.soldAt === "string" ? input.soldAt.trim() : "";
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const cardId = typeof input.cardId === "string" ? input.cardId.trim() : "";
  const printSlug = typeof input.printSlug === "string" ? input.printSlug.trim() : "";
  const grader = typeof input.grader === "string" ? input.grader.trim() : "";
  const grade = typeof input.grade === "string" ? input.grade.trim() : "";
  const certNumber = typeof input.certNumber === "string" ? input.certNumber.trim() : "";
  if (priceCents != null && priceCents <= 0) return Response.json({ error: "Add the sale price." }, { status: 400 });
  if (soldAt && Number.isNaN(new Date(soldAt).getTime())) return Response.json({ error: "That sale date doesn’t parse." }, { status: 400 });

  try {
    const result = await logSaleSeenFromUrl(url, {
      overrides: {
        ...(priceCents != null ? { priceCents } : {}),
        ...(soldAt ? { soldAt } : {}),
        ...(title ? { title } : {}),
        ...(cardId ? { cardId } : {}),
        ...(printSlug ? { printSlug } : {}),
        ...(grader ? { grader } : {}),
        ...(grade ? { grade } : {}),
        ...(certNumber ? { certNumber } : {}),
      },
    });
    if (!result.ok) return Response.json({ error: result.reason }, { status: 400, headers: noStore });
    return Response.json(
      {
        stored: result.stored,
        dropped: result.dropped,
        duplicate: result.duplicate,
        source: result.source,
        cardId: result.cardId,
        printSlug: result.printSlug,
        scope: result.scope,
        priceCents: result.priceCents,
        soldAt: result.soldAt,
      },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
