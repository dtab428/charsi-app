import { runCardLookup } from "@/lib/discord-commands";
import { guardRead, readBody } from "@/lib/market-guard";

/**
 * Bot data route: one card from the catalog (slice 2). The Discord
 * interaction handler calls the same lookup in-process; this route
 * exists so the shape is testable and reusable. Public read with the
 * usual per-IP rate limit — the catalog is public data.
 *
 * POST { card: string }
 * → BotCardResult: { ok: true, card }
 *   or { ok: false, reason: "ambiguous" | "unmatched", alternatives }.
 */
export async function POST(request: Request) {
  const guard = await guardRead(request, "bot-card");
  if ("response" in guard) return guard.response;
  const body = await readBody(request);
  if (!body || typeof body.card !== "string" || !body.card.trim()) {
    return Response.json({ error: "Send { card } — the card to look up." }, { status: 400 });
  }
  try {
    return Response.json(runCardLookup(body.card));
  } catch (error) {
    if (error instanceof RangeError) {
      return Response.json({ error: "Keep it to one card." }, { status: 400 });
    }
    throw error;
  }
}
