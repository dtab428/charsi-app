import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { createApiKey, listApiKeys } from "@/lib/api-keys";

/**
 * API-key management (slice 16, spec §16.3). Session-authenticated —
 * a seller manages their own keys on the site; the public API itself
 * takes the key. GET lists the seller's keys (hashes stripped);
 * POST creates one and returns the value exactly once — Charsi never
 * shows it again. Revocation lives on DELETE /api/v1/api-keys/[id].
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "api-keys");
  if ("response" in checked) return checked.response;
  try {
    const apiKeys = await listApiKeys(checked.user.id);
    return Response.json({ apiKeys }, { headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That didn’t load right now." }, { status: 503, headers: noStore });
  }
}

export async function POST(request: Request) {
  const checked = await guardWrite(request, "api-keys");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const name = typeof input?.name === "string" ? input.name : "";
  const scopes = Array.isArray(input?.scopes) ? input.scopes.filter((s): s is string => typeof s === "string") : [];
  try {
    const { row, key } = await createApiKey(checked.user.id, name, scopes);
    // The key value is returned here and nowhere else — the seller
    // copies it now; a later GET never includes it.
    return Response.json({ apiKey: row, key }, { status: 201, headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    if (error instanceof Error && error.message === "Give the key a name.") {
      return Response.json({ error: error.message }, { status: 400, headers: noStore });
    }
    return Response.json({ error: "That didn’t save right now." }, { status: 503, headers: noStore });
  }
}
