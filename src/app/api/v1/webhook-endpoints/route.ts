import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { pgCharsiWebhookStore, publicWebhookEndpoint, registerWebhookEndpoint } from "@/lib/charsi-webhooks";

/**
 * Webhook-endpoint management (slice 16, spec §16.3).
 * Session-authenticated, seller-scoped. GET lists the seller's
 * endpoints (signing secrets stripped); POST registers one and returns
 * its secret exactly once — the seller pastes it into their receiver
 * to verify HMAC signatures. Deletion lives on
 * DELETE /api/v1/webhook-endpoints/[id].
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "webhook-endpoints");
  if ("response" in checked) return checked.response;
  try {
    const rows = await pgCharsiWebhookStore.listEndpointsForSeller(checked.user.id);
    return Response.json({ endpoints: rows.map(publicWebhookEndpoint) }, { headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That didn’t load right now." }, { status: 503, headers: noStore });
  }
}

export async function POST(request: Request) {
  const checked = await guardWrite(request, "webhook-endpoints");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const url = typeof input?.url === "string" ? input.url : "";
  const events = Array.isArray(input?.events) ? input.events.filter((e): e is string => typeof e === "string") : [];
  const guildId = typeof input?.guildId === "string" && input.guildId.trim() ? input.guildId.trim() : null;
  try {
    const { row, secret } = await registerWebhookEndpoint(checked.user.id, { url, events, guildId });
    // The secret is returned here and nowhere else — the seller copies
    // it now; a later GET never includes it.
    return Response.json({ endpoint: row, secret }, { status: 201, headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    if (error instanceof Error && error.message.startsWith("Give a full https URL")) {
      return Response.json({ error: error.message }, { status: 400, headers: noStore });
    }
    return Response.json({ error: "That didn’t save right now." }, { status: 503, headers: noStore });
  }
}
