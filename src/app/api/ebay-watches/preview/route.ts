import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { previewEbayListing } from "@/lib/ebay-listing-watch";

/**
 * Preview one eBay listing before watching it — the add-watch
 * form's middle step: POST { link } (or { itemId }) pulls the
 * listing and shows exactly what was extracted (title, price, end
 * time, matched card) so the user confirms the right thing. A pull
 * failure answers 502 with the specific reason, so the form can
 * show it with a retry instead of a bare spinner.
 */
export async function POST(request: Request) {
  const guard = await guardWrite(request, "ebay-watches-preview");
  if ("response" in guard) return guard.response;
  const body = (await request.json().catch(() => null)) as { link?: unknown; itemId?: unknown } | null;
  const link = typeof body?.link === "string" ? body.link.trim() : "";
  const itemId = typeof body?.itemId === "string" ? body.itemId.trim() : "";
  const resolved = link || (itemId ? `https://www.ebay.com/itm/${itemId}` : "");
  if (!resolved) {
    return Response.json({ error: "Give me the eBay listing link or item id." }, { status: 400 });
  }
  try {
    const preview = await previewEbayListing(resolved);
    if (!preview.ok) return Response.json({ error: preview.error }, { status: 502 });
    return Response.json({ listing: preview.listing }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
