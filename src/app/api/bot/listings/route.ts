import { runListingsLookup, parseBotSort, parseGradeAsk } from "@/lib/discord-commands";
import { guardRead, readBody } from "@/lib/market-guard";

/**
 * Bot data route: live eBay listings for one card (slice 2). The
 * Discord interaction handler calls the same lookup in-process; this
 * route exists so the shape is testable and reusable. Public read with
 * the usual per-IP rate limit — the eBay search underneath is the same
 * one the card page already exposes.
 *
 * POST { card: string, grade?: string, sort?: "newest" | "ending-soonest" }
 * → BotListingsResult: { ok: true, card, grade, sort, listings, searchUrl, configured }
 *   or { ok: false, reason: "ambiguous" | "unmatched", alternatives, finish }.
 */
export async function POST(request: Request) {
  const guard = await guardRead(request, "bot-listings");
  if ("response" in guard) return guard.response;
  const body = await readBody(request);
  if (!body || typeof body.card !== "string" || !body.card.trim()) {
    return Response.json({ error: "Send { card } — the card to look up." }, { status: 400 });
  }
  const grade = body.grade === undefined ? null : parseGradeAsk(body.grade);
  if (body.grade !== undefined && typeof body.grade === "string" && body.grade.trim() !== "" && grade === null) {
    return Response.json({ error: "Grade looks like 'PSA 8', 'BGS 9.5', or '8'." }, { status: 400 });
  }
  const sort = parseBotSort(body.sort ?? "newest");
  if (!sort) return Response.json({ error: "Sort is 'newest' or 'ending-soonest'." }, { status: 400 });
  try {
    return Response.json(await runListingsLookup(body.card, grade, sort));
  } catch (error) {
    if (error instanceof RangeError) {
      return Response.json({ error: "Keep it to one card." }, { status: 400 });
    }
    throw error;
  }
}
