import { getCatalog } from "@/lib/catalog";
import { noStore } from "@/lib/market-guard";
import { parsePrintKey } from "@/lib/prints";
import { limited } from "@/lib/rate-limit";
import { enqueueOnDemandSales, type OnDemandSource } from "@/lib/sales-ondemand";
import { findSealedProduct } from "@/lib/sealed";

/**
 * POST /api/sales/ondemand (slice 3a, Dec 25): ask for a fresh check
 * of one (print, grade) series. This route NEVER fetches and never
 * blocks — it only records the ask in sales_ondemand_queue (migration
 * 051), and the 15-minute sales-poll drains one pending entry per
 * non-SoldComps tick through the free lane. The card page fires it
 * fire-and-forget alongside the stored-rows read; the poll lands the
 * rows within ~15 minutes and they appear on the next view.
 *
 * Answers 200 for every enqueue status — "queue-full" and
 * "unavailable" are normal degradations, not errors; the caller
 * shows stored rows either way. 400 only for a body that names no
 * real card series: an unparsable printKey, an invalid scope, an
 * unknown card, or a sealed product (the free lane is card-only).
 */

const SCOPE_RE = /^(raw|[A-Z]+-\d+(\.\d+)?( \([A-Z]{2,3}\))?)$/;
const SOURCES = new Set<string>(["search", "card-page", "desk", "bot"]);

export async function POST(request: Request) {
  const blocked = limited(request, "sales-ondemand", 60);
  if (blocked) return blocked;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "That request had no usable body." }, { status: 400, headers: noStore });
  }
  const record = (body ?? {}) as { printKey?: unknown; scope?: unknown; source?: unknown };
  if (typeof record.printKey !== "string") {
    return Response.json({ error: "printKey is required." }, { status: 400, headers: noStore });
  }
  const parsed = parsePrintKey(record.printKey);
  if (!parsed) {
    return Response.json({ error: "That printKey does not name a print." }, { status: 400, headers: noStore });
  }
  if (typeof record.scope !== "string" || !SCOPE_RE.test(record.scope)) {
    return Response.json({ error: "That scope does not name a grade series." }, { status: 400, headers: noStore });
  }
  const source: OnDemandSource =
    typeof record.source === "string" && SOURCES.has(record.source) ? (record.source as OnDemandSource) : "card-page";
  const catalog = getCatalog();
  // Sealed first: a sealed id is never in catalog.cards, so the
  // catalog check below would 400 it anyway — but with the wrong
  // reason. The free lane is card-only either way.
  if (findSealedProduct(parsed.cardId)) {
    return Response.json({ error: "Sealed products are not on-demand eligible." }, { status: 400, headers: noStore });
  }
  const card = catalog.cards.find((entry) => entry.id === parsed.cardId);
  if (!card) {
    return Response.json({ error: "That card is not in the catalog." }, { status: 400, headers: noStore });
  }
  const result = await enqueueOnDemandSales({
    printKey: record.printKey,
    scope: record.scope,
    cardId: parsed.cardId,
    printSlug: parsed.slug,
    source,
  });
  return Response.json({ status: result.status, printKey: result.printKey, scope: result.scope }, { headers: noStore });
}
