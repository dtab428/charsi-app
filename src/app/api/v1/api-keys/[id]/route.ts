import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { revokeApiKey } from "@/lib/api-keys";

type Params = Promise<{ id: string }>;

/**
 * Revoke an API key (slice 16, spec §16.3). DELETE /api/v1/api-keys/[id].
 * Seller-scoped: only the key's owner can revoke it. Revocation is a
 * timestamp, so the key stops working immediately and its audit trail
 * survives.
 */
export async function DELETE(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "api-keys");
  if ("response" in checked) return checked.response;
  try {
    const revoked = await revokeApiKey(id, checked.user.id);
    if (!revoked) return Response.json({ error: "No key like that, or it’s already revoked." }, { status: 404, headers: noStore });
    return Response.json({ revoked: true }, { headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That didn’t save right now." }, { status: 503, headers: noStore });
  }
}
