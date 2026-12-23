import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { pgCharsiWebhookStore } from "@/lib/charsi-webhooks";

type Params = Promise<{ id: string }>;

/**
 * Delete a webhook endpoint (slice 16, spec §16.3).
 * DELETE /api/v1/webhook-endpoints/[id]. Seller-scoped: only the
 * endpoint's owner can delete it. Its delivery rows go with it.
 */
export async function DELETE(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "webhook-endpoints");
  if ("response" in checked) return checked.response;
  try {
    const deleted = await pgCharsiWebhookStore.deleteEndpoint(id, checked.user.id);
    if (!deleted) return Response.json({ error: "No endpoint like that." }, { status: 404, headers: noStore });
    return Response.json({ deleted: true }, { headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That didn’t save right now." }, { status: 503, headers: noStore });
  }
}
