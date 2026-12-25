import { NextResponse } from "next/server";
import { getPriceSales } from "@/lib/price-history";
import { limited } from "@/lib/rate-limit";
import { compSummaryForPrint } from "@/lib/sales-ingest";

/**
 * Grade-scoped sale rows for one print, from Charsi's own stored
 * sales (slice 18). GET /api/sales?printKey=<cardId>::<slug>&scope=<PSA-8|raw>
 * → { rows, summary }. The card page's graded panel is a client
 * component, so it fetches these instead of receiving server props —
 * the grade filter changes client-side.
 *
 * Reads stored rows only — no external calls, no SoldComps credits.
 * A missing printKey is a 400; a database failure answers empty
 * rows with a null summary (fail soft — the panel shows the honest
 * no-data state) instead of erroring the page.
 */

export async function GET(request: Request) {
  const blocked = limited(request, "sales", 60);
  if (blocked) return blocked;
  const params = new URL(request.url).searchParams;
  const printKey = params.get("printKey") ?? "";
  const scope = params.get("scope") ?? "raw";
  if (!printKey || !printKey.includes("::")) {
    return NextResponse.json({ error: "printKey is required, e.g. pop5-16::normal." }, { status: 400 });
  }
  const [rows, summary] = await Promise.all([
    getPriceSales(printKey, scope).catch(() => []),
    compSummaryForPrint(printKey, scope).catch(() => null),
  ]);
  return NextResponse.json({ rows, summary }, { headers: { "cache-control": "private, no-store" } });
}
